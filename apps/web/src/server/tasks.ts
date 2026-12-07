import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { ByteSize, Clock, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ItemId,
  Tag,
  tagApi,
  TagCreate,
  tagsApi,
  tagsChanged,
} from "../items-contract.ts";
import { fileNameHeader } from "../files-contract.ts";
import { filesAccountHeader } from "../files-sync-contract.ts";
import {
  TaskAttachmentMediaType,
  taskAttachmentApi,
  taskAttachmentIdHeader,
  taskAttachmentLimit,
  taskAttachmentLimitMiB,
  taskAttachmentsApi,
  taskInlineImageHeader,
} from "../task-attachment-contract.ts";
import { latestTaskDeploymentPath } from "../task-run-contract.ts";
import {
  taskApi,
  TaskAssignee,
  TaskCreate,
  TaskDelete,
  tasksApi,
  tasksAccountHeader,
  tasksVersionHeader,
  tasksChanged,
  TaskUpdate,
} from "../tasks-contract.ts";
import { taskViewsApi, TaskViewWrite } from "../task-views-contract.ts";
import { Project, taskProjectsApi } from "../task-projects-contract.ts";
import { TaskPageRequest, tasksPageApi } from "../tasks-sync-contract.ts";
import { listTaskViews, writeTaskView } from "./task-views-store.ts";
import {
  createTaskProject,
  listTaskProjects,
  updateTaskProject,
} from "./task-projects-store.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import { jsonError, privateHeaders, readFileName } from "./api-response.ts";
import { AppAuth, ownerId, type authHttp } from "./auth.ts";
import { createTag, removeTag, renameTag, tagCatalog } from "./items-store.ts";
import { latestTaskDeployment } from "./task-runs-store.ts";
import {
  createTask,
  deleteTask,
  getTask,
  taskIndex,
  taskPage,
  taskVersion,
  updateTask,
} from "./tasks-store.ts";
import { detectFilePreviewType } from "../file-preview-type.ts";
import {
  createTaskAttachment,
  listTaskAttachments,
  purgeTaskAttachment,
  readTaskAttachment,
  removeTaskAttachment,
} from "./task-attachments-store.ts";

const versionHeaders = (version: number) => ({
  ...privateHeaders,
  [tasksVersionHeader]: String(version),
});
const json = (value: unknown, status = 200, version?: number) =>
  HttpServerResponse.json(value, {
    status,
    headers: version === undefined ? privateHeaders : versionHeaders(version),
  });
const readInput = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(128),
    ),
    Effect.option,
  );
const isId = Schema.is(ItemId);
const decodeTaskPageRequest = Schema.decodeUnknownOption(TaskPageRequest);

