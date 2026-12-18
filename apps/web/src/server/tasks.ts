import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { ByteSize, Clock, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  sameItemReference,
  workspaceItemReference,
} from "../item-reference-contract.ts";
import { PrivateRelationSearch } from "../search-contract.ts";
import {
  ItemRelationEndpoints,
  PrivateRelationQuery,
  itemDependencyApi,
  itemRelationApi,
  itemRelationsApi,
  itemRelationsChanged,
  privateMailRelationsApi,
  privateMailChoicesApi,
  privateMailSearchApi,
  PrivateRelationChoices,
  privateMailRelationsChanged,
  taskDependenciesChanged,
} from "../item-relations-contract.ts";
import {
  isCatalogFormat,
  filesVersionHeader,
  itemChangesApi,
  itemSourcesApi,
  itemsAccessChangedStatus,
  itemCursor,
  itemReadFormat,
  isWorkspaceItemsFormat,
  itemsAcceptFormatHeader,
  itemsAccountHeader,
  itemsCursorHeader,
  itemsFormat,
  itemsFormatHeader,
  itemsVersionHeader,
  parseItemCursor,
  workspaceItemsFormat,
} from "../item-sync-contract.ts";
import {
  SavedViewWrite,
  savedViewsApi,
  personalViewsApi,
  personalViewsChanged,
  workspaceViewsApi,
  viewsChanged,
} from "../saved-views-contract.ts";
import {
  ItemId,
  Tag,
  tagApi,
  TagCreate,
  tagsApi,
  tagsChanged,
} from "../items-contract.ts";
import { fileNameHeader, filesAccountHeader } from "../files-contract.ts";
import {
  taskAttachmentApi,
  taskAttachmentIdHeader,
  taskAttachmentLimitMiB,
  taskAttachmentsApi,
  taskInlineImageHeader,
} from "../task-attachment-contract.ts";
import {
  latestTaskDeploymentPath,
  taskRunLeasesPath,
} from "../task-run-contract.ts";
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
import {
  revisionedTaskViewsApi,
  RevisionedTaskViewWrite,
  taskViewsApi,
  TaskViewWrite,
} from "../task-views-contract.ts";
import {
  ConfiguredProject,
  Project,
  projectsChanged,
  taskProjectsApi,
} from "../task-projects-contract.ts";
import { TaskPageRequest, tasksPageApi } from "../task-page-contract.ts";
import {
  listTaskViews,
  writeRevisionedTaskView,
  writeTaskView,
} from "./task-views-store.ts";
import {
  listPersonalViews,
  listSavedViews,
  writePersonalView,
  writeSavedView,
  writeWorkspaceView,
} from "./saved-views-store.ts";
import {
  createTaskProject,
  createWorkspaceProject,
  readProjectsWithVersion,
  updateTaskProject,
} from "./task-projects-store.ts";
import { type NotifyItemChange } from "../workspace-change-contract.ts";
import { jsonError, privateHeaders, readFileName } from "./api-response.ts";
import { ownerId, type authHttp } from "./auth.ts";
import {
  listItemSources,
  notifyWorkspaceItems,
  readableWorkspaceIndexes,
  requireWorkspaceAccess,
  requestedItemAccess,
  allowsInitialItemAccess,
  requireWorkspaceActor,
  workspaceItemSourceAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";
import {
  searchQueryLimit,
  workspaceDependencyChoicesApi,
  workspaceItemApi,
  WorkspaceItemRef,
} from "../search-contract.ts";
import {
  resolveItemReference,
  workspacePrerequisiteChoices,
} from "./workspace-item.ts";
import {
  listItemRelations,
  setItemReferenceRelation,
  setItemRelation,
  setScopedPrivateMailRelation,
  setTaskDependency,
} from "./item-relations-store.ts";
import { searchPrivateRelations } from "./search.ts";
import {
  privateRelationChoices,
  readPrivateMailRelations,
} from "./private-mail-relations.ts";
import { readItemPage, readWorkspaceItemPage } from "./item-sync.ts";
import { creationAudienceHeader } from "../creation-destination.ts";
import {
  notifyCreation,
  requestCreation,
  type CreationParent,
} from "./creation-destination.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import {
  changeWorkspaceItemTag,
  createTag,
  removeTag,
  renameTag,
  tagCatalog,
} from "./items-store.ts";
import {
  activeTaskRunLeases,
  latestTaskDeployment,
} from "./task-runs-store.ts";
import {
  createTask,
  deleteTask,
  getTask,
  taskIndex,
  taskPage,
  taskVersion,
  updateTask,
} from "./tasks-store.ts";
import type { ContentScope } from "./content-scope.ts";
import { notifyEditor, requireEditorScope } from "./editor-scope.ts";
import { readImageUpload } from "./image-upload.ts";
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
      actor: WorkspaceActor,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    Effect.gen(function* () {
      // The default selection remains the caller's immutable initial workspace.
      const { context, allowed } = yield* requireWorkspaceAccess(
        db,
        "item-write",
      );
      const subjectId = context.actor.accountId;
      const access = yield* requestedItemAccess;
      if (
        access !== undefined &&
        (!access ||
          !(yield* Effect.tryPromise(() =>
            allowsInitialItemAccess(db, context.actor, access),
          )))
      )
        return yield* jsonError(
          itemsAccessChangedStatus,
          "Workspace access changed",
        );
      if (!allowed) return yield* jsonError(403, "Request not allowed");
      const request = yield* HttpServerRequest.HttpServerRequest;
      for (const header of [itemsAccountHeader, tasksAccountHeader]) {
        const expected = request.headers[header];
        if (expected !== undefined && expected !== subjectId)
          return yield* jsonError(403, "Request not allowed");
      }
      return yield* handler(subjectId, context.actor);
    });
  const editor = <E, R>(
    handler: (
      scope: ContentScope,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    media = false,
  ) => Effect.flatMap(requireEditorScope(db, { media }), handler);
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
        if (tag === "EditorAccessChanged")
          return jsonError(
            itemsAccessChangedStatus,
            "Workspace access changed",
          );
        if (tag === "AuthenticationRequired")
          return jsonError(401, "Sign in required");
        if (
          tag === "HookDenied" ||
          tag === "WorkspaceNotFound" ||
          tag === "WorkspaceAccountMismatch"
        )
          return jsonError(403, "Request not allowed");
        return jsonError(503, unavailable);
      }),
    );
  const attachmentsPath = taskAttachmentsApi(":taskId");
  const tagPath = tagApi(":id");
  const tagsUnavailable = "Tags are unavailable. Try again.";
  const itemResponse = (
    version: number | null,
    response: HttpServerResponse.HttpServerResponse,
  ) =>
    version === null
      ? response
      : HttpServerResponse.setHeader(
          response,
          itemsVersionHeader,
          String(version),
        );
  const attachmentPath = taskAttachmentApi(":taskId", ":attachmentId");
  const attachmentRoute = <E, R>(
    method: "GET" | "POST" | "DELETE",
    path: typeof attachmentsPath | typeof attachmentPath,
    handler: (
      account: ContentScope,
      taskId: string,
      attachmentId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) => {
    const access = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const attachment = (account: ContentScope) =>
        Effect.gen(function* () {
          const { taskId, attachmentId } = yield* HttpRouter.params;
          if (!isId(taskId)) return yield* jsonError(404, "Task not found.");
          if (path === attachmentPath && !isId(attachmentId))
            return yield* jsonError(404, "Screenshot not found.");
          return yield* handler(account, taskId, attachmentId ?? "");
        });
      if (
        method === "POST" &&
        request.headers[creationAudienceHeader] !== undefined
      )
        return yield* authenticated(attachment);
      return yield* editor(
        attachment,
        method === "GET" && path === attachmentPath,
      );
    });
    return HttpRouter.add(
      method,
      path,
      handle(method === "GET" ? access : http.protect(access)),
    );
  };

  const relationRoute = (
    method: "GET" | "PUT" | "DELETE",
    kind: "related" | "dependency" = "related",
  ) => {
    const dependency = kind === "dependency";
    const write = dependency ? setTaskDependency : setItemRelation;
    const path = dependency ? itemDependencyApi : itemRelationApi;
    const access = authenticated((account) =>
      Effect.gen(function* () {
        const { id, targetId } = yield* HttpRouter.params;
        if (!isId(id)) return yield* jsonError(404, "Item not found.");
        if (method === "GET") {
          const { headers } = yield* HttpServerRequest.HttpServerRequest;
          const related = yield* Effect.tryPromise(() =>
            listItemRelations(
              db,
              account,
              id,
              itemReadFormat(headers[itemsAcceptFormatHeader]),
            ),
          );
          return yield* related
            ? json(related)
            : jsonError(404, "Item not found.");
        }
        if (!isId(targetId)) return yield* jsonError(404, "Item not found.");
        if (id === targetId)
          return yield* jsonError(400, "Choose a different item.");
        const changed = yield* Effect.tryPromise(() =>
          write(db, account, id, targetId, method === "PUT"),
        );
        if (changed === null) return yield* jsonError(404, "Item not found.");
        if (changed === "cycle")
          return yield* jsonError(409, "This dependency would create a cycle.");
        if (changed)
          notifyItemChange(
            account,
            dependency ? taskDependenciesChanged : itemRelationsChanged,
          );
        return HttpServerResponse.empty({
          status: 204,
          headers: privateHeaders,
        });
      }),
    );
    return HttpRouter.add(
      method,
      method === "GET" ? itemRelationsApi(":id") : path(":id", ":targetId"),
      handle(
        method === "GET" ? access : http.protect(access),
        dependency
          ? "Task dependencies are unavailable. Try again."
          : "Related items are unavailable. Try again.",
      ),
    );
  };

  const privateMailChoices = HttpRouter.add(
    "POST",
    privateMailChoicesApi,
    handle(
      http.protect(
        Effect.gen(function* () {
          const actor = yield* requireWorkspaceActor;
          const access = yield* requestedItemAccess;
          const input = yield* readInput(PrivateRelationChoices);
          if (!access || Option.isNone(input))
            return yield* jsonError(404, "Related items unavailable.");
          const items = yield* Effect.tryPromise(() =>
            privateRelationChoices(db, actor, input.value, access),
          );
          return yield* json(items);
        }),
      ),
      "Related items are unavailable. Try again.",
    ),
  );

  const privateMailSearch = HttpRouter.add(
    "POST",
    privateMailSearchApi,
    handle(
      http.protect(
        Effect.gen(function* () {
          const actor = yield* requireWorkspaceActor;
          const access = yield* requestedItemAccess;
          const input = yield* readInput(PrivateRelationSearch);
          if (!access || Option.isNone(input))
            return yield* jsonError(404, "Related items unavailable.");
          const page = yield* Effect.tryPromise(() =>
            searchPrivateRelations(db, actor, input.value, access),
          );
          return yield* page
            ? json(page)
            : jsonError(404, "Related items unavailable.");
        }),
      ),
      "Related items are unavailable. Try again.",
    ),
  );

  const privateMailRelationRoute = (method: "POST" | "PUT" | "DELETE") =>
    HttpRouter.add(
      method,
      privateMailRelationsApi,
      handle(
        http.protect(
          Effect.gen(function* () {
            const actor = yield* requireWorkspaceActor;
            const access = yield* requestedItemAccess;
            if (!access)
              return yield* jsonError(404, "Related items unavailable.");
            if (method === "POST") {
              const input = yield* readInput(PrivateRelationQuery);
              if (Option.isNone(input))
                return yield* jsonError(404, "Related items unavailable.");
              const related = yield* Effect.tryPromise(() =>
                readPrivateMailRelations(db, actor, input.value, access),
              );
              return yield* related
                ? json(related)
                : jsonError(404, "Related items unavailable.");
            }
            const input = yield* readInput(ItemRelationEndpoints);
            if (Option.isNone(input))
              return yield* jsonError(404, "Related items unavailable.");
            const changed = yield* Effect.tryPromise(async () =>
              setScopedPrivateMailRelation(
                db,
                actor,
                input.value,
                method === "PUT",
                access,
              ),
            );
            if (changed === null)
              return yield* jsonError(404, "Related items unavailable.");
            if (changed)
              notifyItemChange(actor.accountId, privateMailRelationsChanged);
            return HttpServerResponse.empty({
              status: 204,
              headers: privateHeaders,
            });
          }),
        ),
        "Related items are unavailable. Try again.",
      ),
    );

  const writeProject = (method: "POST" | "PUT") =>
    HttpRouter.add(
      method,
      taskProjectsApi,
      handle(
        http.protect(
          editor((account) =>
            Effect.gen(function* () {
              const input = yield* readInput(
                typeof account === "string" ? ConfiguredProject : Project,
              );
              if (input._tag === "None")
                return yield* jsonError(400, "Check the project details.");
              const now = yield* Clock.currentTimeMillis;
              let scope = account;
              if (method === "POST" && typeof account !== "string") {
                const request = yield* HttpServerRequest.HttpServerRequest;
                if (request.headers[creationAudienceHeader] === undefined)
                  return yield* jsonError(
                    400,
                    "Review the workspace destination before creating a project.",
                  );
                const destination = yield* requestCreation(db);
                if ("error" in destination)
                  return yield* jsonError(422, destination.error);
                scope = destination;
              }
              const result = yield* Effect.tryPromise(() =>
                method === "PUT"
                  ? updateTaskProject(db, scope, input.value)
                  : typeof scope === "string"
                    ? createTaskProject(db, scope, input.value, now)
                    : createWorkspaceProject(db, scope, input.value, now),
              );
              if (!result.project)
                return yield* method === "POST"
                  ? jsonError(409, "Project ID is already in use.")
                  : jsonError(404, "Project not found.");
              if (result.changed)
                defer(
                  notifyEditor(db, account, notifyItemChange, projectsChanged),
                );
              return itemResponse(
                result.itemVersion,
                yield* json(result.project, method === "POST" ? 201 : 200),
              );
            }),
          ),
        ),
        "Projects are unavailable. Try again.",
      ),
    );

  const viewWriteRoute = (
    path: typeof savedViewsApi | typeof personalViewsApi,
  ) =>
    HttpRouter.add(
      "POST",
      path,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              if (request.headers[itemsAccountHeader] !== account)
                return yield* jsonError(403, "Request not allowed");
              const input = yield* readInput(SavedViewWrite);
              if (Option.isNone(input))
                return yield* jsonError(400, "Check the saved view details.");
              const now = yield* Clock.currentTimeMillis;
              const result = yield* Effect.tryPromise(() =>
                (path === personalViewsApi
                  ? writePersonalView
                  : writeSavedView)(db, account, input.value, now),
              );
              if (result === null)
                return yield* jsonError(404, "Saved view not found.");
              if (result === "conflict")
                return yield* jsonError(
                  409,
                  "The saved view changed. Try again.",
                );
              notifyItemChange(
                account,
                path === personalViewsApi ? personalViewsChanged : viewsChanged,
              );
              return result === "deleted"
                ? HttpServerResponse.empty({
                    status: 204,
                    headers: privateHeaders,
                  })
                : yield* json(result);
            }),
          ),
        ),
        "Saved views are unavailable. Try again.",
      ),
    );

  const workspaceViewWrite = HttpRouter.add(
    "POST",
    workspaceViewsApi,
    handle(
      http.protect(
        editor((scope) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (
              typeof scope === "string" ||
              request.headers[itemsAccountHeader] !== scope.accountId
            )
              return yield* jsonError(403, "Request not allowed");
            const input = yield* readInput(SavedViewWrite);
            if (Option.isNone(input))
              return yield* jsonError(400, "Check the saved view details.");
            const now = yield* Clock.currentTimeMillis;
            const result = yield* Effect.tryPromise(() =>
              writeWorkspaceView(db, scope, input.value, now),
            );
            if (result === "access-changed")
              return yield* jsonError(
                itemsAccessChangedStatus,
                "Workspace access changed",
              );
            if (result === "invalid")
              return yield* jsonError(400, "Use filters from this workspace.");
            if (result === null)
              return yield* jsonError(404, "Saved view not found.");
            if (result === "conflict")
              return yield* jsonError(
                409,
                "The saved view changed. Try again.",
              );
            defer(notifyEditor(db, scope, notifyItemChange, viewsChanged));
            return result === "deleted"
              ? HttpServerResponse.empty({
                  status: 204,
                  headers: privateHeaders,
                })
              : yield* json(result);
          }),
        ),
      ),
      "Saved views are unavailable. Try again.",
    ),
  );

  const scopedItemPath = workspaceItemApi(":workspaceId", ":id");
  const scopedItemRoute = (method: "GET" | "PUT" | "DELETE") => {
    const access = Effect.gen(function* () {
      const actor = yield* requireWorkspaceActor;
      const { workspaceId, id, kind, targetWorkspaceId, targetId } =
        yield* HttpRouter.params;
      const item = { workspaceId, id };
      const scope = yield* requestedItemAccess;
      if (
        !Schema.is(WorkspaceItemRef)(item) ||
        (scope !== undefined && scope?.workspaceId !== item.workspaceId)
      )
        return yield* jsonError(404, "Item not found.");
      if (method === "GET") {
        const { headers } = yield* HttpServerRequest.HttpServerRequest;
        const resolved = yield* Effect.tryPromise(() =>
          resolveItemReference(
            db,
            actor,
            workspaceItemReference(item),
            scope?.accessRevision,
            itemReadFormat(headers[itemsAcceptFormatHeader]),
          ),
        );
        return yield* resolved
          ? json(resolved.detail)
          : jsonError(404, "Item not found.");
      }
      const target = { workspaceId: targetWorkspaceId, id: targetId };
      if (
        !Schema.is(WorkspaceItemRef)(target) ||
        (kind !== "related" && kind !== "dependency" && kind !== "tag")
      )
        return yield* jsonError(404, "Item not found.");
      const endpoints = {
        source: workspaceItemReference(item),
        target: workspaceItemReference(target),
      };
      if (
        item.workspaceId !== target.workspaceId ||
        sameItemReference(endpoints.source, endpoints.target)
      )
        return yield* jsonError(
          400,
          "Choose a different item in this workspace.",
        );
      const grant = workspaceItemSourceAccess(
        actor,
        item.workspaceId,
        "write",
        scope?.accessRevision,
      );
      const writable = yield* Effect.tryPromise(async () =>
        db
          .prepare(grant.sql)
          .bind(...grant.bindings)
          .first<{ accessRevision: string; initial: number }>(),
      );
      if (!writable) return yield* jsonError(404, "Item not found.");
      const add = method === "PUT";
      const changed = yield* Effect.tryPromise(() => {
        if (kind === "tag")
          return changeWorkspaceItemTag(
            db,
            actor,
            item.workspaceId,
            item.id,
            target.id,
            writable.accessRevision,
            add,
          );
        return setItemReferenceRelation(
          db,
          actor,
          endpoints,
          kind,
          add,
          writable.accessRevision,
        );
      });
      if (changed === null) return yield* jsonError(404, "Item not found.");
      if (changed === "cycle")
        return yield* jsonError(409, "This dependency would create a cycle.");
      if (changed && writable.initial) {
        notifyItemChange(
          actor.accountId,
          kind === "tag"
            ? tagsChanged
            : kind === "related"
              ? itemRelationsChanged
              : taskDependenciesChanged,
        );
      } else if (changed)
        defer(
          notifyWorkspaceItems(db, item.workspaceId, notifyItemChange).catch(
            () => console.warn("Could not notify workspace item readers"),
          ),
        );
      return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
    });
    return HttpRouter.add(
      method,
      method === "GET"
        ? scopedItemPath
        : `${scopedItemPath}/:kind/:targetWorkspaceId/:targetId`,
      handle(
        method === "GET" ? access : http.protect(access),
        "Workspace item unavailable. Try again.",
      ),
    );
  };

  const prerequisiteChoices = Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const { workspaceId, id } = yield* HttpRouter.params;
    const item = { workspaceId, id };
    const scope = yield* requestedItemAccess;
    if (
      !Schema.is(WorkspaceItemRef)(item) ||
      (scope !== undefined && scope?.workspaceId !== item.workspaceId)
    )
      return yield* jsonError(404, "Item not found.");
    const { q = "" } = yield* HttpServerRequest.ParsedSearchParams;
    if (typeof q !== "string" || q.length > searchQueryLimit)
      return yield* jsonError(400, "Invalid task search.");
    const choices = yield* Effect.tryPromise(() =>
      workspacePrerequisiteChoices(
        db,
        actor,
        item.workspaceId,
        item.id,
        q,
        scope?.accessRevision,
      ),
    );
    return yield* choices ? json(choices) : jsonError(404, "Item not found.");
  });

  const readSources = Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers[itemsAccountHeader] !== actor.accountId)
      return yield* jsonError(403, "Request not allowed");
    const sources = yield* Effect.tryPromise(() => listItemSources(db, actor));
    if (sources === null) return yield* jsonError(401, "Sign in required");
    return yield* HttpServerResponse.json(sources, {
      headers: { ...privateHeaders, [itemsFormatHeader]: workspaceItemsFormat },
    });
  });

  const readChanges = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const requested = request.headers[itemsFormatHeader] ?? "";
    const accepted = itemReadFormat(request.headers[itemsAcceptFormatHeader]);
    const baseline = isWorkspaceItemsFormat(requested)
      ? workspaceItemsFormat
      : isCatalogFormat(requested)
        ? itemsFormat
        : requested;
    const format =
      accepted &&
      (isWorkspaceItemsFormat(accepted)
        ? baseline === workspaceItemsFormat
        : baseline === itemsFormat)
        ? accepted
        : baseline;
    const { after = "0" } = yield* HttpServerRequest.ParsedSearchParams;
    if (isWorkspaceItemsFormat(format)) {
      const actor = yield* requireWorkspaceActor;
      if (request.headers[itemsAccountHeader] !== actor.accountId)
        return yield* jsonError(403, "Request not allowed");
      const cursor = typeof after === "string" ? parseItemCursor(after) : null;
      if (!cursor) return yield* jsonError(400, "Invalid item cursor.");
      if (request.headers[workspaceIdHeader] !== cursor.workspaceId)
        return yield* jsonError(409, "Item cursor scope changed.");
      const page = yield* Effect.tryPromise(() =>
        readWorkspaceItemPage(db, actor, cursor, format),
      );
      if (page === "session-expired")
        return yield* jsonError(401, "Sign in required");
      if (page === "access-lost")
        return yield* jsonError(404, "Workspace unavailable.");
      if (page === "cursor-stale")
        return yield* jsonError(409, "Item cursor scope changed.");
      return yield* HttpServerResponse.json(page, {
        headers: {
          ...privateHeaders,
          [workspaceIdHeader]: cursor.workspaceId,
          [itemsFormatHeader]: format,
          [itemsVersionHeader]: String(page.version),
          [itemsCursorHeader]: itemCursor(cursor, page.version),
        },
      });
    }
    return yield* authenticated((account) =>
      Effect.gen(function* () {
        if (request.headers[itemsAccountHeader] !== account)
          return yield* jsonError(403, "Request not allowed");
        if (
          typeof after !== "string" ||
          !/^\d+$/u.test(after) ||
          !Number.isSafeInteger(Number(after))
        )
          return yield* jsonError(400, "Invalid item cursor.");
        const page = yield* Effect.tryPromise(() =>
          readItemPage(db, account, Number(after), format),
        );
        return yield* HttpServerResponse.json(page, {
          headers: {
            ...privateHeaders,
            [itemsVersionHeader]: String(page.version),
            ...(format === itemsFormat ||
            isCatalogFormat(format) ||
            format === "4"
              ? { [itemsFormatHeader]: format }
              : {}),
          },
        });
      }),
    );
  });

  return Layer.mergeAll(
    scopedItemRoute("GET"),
    HttpRouter.add(
      "GET",
      workspaceDependencyChoicesApi(":workspaceId", ":id"),
      handle(prerequisiteChoices, "Task choices are unavailable. Try again."),
    ),
    scopedItemRoute("PUT"),
    scopedItemRoute("DELETE"),
    HttpRouter.add(
      "GET",
      itemSourcesApi,
      handle(readSources, "Item sources are unavailable. Try again."),
    ),
    HttpRouter.add(
      "GET",
      itemChangesApi,
      handle(readChanges, "Items are unavailable. Try again."),
    ),
    relationRoute("GET"),
    relationRoute("PUT"),
    relationRoute("DELETE"),
    privateMailChoices,
    privateMailSearch,
    privateMailRelationRoute("POST"),
    privateMailRelationRoute("PUT"),
    privateMailRelationRoute("DELETE"),
    relationRoute("PUT", "dependency"),
    relationRoute("DELETE", "dependency"),
    viewWriteRoute(savedViewsApi),
    viewWriteRoute(personalViewsApi),
    workspaceViewWrite,
    HttpRouter.add(
      "GET",
      personalViewsApi,
      handle(
        authenticated((account, actor) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (request.headers[itemsAccountHeader] !== account)
              return yield* jsonError(403, "Request not allowed");
            const views = yield* Effect.tryPromise(() =>
              listPersonalViews(
                db,
                actor,
                itemReadFormat(request.headers[itemsAcceptFormatHeader]),
              ),
            );
            return yield* json(views);
          }),
        ),
        "Personal views are unavailable. Try again.",
      ),
    ),
    HttpRouter.add(
      "GET",
      taskProjectsApi,
      handle(
        editor((account) =>
          Effect.gen(function* () {
            const { projects, itemVersion } = yield* Effect.tryPromise(() =>
              readProjectsWithVersion(db, account),
            );
            return itemResponse(itemVersion, yield* json(projects));
          }),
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
      revisionedTaskViewsApi,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const { headers } = yield* HttpServerRequest.HttpServerRequest;
            if (headers[itemsAccountHeader] !== account)
              return yield* jsonError(403, "Request not allowed");
            const views = yield* Effect.tryPromise(() =>
              listSavedViews(
                db,
                account,
                "tasks",
                itemReadFormat(headers[itemsAcceptFormatHeader]),
              ),
            );
            return yield* json(views);
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "POST",
      revisionedTaskViewsApi,
      handle(
        http.protect(
          authenticated((account) =>
            Effect.gen(function* () {
              const { headers } = yield* HttpServerRequest.HttpServerRequest;
              if (headers[itemsAccountHeader] !== account)
                return yield* jsonError(403, "Request not allowed");
              const input = yield* readInput(RevisionedTaskViewWrite);
              if (Option.isNone(input))
                return yield* jsonError(400, "Check the task view details.");
              const now = yield* Clock.currentTimeMillis;
              const result = yield* Effect.tryPromise(() =>
                writeRevisionedTaskView(db, account, input.value, now),
              );
              if (result === "conflict")
                return yield* jsonError(
                  409,
                  "The saved view changed. Try again.",
                );
              if (!result || result === "deleted")
                return yield* jsonError(404, "Task view not found.");
              notifyItemChange(account, viewsChanged);
              return yield* json(result);
            }),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      taskViewsApi,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const { headers } = yield* HttpServerRequest.HttpServerRequest;
            const format = itemReadFormat(headers[itemsAcceptFormatHeader]);
            const views = yield* Effect.tryPromise(() =>
              listTaskViews(db, account, format),
            );
            return yield* json(views);
          }),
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
              if (view) notifyItemChange(account, viewsChanged);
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
        const destination =
          typeof account === "string"
            ? yield* requestCreation(db, {
                parents: [{ kind: "task", id: taskId }],
              })
            : undefined;
        if (destination && "error" in destination)
          return yield* jsonError(422, destination.error);
        const name = readFileName(request.headers[fileNameHeader]);
        if (!name)
          return yield* jsonError(400, "Rename the screenshot and try again.");
        const image = yield* readImageUpload;
        if (image === "tooLarge")
          return yield* jsonError(
            413,
            `Choose a PNG or JPEG up to ${taskAttachmentLimitMiB} MiB.`,
          );
        if (image === "unsupported")
          return yield* jsonError(415, "Choose or paste a PNG or JPEG image.");
        const now = yield* Clock.currentTimeMillis;
        const attachment = yield* Effect.tryPromise(() =>
          createTaskAttachment(
            db,
            bucket,
            account,
            taskId,
            { name, mediaType: image.mediaType },
            image.bytes,
            now,
            id,
            request.headers[taskInlineImageHeader] === "1",
            destination,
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
      taskRunLeasesPath,
      handle(
        authenticated((account) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const leases = yield* Effect.tryPromise(() =>
              activeTaskRunLeases(db, account, now),
            );
            return yield* json(leases);
          }),
        ),
      ),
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
          Effect.gen(function* () {
            const actor = yield* requireWorkspaceActor;
            const request = yield* HttpServerRequest.HttpServerRequest;
            const failureStatus =
              request.headers[creationAudienceHeader] !== undefined
                ? 422
                : request.headers[workspaceIdHeader] !== undefined
                  ? 400
                  : 409;
            const expected = request.headers[tasksAccountHeader];
            if (expected !== undefined && expected !== actor.accountId)
              return yield* jsonError(403, "Request not allowed");
            const input = yield* readInput(TaskCreate);
            if (input._tag === "None")
              return yield* jsonError(
                400,
                "Check the task title, due date and other fields.",
              );
            const parents: CreationParent[] = [];
            if (input.value.projectId)
              parents.push({ kind: "project", id: input.value.projectId });
            if (input.value.prerequisiteFor)
              parents.push({ kind: "task", id: input.value.prerequisiteFor });
            const destination = yield* requestCreation(db, { parents });
            if ("error" in destination)
              return yield* jsonError(failureStatus, destination.error);
            const now = yield* Clock.currentTimeMillis;
            const { task, changed, version } = yield* Effect.tryPromise(() =>
              createTask(
                db,
                { accountId: actor.accountId, kind: "owner" },
                input.value,
                now,
                destination,
              ),
            );
            if (!task) {
              const current = yield* requestCreation(db, { parents });
              return yield* jsonError(
                failureStatus,
                "error" in current
                  ? current.error
                  : "Check that the selected project, tags and images belong to this workspace.",
              );
            }
            if (changed)
              defer(
                notifyCreation(db, destination, notifyItemChange, tasksChanged),
              );
            return yield* json(task, 201, version);
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "PUT",
      taskApi(":id"),
      handle(
        http.protect(
          editor((account) =>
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
                  defer(
                    notifyEditor(db, account, notifyItemChange, tasksChanged),
                  );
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
          editor((account) =>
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
              defer(notifyEditor(db, account, notifyItemChange, tasksChanged));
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
          editor((account) =>
            Effect.gen(function* () {
              const input = yield* readInput(TagCreate);
              if (input._tag === "None")
                return yield* jsonError(400, "Enter a tag name.");
              const created = yield* Effect.tryPromise(() =>
                createTag(db, account, input.value.name),
              );
              if (!created) return yield* jsonError(400, "Enter a tag name.");
              if (created.changed)
                defer(notifyEditor(db, account, notifyItemChange, tagsChanged));
              return itemResponse(
                created.itemVersion,
                HttpServerResponse.setHeader(
                  yield* json(created.tag, 200, created.version),
                  filesVersionHeader,
                  String(created.filesVersion),
                ),
              );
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
              const renamed = yield* Effect.tryPromise(() =>
                renameTag(db, account, id, input.value.name),
              );
              if (renamed === "invalid")
                return yield* jsonError(400, "Enter a tag name.");
              if (renamed === "conflict")
                return yield* jsonError(
                  409,
                  "A tag with this name already exists.",
                );
              if (!renamed) return yield* jsonError(404, "Tag not found.");
              notifyItemChange(account, tagsChanged);
              return itemResponse(
                renamed.itemVersion,
                yield* json(renamed.tag),
              );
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
              return itemResponse(
                removed.itemVersion,
                HttpServerResponse.empty({
                  status: 204,
                  headers: privateHeaders,
                }),
              );
            }),
          ),
        ),
        tagsUnavailable,
      ),
    ),
  );
};
