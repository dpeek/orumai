import type { D1Database } from "@cloudflare/workers-types";
import { Data, Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { filesAccountHeader } from "../files-contract.ts";
import { itemsAccountHeader, parseItemCursor } from "../item-sync-contract.ts";
import { tasksAccountHeader } from "../tasks-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import type {
  ItemChange,
  NotifyItemChange,
} from "../workspace-change-contract.ts";
import type { ContentScope } from "./content-scope.ts";
import {
  allowsInitialItemAccess,
  notifyWorkspaceItems,
  readableWorkspaceIndexes,
  requestedItemAccess,
  resolveWorkspaceAccess,
  requireWorkspaceActor,
  WorkspaceAccountMismatch,
} from "./workspace-access.ts";

export class EditorAccessChanged extends Data.TaggedError(
  "EditorAccessChanged",
)<{}> {}

// Unqualified requests are always private. A shared editor needs both the
// workspace selector and the exact grant used to load the item. Browser image
// and download links can't send request headers, so pin their GET URLs too.
export const requireEditorScope = (
  db: D1Database,
  { media = false }: { media?: boolean } = {},
) =>
  Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const { headers, method } = yield* HttpServerRequest.HttpServerRequest;
    for (const header of [tasksAccountHeader, filesAccountHeader]) {
      if (headers[header] !== undefined && headers[header] !== actor.accountId)
        return yield* new WorkspaceAccountMismatch();
    }

    let workspaceId = headers[workspaceIdHeader];
    let access = yield* requestedItemAccess;
    const query = yield* HttpServerRequest.ParsedSearchParams;
    if (query.workspaceId !== undefined || query.accessRevision !== undefined) {
      if (
        !media ||
        method !== "GET" ||
        typeof query.workspaceId !== "string" ||
        typeof query.accessRevision !== "string" ||
        workspaceId !== undefined ||
        access !== undefined
      )
        return yield* new EditorAccessChanged();
      workspaceId = query.workspaceId;
      access = parseItemCursor(`${workspaceId}.${query.accessRevision}.0`);
    }
    if (workspaceId === undefined) {
      if (
        access !== undefined &&
        (!access ||
          !(yield* Effect.tryPromise(() =>
            allowsInitialItemAccess(db, actor, access),
          )))
      )
        return yield* new EditorAccessChanged();
      // Keep the original owner check for clients without a replica cursor.
      if (access === undefined) {
        const { allowed } = yield* resolveWorkspaceAccess(
          db,
          actor,
          null,
          "item-write",
        );
        if (!allowed) return yield* new WorkspaceAccountMismatch();
      }
      return actor.accountId;
    }

    if (
      !access ||
      access.workspaceId !== workspaceId ||
      (!media &&
        !headers[itemsAccountHeader] &&
        !headers[tasksAccountHeader] &&
        !headers[filesAccountHeader])
    )
      return yield* new EditorAccessChanged();

    const { accessRevision } = access;
    const guard = () => {
      const grant = readableWorkspaceIndexes(actor, accessRevision);
      return {
        sql: `EXISTS (SELECT 1 FROM (${grant.sql}) WHERE id = ? AND writable AND NOT initial)`,
        bindings: [...grant.bindings, workspaceId],
      };
    };
    const { sql, bindings } = guard();
    const allowed = yield* Effect.tryPromise(() =>
      db
        .prepare(`SELECT 1 WHERE ${sql}`)
        .bind(...bindings)
        .first(),
    );
    if (!allowed) return yield* new EditorAccessChanged();
    return {
      accountId: actor.accountId,
      workspaceId,
      guard,
    } satisfies ContentScope;
  });

export const notifyEditor = async (
  db: D1Database,
  scope: ContentScope,
  notify: NotifyItemChange,
  change: ItemChange,
) => {
  if (typeof scope === "string") notify(scope, change);
  else
    await notifyWorkspaceItems(db, scope.workspaceId, notify).catch(() =>
      console.warn("Could not notify workspace item readers"),
    );
};