export const tasksRoutes = (
  http: ReturnType<typeof authHttp>,
  { DB: db, FILE_UPLOADS: bucket }: Pick<WorkerEnv, "DB" | "FILE_UPLOADS">,
  defer: (work: Promise<unknown>) => void,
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
      const expectedAccount = request.headers[tasksAccountHeader];
      if (expectedAccount !== undefined && expectedAccount !== subjectId)
        return yield* jsonError(403, "Request not allowed");
      return yield* handler(subjectId);
    });
  const handle = <E, R>(
    handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    unavailable = "Tasks are unavailable. Try again.",
  ) =>
    handler.pipe(
      Effect.catch((error) => {
        const tag =
          typeof error === "object" && error !== null && "_tag" in error
            ? error._tag
            : null;
        if (tag === "AuthenticationRequired")
          return jsonError(401, "Sign in required");
        if (tag === "HookDenied") return jsonError(403, "Request not allowed");
        return jsonError(503, unavailable);
      }),
    );
  const attachmentsPath = taskAttachmentsApi(":taskId");
  const tagPath = tagApi(":id");
  const tagsUnavailable = "Tags are unavailable. Try again.";
  const attachmentPath = taskAttachmentApi(":taskId", ":attachmentId");
  const attachmentRoute = <E, R>(
    method: "GET" | "POST" | "DELETE",
    path: typeof attachmentsPath | typeof attachmentPath,
    handler: (
      account: string,
      taskId: string,
      attachmentId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) => {
    const access = authenticated((account) =>
      Effect.gen(function* () {
        const { taskId, attachmentId } = yield* HttpRouter.params;
        if (!isId(taskId)) return yield* jsonError(404, "Task not found.");
        if (path === attachmentPath && !isId(attachmentId))
          return yield* jsonError(404, "Screenshot not found.");
        return yield* handler(account, taskId, attachmentId ?? "");
      }),
    );
    return HttpRouter.add(
      method,
      path,
      handle(method === "GET" ? access : http.protect(access)),
    );
  };

  const writeProject = (method: "POST" | "PUT") =>
    HttpRouter.add(
      method,
      taskProjectsApi,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const input = yield* readInput(Project);
              if (input._tag === "None")
                return yield* jsonError(400, "Check the project details.");
              const now = yield* Clock.currentTimeMillis;
              const project = yield* Effect.tryPromise(() =>
                method === "POST"
                  ? createTaskProject(db, account, input.value, now)
                  : updateTaskProject(db, account, input.value),
              );
              return yield* project
                ? json(project, method === "POST" ? 201 : 200)
                : jsonError(404, "Project not found.");
            }),
          ),
        ),
        "Projects are unavailable. Try again.",
      ),
    );

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      taskProjectsApi,
      handle(
        authenticated((account) =>
          Effect.tryPromise(() => listTaskProjects(db, account)).pipe(
            Effect.flatMap((projects) => json(projects)),
          ),
        ),
        "Projects are unavailable. Try again.",
      ),
    ),
    writeProject("POST"),
    writeProject("PUT"),
    HttpRouter.add(
      "GET",
      tasksPageApi,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const { version, after } =
              yield* HttpServerRequest.ParsedSearchParams;
            const continuation = Option.getOrUndefined(
              decodeTaskPageRequest({ version, after }),
            );
            if ((version !== undefined || after !== undefined) && !continuation)
              return yield* jsonError(400, "Invalid task page cursor.");
            const page = yield* Effect.tryPromise(() =>
              taskPage(db, account, continuation),
            );
            return page
              ? yield* json(page)
              : HttpServerResponse.empty({
                  status: 409,
                  headers: privateHeaders,
                });
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      taskViewsApi,
      handle(
        authenticated((account) =>
          Effect.tryPromise(() => listTaskViews(db, account)).pipe(
            Effect.flatMap((views) => json(views)),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "POST",
      taskViewsApi,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const input = yield* readInput(TaskViewWrite);
              if (input._tag === "None")
                return yield* jsonError(400, "Check the task view details.");
              const now = yield* Clock.currentTimeMillis;
              const view = yield* Effect.tryPromise(() =>
                writeTaskView(db, account, input.value, now),
              );
              return yield* view
                ? json(view)
                : jsonError(404, "Task view not found.");
            }),
          ),
        ),
      ),
    ),
    attachmentRoute("GET", attachmentsPath, (account, taskId) =>
      Effect.gen(function* () {
        const task = yield* Effect.tryPromise(() =>
          getTask(db, account, taskId),
        );
        if (!task) return yield* jsonError(404, "Task not found.");
        const attachments = yield* Effect.tryPromise(() =>
          listTaskAttachments(db, account, taskId),
        );
        return yield* json({ attachments });
      }),
    ),
    attachmentRoute("POST", attachmentsPath, (account, taskId) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const id = request.headers[taskAttachmentIdHeader];
        if (id !== undefined && !isId(id))
          return yield* jsonError(400, "Invalid screenshot ID.");
        const name = readFileName(request.headers[fileNameHeader]);
        if (!name)
          return yield* jsonError(400, "Rename the screenshot and try again.");
        const tooLarge = () =>
          jsonError(
            413,
            `Choose a PNG or JPEG up to ${taskAttachmentLimitMiB} MiB.`,
          );
        if (Number(request.headers["content-length"]) > taskAttachmentLimit)
          return yield* tooLarge();
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.bytes(taskAttachmentLimit),
          ),
          Effect.option,
        );
        if (body._tag === "None" || body.value.byteLength > taskAttachmentLimit)
          return yield* tooLarge();
        const mediaType = detectFilePreviewType(new Uint8Array(body.value));
        if (!Schema.is(TaskAttachmentMediaType)(mediaType))
          return yield* jsonError(415, "Choose or paste a PNG or JPEG image.");
        const now = yield* Clock.currentTimeMillis;
        const attachment = yield* Effect.tryPromise(() =>
          createTaskAttachment(
            db,
            bucket,
            account,
            taskId,
            { name, mediaType },
            body.value,
            now,
            id,
            request.headers[taskInlineImageHeader] === "1",
          ),
        );
        return yield* attachment
          ? json(attachment, 201)
          : jsonError(404, "Task not found.");
      }),
    ),
    attachmentRoute("GET", attachmentPath, (account, taskId, id) =>
      Effect.gen(function* () {
        const stored = yield* Effect.tryPromise(() =>
          readTaskAttachment(db, bucket, account, taskId, id),
        );
        if (!stored) return yield* jsonError(404, "Screenshot not found.");
        const { attachment, object } = stored;
        return HttpServerResponse.fromWeb(
          new Response(object.body as unknown as ReadableStream<Uint8Array>, {
            headers: {
              ...privateHeaders,
              "content-type": attachment.mediaType,
              "content-disposition": "inline",
              "content-length": String(object.size),
              "x-content-type-options": "nosniff",
              "content-security-policy": "default-src 'none'; sandbox",
              "cross-origin-resource-policy": "same-origin",
            },
          }),
        );
      }),
    ),
    attachmentRoute("DELETE", attachmentPath, (account, taskId, id) =>
      Effect.gen(function* () {
        const removed = yield* Effect.tryPromise(() =>
          removeTaskAttachment(db, account, taskId, id),
        );
        if (!removed) return yield* jsonError(404, "Screenshot not found.");
        defer(
          purgeTaskAttachment(db, bucket, account, taskId, id).catch(() =>
            console.warn("Could not finish screenshot cleanup"),
          ),
        );
        return HttpServerResponse.empty({
          status: 204,
          headers: privateHeaders,
        });
      }),
    ),
    HttpRouter.add(
      "GET",
      latestTaskDeploymentPath,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            if (account !== ownerId)
              return yield* jsonError(403, "Request not allowed");
            const deployment = yield* Effect.tryPromise(() =>
              latestTaskDeployment(db, account),
            );
            return yield* json(deployment);
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      tasksApi,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const { since, assignee: assigneeParam } =
              yield* HttpServerRequest.ParsedSearchParams;
            const assignee =
              assigneeParam === "unassigned" ? null : assigneeParam;
            if (assignee !== undefined && !Schema.is(TaskAssignee)(assignee))
              return yield* jsonError(400, "Choose a valid assignee.");
            if (typeof since === "string") {
              const version = yield* Effect.tryPromise(() =>
                taskVersion(db, account),
              );
              if (since === String(version))
                return HttpServerResponse.empty({
                  status: 204,
                  headers: privateHeaders,
                });
            }
            const index = yield* Effect.tryPromise(() =>
              taskIndex(db, account, assignee),
            );
            return yield* json(index);
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "POST",
      tasksApi,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const input = yield* readInput(TaskCreate);
              if (input._tag === "None")
                return yield* jsonError(
                  400,
                  "Check the task title, due date and other fields.",
                );
              const now = yield* Clock.currentTimeMillis;
              const { task, changed, version } = yield* Effect.tryPromise(() =>
                createTask(
                  db,
                  { accountId: account, kind: "owner" },
                  input.value,
                  now,
                ),
              );
              if (changed) notifyItemChange(account, tasksChanged);
              return yield* task
                ? json(task, 201, version)
                : jsonError(409, "Could not create the task.");
            }),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "PUT",
      taskApi(":id"),
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const { id } = yield* HttpRouter.params;
              if (!Schema.is(ItemId)(id))
                return yield* jsonError(404, "Task not found.");
              const input = yield* readInput(TaskUpdate);
              if (input._tag === "None")
                return yield* jsonError(
                  400,
                  "Check the task title, due date and other fields.",
                );
              const now = yield* Clock.currentTimeMillis;
              const result = yield* Effect.tryPromise(() =>
                updateTask(db, account, id, input.value, now),
              );
              switch (result.status) {
                case "updated":
                  notifyItemChange(account, tasksChanged);
                  return yield* json(result.task, 200, result.version);
                case "missing":
                  return yield* jsonError(404, "Task not found.");
                case "stale":
                  return yield* json(result.task, 409, result.version);
                case "unavailable":
                  return yield* jsonError(
                    400,
                    "One or more tags, images, or the project are unavailable.",
                  );
              }
            }),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      taskApi(":id"),
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const { id } = yield* HttpRouter.params;
              if (!isId(id)) return yield* jsonError(404, "Task not found.");
              const input = yield* readInput(TaskDelete);
              if (input._tag === "None")
                return yield* jsonError(400, "A task revision is required.");
              const result = yield* Effect.tryPromise(() =>
                deleteTask(db, account, id, input.value.revision),
              );
              if (result.status === "conflict")
                return yield* jsonError(409, "The task changed. Try again.");
              if (result.status === "missing")
                return HttpServerResponse.setHeaders(
                  yield* jsonError(404, "Task not found."),
                  versionHeaders(result.version),
                );
              notifyItemChange(account, tasksChanged);
              return HttpServerResponse.empty({
                status: 204,
                headers: versionHeaders(result.version),
              });
            }),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      tagsApi,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const expectedAccount = request.headers[filesAccountHeader];
            if (expectedAccount !== undefined && expectedAccount !== account)
              return yield* jsonError(403, "Request not allowed");
            const { results } = yield* Effect.tryPromise(() =>
              tagCatalog(db, account).all<Tag>(),
            );
            return yield* json(results);
          }),
        ),
        tagsUnavailable,
      ),
    ),
    HttpRouter.add(
      "POST",
      tagsApi,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const expectedAccount = request.headers[filesAccountHeader];
              if (expectedAccount !== undefined && expectedAccount !== account)
                return yield* jsonError(403, "Files access denied");
              const input = yield* readInput(TagCreate);
              if (input._tag === "None")
                return yield* jsonError(400, "Enter a tag name.");
              const created = yield* Effect.tryPromise(() =>
                createTag(db, account, input.value.name),
              );
              if (!created) return yield* jsonError(400, "Enter a tag name.");
              if (created.changed) notifyItemChange(account, tagsChanged);
              return yield* json(created.tag, 200, created.version);
            }),
          ),
        ),
        tagsUnavailable,
      ),
    ),
    HttpRouter.add(
      "PUT",
      tagPath,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const { id } = yield* HttpRouter.params;
              if (!isId(id)) return yield* jsonError(404, "Tag not found.");
              const input = yield* readInput(TagCreate);
              if (input._tag === "None")
                return yield* jsonError(400, "Enter a tag name.");
              const tag = yield* Effect.tryPromise(() =>
                renameTag(db, account, id, input.value.name),
              );
              if (tag === "invalid")
                return yield* jsonError(400, "Enter a tag name.");
              if (tag === "conflict")
                return yield* jsonError(
                  409,
                  "A tag with this name already exists.",
                );
              if (!tag) return yield* jsonError(404, "Tag not found.");
              notifyItemChange(account, tagsChanged);
              return yield* json(tag);
            }),
          ),
        ),
        tagsUnavailable,
      ),
    ),
    HttpRouter.add(
      "DELETE",
      tagPath,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const { id } = yield* HttpRouter.params;
              if (!isId(id)) return yield* jsonError(404, "Tag not found.");
              const removed = yield* Effect.tryPromise(() =>
                removeTag(db, account, id),
              );
              if (!removed) return yield* jsonError(404, "Tag not found.");
              notifyItemChange(account, tagsChanged);
              return HttpServerResponse.empty({
                status: 204,
                headers: privateHeaders,
              });
            }),
          ),
        ),
        tagsUnavailable,
      ),
    ),
  );
};
