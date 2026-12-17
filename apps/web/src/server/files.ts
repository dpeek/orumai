import { creationRequestHeader } from "../creation-destination.ts";
import { notifyCreation, requestCreation } from "./creation-destination.ts";
import type { ContentScope } from "./content-scope.ts";
import { notifyEditor, requireEditorScope } from "./editor-scope.ts";
import type { R2ObjectBody } from "@cloudflare/workers-types";
import { ByteSize, Clock, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  FileDeletion,
  FileDocumentCreate,
  FileDocumentUpdate,
  FileRename,
  FileTagUpdate,
  fileDocumentApi,
  fileDocumentsApi,
  fileImageApi,
  fileContentApi,
  fileApi,
  fileNameApi,
  fileNameHeader,
  filePreviewRevisionHeader,
  filesAccountHeader,
  filesApi,
  filesChanged,
  fileUploadLimit,
} from "../files-contract.ts";
import { ImageMediaType, invalidImage } from "../image-upload.ts";
import {
  filesVersionHeader,
  itemsAccessChangedStatus,
} from "../item-sync-contract.ts";
import {
  workspaceFileContentApi,
  WorkspaceItemRef,
} from "../search-contract.ts";
import { ItemId } from "../items-contract.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import {
  attachmentDisposition,
  jsonError,
  privateHeaders,
  readFileName,
} from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";
import { detectFilePreviewType } from "../file-preview-type.ts";
import { readImageUpload } from "./image-upload.ts";
import {
  createDocumentWithVersion,
  createDocumentImage,
  createFileWithVersion,
  deleteFileWithVersion,
  fileIndex,
  getUploadedFile,
  fileVersion,
  getFile,
  readDocument,
  readDocumentImage,
  scopedFileDownload,
  renameFileWithVersion,
  updateDocumentWithVersion,
  updateFileTagsWithVersion,
} from "./files-store.ts";

const writeHeaders = (version: number) => ({
  ...privateHeaders,
  [filesVersionHeader]: String(version),
});
const json = (value: unknown, status = 200, version?: number) =>
  HttpServerResponse.json(value, {
    status,
    headers: version === undefined ? privateHeaders : writeHeaders(version),
  });
const notFound = () => jsonError(404, "File not found.");
import {
  allowsInitialItemAccess,
  requireWorkspaceActor,
  requestedItemAccess,
} from "./workspace-access.ts";

const isId = Schema.is(ItemId);

export const filesRoutes = (
  http: ReturnType<typeof authHttp>,
  { DB: db, FILE_UPLOADS: bucket }: WorkerEnv,
  notifyItemChange: NotifyItemChange,
) => {
  const authenticated = <E, R>(
    handler: (
      account: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    Effect.gen(function* () {
      const auth = yield* AppAuth;
      const { subjectId } = yield* auth.requireSession;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const expectedAccount = request.headers[filesAccountHeader];
      if (expectedAccount !== undefined && expectedAccount !== subjectId)
        return yield* jsonError(403, "Files access denied");
      const access = yield* requestedItemAccess;
      if (access !== undefined) {
        const actor = yield* requireWorkspaceActor;
        if (
          !access ||
          !(yield* Effect.tryPromise(() =>
            allowsInitialItemAccess(db, actor, access),
          ))
        )
          return yield* jsonError(
            itemsAccessChangedStatus,
            "Workspace access changed",
          );
      }
      return yield* handler(subjectId);
    });

  const route = <E, R>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: HttpRouter.PathInput,
    handler: (
      scope: ContentScope,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    options?: { media: true },
  ) => {
    // Collection reads remain personal. Creation has its own destination and
    // audience check. Only existing-file operations use the editor scope.
    const access = Effect.gen(function* () {
      if (path === filesApi || path === fileDocumentsApi)
        return yield* authenticated(handler);
      const scope = yield* requireEditorScope(db, options);
      return yield* handler(scope);
    });
    return HttpRouter.add(
      method,
      path,
      (method === "GET" ? access : http.protect(access)).pipe(
        Effect.catch((error) => {
          const tag =
            typeof error === "object" && error !== null && "_tag" in error
              ? error._tag
              : null;
          if (tag === "AuthenticationRequired")
            return jsonError(401, "Sign in required");
          if (tag === "EditorAccessChanged")
            return jsonError(
              itemsAccessChangedStatus,
              "Workspace access changed",
            );
          if (tag === "WorkspaceAccountMismatch" || tag === "WorkspaceNotFound")
            return jsonError(403, "Files access denied");
          if (tag === "HookDenied")
            return jsonError(403, "Request not allowed");
          return jsonError(503, "Files are unavailable. Try again.");
        }),
      ),
    );
  };

  const notifyEdit = (scope: ContentScope) =>
    Effect.promise(() =>
      notifyEditor(db, scope, notifyItemChange, filesChanged),
    );

  const uploadedContent = (
    file: { name: string; revision: string },
    key: string,
    preview: string | null,
    authorized?: () => Promise<boolean>,
    mediaType?: string,
    downloadName?: string,
  ) =>
    Effect.gen(function* () {
      const object = yield* Effect.tryPromise<R2ObjectBody | null>(() =>
        bucket.get(key),
      );
      if (!object) return yield* notFound();
      if (authorized && !(yield* Effect.tryPromise(authorized))) {
        yield* Effect.promise(() => object.body.cancel().catch(() => {}));
        return yield* notFound();
      }
      return HttpServerResponse.fromWeb(
        new Response(object.body as unknown as ReadableStream<Uint8Array>, {
          headers: {
            ...privateHeaders,
            ...(preview ? { [filePreviewRevisionHeader]: file.revision } : {}),
            "content-type": preview ?? mediaType ?? "application/octet-stream",
            "content-disposition": preview?.startsWith("image/")
              ? "inline"
              : attachmentDisposition(downloadName ?? file.name),
            "content-length": String(object.size),
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cross-origin-resource-policy": "same-origin",
          },
        }),
      );
    });

  const scopedDownload = HttpRouter.add(
    "GET",
    workspaceFileContentApi(":workspaceId", ":id"),
    Effect.gen(function* () {
      const actor = yield* requireWorkspaceActor;
      const { workspaceId, id } = yield* HttpRouter.params;
      const item = { workspaceId, id };
      if (!Schema.is(WorkspaceItemRef)(item)) return yield* notFound();
      const access = yield* requestedItemAccess;
      if (access !== undefined && access?.workspaceId !== item.workspaceId)
        return yield* notFound();
      const read = (revision?: string) =>
        scopedFileDownload(db, actor, item.workspaceId, item.id, revision);
      const file = yield* Effect.tryPromise(() => read(access?.accessRevision));
      const key = file?.bodyKey ?? file?.uploadKey;
      if (!file || !key) return yield* notFound();
      return yield* uploadedContent(
        { name: file.name, revision: file.accessRevision },
        key,
        null,
        async () => {
          const current = await read(file.accessRevision);
          return Boolean(
            current && (current.bodyKey ?? current.uploadKey) === key,
          );
        },
        file.bodyKey ? "text/markdown; charset=utf-8" : undefined,
        file.bodyKey ? `${file.name}.md` : undefined,
      );
    }).pipe(Effect.catch(() => notFound())),
  );

  const content = (action: "preview" | "download") =>
    route(
      "GET",
      fileContentApi(":id", action),
      (scope) =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          if (!isId(id)) return yield* notFound();
          const uploaded = yield* Effect.tryPromise(() =>
            getUploadedFile(db, scope, id),
          );
          if (!uploaded) return yield* notFound();
          const { file, key } = uploaded;
          const preview = action === "preview" ? file.previewType : null;
          if (action === "preview" && !preview)
            return yield* jsonError(
              415,
              "Preview is unavailable for this file.",
            );
          return yield* uploadedContent(
            file,
            key,
            preview,
            typeof scope === "string"
              ? undefined
              : async () => {
                  const current = await getUploadedFile(db, scope, id);
                  return (
                    current?.key === key &&
                    current.file.revision === file.revision
                  );
                },
          );
        }),
      { media: true },
    );

  return Layer.mergeAll(
    scopedDownload,
    route("GET", filesApi, (scope) =>
      Effect.gen(function* () {
        const { since } = yield* HttpServerRequest.ParsedSearchParams;
        if (typeof since === "string") {
          const version = yield* Effect.tryPromise(() =>
            fileVersion(db, scope),
          );
          if (since === String(version))
            return HttpServerResponse.empty({
              status: 204,
              headers: privateHeaders,
            });
        }
        const index = yield* Effect.tryPromise(() => fileIndex(db, scope));
        return yield* json(index);
      }),
    ),
    route("GET", fileApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const file = yield* Effect.tryPromise(() => getFile(db, scope, id));
        return yield* file ? json(file) : notFound();
      }),
    ),
    route("POST", filesApi, () =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const destination = yield* requestCreation(db);
        if ("error" in destination)
          return yield* jsonError(422, destination.error);
        const requestId = request.headers[creationRequestHeader];
        if (requestId !== undefined && !isId(requestId))
          return yield* jsonError(400, "Invalid upload request ID.");
        const name = readFileName(request.headers[fileNameHeader]);
        if (!name) return yield* jsonError(400, "The filename is invalid.");
        const uploadTooLarge = () =>
          jsonError(413, "Choose a file up to 16 MiB.");
        if (Number(request.headers["content-length"]) > fileUploadLimit)
          return yield* uploadTooLarge();
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.bytes(fileUploadLimit),
          ),
          Effect.option,
        );
        if (body._tag === "None") return yield* uploadTooLarge();
        const previewType = detectFilePreviewType(new Uint8Array(body.value));
        const declared = request.headers["content-type"]?.toLowerCase() ?? "";
        const mediaType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(
          declared,
        )
          ? declared
          : (previewType ?? "application/octet-stream");
        const now = yield* Clock.currentTimeMillis;
        const result = yield* Effect.option(
          Effect.tryPromise(() =>
            createFileWithVersion(
              db,
              bucket,
              destination,
              { name, mediaType, previewType },
              body.value,
              now,
              requestId,
            ),
          ),
        );
        if (result._tag === "None") {
          const current = yield* requestCreation(db);
          return yield* jsonError(
            422,
            "error" in current
              ? current.error
              : "Could not upload the file. Try again.",
          );
        }
        yield* Effect.promise(() =>
          notifyCreation(db, destination, notifyItemChange, filesChanged),
        );
        return yield* json(result.value.value, 201, result.value.version);
      }),
    ),
    route("PUT", fileApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const input = yield* HttpServerRequest.schemaBodyJson(
          FileTagUpdate,
        ).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(4),
          ),
          Effect.option,
        );
        if (input._tag === "None")
          return yield* jsonError(400, "Check the file tags.");
        const now = yield* Clock.currentTimeMillis;
        const {
          value: { file, changed },
          version,
        } = yield* Effect.tryPromise(() =>
          updateFileTagsWithVersion(db, scope, id, input.value, now),
        );
        if (!file) return yield* notFound();
        if (changed) {
          yield* notifyEdit(scope);
          return yield* json(file, 200, version);
        }
        if (file.revision !== input.value.revision)
          return yield* json(file, 409, version);
        return yield* jsonError(400, "One or more tags are unavailable.");
      }),
    ),
    route("PUT", fileNameApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const input = yield* HttpServerRequest.schemaBodyJson(FileRename).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(4),
          ),
          Effect.option,
        );
        if (input._tag === "None")
          return yield* jsonError(400, "Check the filename.");
        const now = yield* Clock.currentTimeMillis;
        const {
          value: { file, changed },
          version,
        } = yield* Effect.tryPromise(() =>
          renameFileWithVersion(db, scope, id, input.value, now),
        );
        if (!file) return yield* notFound();
        if (changed) yield* notifyEdit(scope);
        return yield* json(
          file,
          changed || file.revision === input.value.revision ? 200 : 409,
          version,
        );
      }),
    ),
    route("POST", fileDocumentsApi, () =>
      Effect.gen(function* () {
        const input = yield* HttpServerRequest.schemaBodyJson(
          FileDocumentCreate,
        ).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(128),
          ),
          Effect.option,
        );
        if (input._tag === "None")
          return yield* jsonError(
            400,
            "Check the document title, body, and tags.",
          );
        const now = yield* Clock.currentTimeMillis;
        const destination = yield* requestCreation(db);
        if ("error" in destination)
          return yield* jsonError(422, destination.error);
        const result = yield* Effect.option(
          Effect.tryPromise(() =>
            createDocumentWithVersion(
              db,
              bucket,
              destination,
              input.value,
              now,
            ),
          ),
        );
        if (result._tag === "None" || !result.value.value.document) {
          const current = yield* requestCreation(db);
          return yield* jsonError(
            422,
            "error" in current
              ? current.error
              : "Check the document tags and try again.",
          );
        }
        const {
          value: { document, changed },
          version,
        } = result.value;
        if (changed)
          yield* Effect.promise(() =>
            notifyCreation(db, destination, notifyItemChange, filesChanged),
          );
        return yield* json(document, changed ? 201 : 200, version);
      }),
    ),
    route("GET", fileDocumentApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const document = yield* Effect.tryPromise(() =>
          readDocument(db, bucket, scope, id),
        );
        return yield* document ? json(document) : notFound();
      }),
    ),
    route("PUT", fileDocumentApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const input = yield* HttpServerRequest.schemaBodyJson(
          FileDocumentUpdate,
        ).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(128),
          ),
          Effect.option,
        );
        if (input._tag === "None")
          return yield* jsonError(
            400,
            "Check the document title and Markdown.",
          );
        const now = yield* Clock.currentTimeMillis;
        const receipt = yield* Effect.tryPromise(() =>
          updateDocumentWithVersion(db, bucket, scope, id, input.value, now),
        );
        if (receipt.value === "missing") return yield* notFound();
        if (receipt.value === "image_unavailable")
          return yield* jsonError(
            422,
            "An image is unavailable. Remove it and insert it again.",
          );
        if (receipt.value === "conflict") {
          const document = yield* Effect.tryPromise(receipt.readCurrent);
          return yield* document
            ? json(document, 409, receipt.version)
            : notFound();
        }
        yield* notifyEdit(scope);
        return yield* json(receipt.value, 200, receipt.version);
      }),
    ),
    route("POST", fileImageApi(":id", ":imageId"), (scope) =>
      Effect.gen(function* () {
        const { id, imageId } = yield* HttpRouter.params;
        if (!isId(id) || !isId(imageId)) return yield* notFound();
        const destination =
          typeof scope === "string"
            ? yield* requestCreation(db, {
                parents: [{ kind: "document", id }],
              })
            : scope;
        if ("error" in destination) return yield* notFound();
        const image = yield* readImageUpload;
        if (image === "tooLarge") return yield* jsonError(413, invalidImage);
        if (image === "unsupported") return yield* jsonError(415, invalidImage);
        const now = yield* Clock.currentTimeMillis;
        const saved = yield* Effect.tryPromise(() =>
          createDocumentImage(
            db,
            bucket,
            destination,
            id,
            imageId,
            image.mediaType,
            image.bytes,
            now,
          ),
        );
        return yield* saved ? json({ id: imageId }, 201) : notFound();
      }),
    ),
    route(
      "GET",
      fileImageApi(":id", ":imageId"),
      (scope) =>
        Effect.gen(function* () {
          const { id, imageId } = yield* HttpRouter.params;
          if (!isId(id) || !isId(imageId)) return yield* notFound();
          const object = yield* Effect.tryPromise(() =>
            readDocumentImage(db, bucket, scope, id, imageId),
          );
          if (!object) return yield* notFound();
          const mediaType = object.httpMetadata?.contentType;
          return HttpServerResponse.fromWeb(
            new Response(object.body as unknown as ReadableStream<Uint8Array>, {
              headers: {
                ...privateHeaders,
                "content-type": Schema.is(ImageMediaType)(mediaType)
                  ? mediaType
                  : "application/octet-stream",
                "content-disposition": "inline",
                "content-length": String(object.size),
                "x-content-type-options": "nosniff",
                "content-security-policy": "default-src 'none'; sandbox",
                "cross-origin-resource-policy": "same-origin",
              },
            }),
          );
        }),
      { media: true },
    ),
    route("DELETE", fileApi(":id"), (scope) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isId(id)) return yield* notFound();
        const input = yield* HttpServerRequest.schemaBodyJson(
          FileDeletion,
        ).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(1),
          ),
          Effect.option,
        );
        if (input._tag === "None")
          return yield* jsonError(400, "Check the file revision.");
        const now = yield* Clock.currentTimeMillis;
        const { value: result, version } = yield* Effect.tryPromise(() =>
          deleteFileWithVersion(
            db,
            bucket,
            scope,
            id,
            input.value.revision,
            now,
          ),
        );
        if (!result) return yield* notFound();
        if (result !== "deleted") return yield* json(result, 409, version);
        yield* notifyEdit(scope);
        return HttpServerResponse.empty({
          status: 204,
          headers: writeHeaders(version),
        });
      }),
    ),
    content("preview"),
    content("download"),
  );
};
