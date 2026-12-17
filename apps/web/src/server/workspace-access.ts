import type { D1Database } from "@cloudflare/workers-types";
import { Data, Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import {
  itemsAccountHeader,
  itemsAccessHeader,
  parseItemCursor,
  type ItemSource,
} from "../item-sync-contract.ts";
import { WorkspaceId, workspaceIdHeader } from "../workspaces-contract.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import { AppAuth } from "./auth.ts";

export type WorkspaceActor = {
  accountId: string;
  sessionId: string;
  securityRevision: string;
};

export type WorkspaceContext = {
  actor: WorkspaceActor;
  workspaceId: string;
};

type WorkspaceOperation =
  "metadata" | "manage" | "item-read" | "item-write" | "privileged";

export class WorkspaceNotFound extends Data.TaggedError(
  "WorkspaceNotFound",
)<{}> {}
export class WorkspaceAccountMismatch extends Data.TaggedError(
  "WorkspaceAccountMismatch",
)<{}> {}

export const requireWorkspaceActor = Effect.gen(function* () {
  const auth = yield* AppAuth;
  const { subjectId, sessionId, securityRevision } = yield* auth.requireSession;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const expected = request.headers[itemsAccountHeader];
  if (expected !== undefined && expected !== subjectId)
    return yield* new WorkspaceAccountMismatch();
  return { accountId: subjectId, sessionId, securityRevision };
});

export const activeWorkspaceActor = (actor: WorkspaceActor) => ({
  sql: `SELECT a.id FROM accounts a
    JOIN oneapp_auth_sessions s ON s.subject_id = a.id
      AND s.security_revision = a.security_revision
    WHERE a.id = ? AND a.active = 1
      AND s.session_id = ? AND s.security_revision = ?
      AND min(s.expires_at, s.absolute_expires_at) > ?`,
  bindings: [
    actor.accountId,
    actor.sessionId,
    actor.securityRevision,
    Date.now(),
  ],
});

// Content access requires a grant in addition to an accepted membership.
// Initial workspaces use the account write path and remain owner-only.
export const workspaceContentAccess = (
  workspace: string,
  actor: string,
  allowMember = true,
) => `EXISTS (
  SELECT 1 FROM teams content_workspace
  JOIN workspace_item_readers content_grant ON content_grant.workspace_id = content_workspace.id
    AND content_workspace.id = ${workspace}
  JOIN accounts content_actor ON content_actor.id = content_grant.account_id
    AND content_actor.id = ${actor} AND content_actor.active = 1
  WHERE (content_workspace.owner_id = content_actor.id${
    allowMember
      ? ` OR (
    content_grant.can_edit = 1 AND NOT EXISTS (
      SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = content_workspace.id
    ) AND EXISTS (SELECT 1 FROM team_memberships m WHERE m.team_id = content_workspace.id
      AND m.account_id = content_actor.id AND m.accepted_at IS NOT NULL)
  )`
      : ""
  })
)`;

export const itemReadSources = `SELECT t.id AS workspaceId, r.revision AS accessRevision, t.name,
    w.account_id AS initialAccount, a.id AS accountId, t.owner_id = a.id AS owner,
    (t.owner_id = a.id OR r.can_edit = 1) AS writable
  FROM active_actor a
  JOIN workspace_item_readers r ON r.account_id = a.id
  JOIN teams t ON t.id = r.workspace_id
  LEFT JOIN account_initial_workspaces w ON w.workspace_id = t.id
  WHERE (t.owner_id = a.id AND (w.account_id IS NULL OR w.account_id = a.id))
    OR (w.account_id IS NULL AND EXISTS (
      SELECT 1 FROM team_memberships m
      WHERE m.team_id = t.id AND m.account_id = a.id AND m.accepted_at IS NOT NULL
    ))`;

export const listItemSources = async (
  db: D1Database,
  actor: WorkspaceActor,
): Promise<ItemSource[] | null> => {
  const active = activeWorkspaceActor(actor);
  const { results } = await db
    .prepare(
      `WITH active_actor AS (${active.sql}), readable AS (${itemReadSources})
     SELECT r.workspaceId, r.accessRevision, r.initialAccount, r.name, r.writable, r.owner FROM active_actor LEFT JOIN readable r ON 1
     ORDER BY r.initialAccount IS NULL, r.workspaceId`,
    )
    .bind(...active.bindings)
    .all<{
      workspaceId: string | null;
      accessRevision: string;
      initialAccount: string | null;
      name: string | null;
      writable: number;
      owner: number;
    }>();
  if (!results.length) return null;
  return results.flatMap(
    ({ workspaceId, accessRevision, initialAccount, name, writable, owner }) =>
      workspaceId === null
        ? []
        : [
            {
              workspaceId,
              accessRevision,
              initial: initialAccount !== null,
              writable: Boolean(writable),
              owner: Boolean(owner),
              name: name!,
            },
          ],
  );
};

export const workspaceItemReaders = async (
  db: D1Database,
  workspaceId: string,
) => {
  const { results } = await db
    .prepare(
      `WITH active_actor AS (
       SELECT a.id FROM workspace_item_readers r JOIN accounts a ON a.id = r.account_id
       WHERE r.workspace_id = ?1 AND a.active = 1
     ), readable AS (${itemReadSources})
     SELECT accountId, accessRevision FROM readable WHERE workspaceId = ?1`,
    )
    .bind(workspaceId)
    .all<{ accountId: string; accessRevision: string }>();
  return results;
};

export const notifyWorkspaceItems = async (
  db: D1Database,
  workspaceId: string,
  notify: NotifyItemChange,
) => {
  const readers = await workspaceItemReaders(db, workspaceId);
  for (const { accountId, accessRevision } of readers)
    notify(accountId, {
      type: "items.workspace-changed",
      workspaceId,
      accessRevision,
    });
};

export const readableWorkspaceIndexes = (
  actor: WorkspaceActor,
  revision?: string,
) => {
  const active = activeWorkspaceActor(actor);
  return {
    sql: `WITH active_actor AS (${active.sql}), readable AS (${itemReadSources})
      SELECT workspaceId AS id, name, initialAccount IS NOT NULL AS initial, accessRevision, writable FROM readable
      ${revision === undefined ? "" : "WHERE accessRevision = ?"}`,
    bindings:
      revision === undefined ? active.bindings : [...active.bindings, revision],
  };
};

export const workspaceItemSourceAccess = (
  actor: WorkspaceActor,
  workspaceId: string,
  permission: "read" | "write",
  revision?: string,
) => {
  const readable = readableWorkspaceIndexes(actor, revision);
  return {
    sql: `SELECT * FROM (${readable.sql}) WHERE id = ?${permission === "write" ? " AND writable" : ""}`,
    bindings: [...readable.bindings, workspaceId],
  };
};

export const requestedItemAccess = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const cursor = request.headers[itemsAccessHeader];
  return cursor === undefined ? undefined : parseItemCursor(cursor);
});

export const allowsInitialItemAccess = async (
  db: D1Database,
  actor: WorkspaceActor,
  access: NonNullable<ReturnType<typeof parseItemCursor>>,
) => {
  const scope = readableWorkspaceIndexes(actor, access.accessRevision);
  return db
    .prepare(`SELECT id FROM (${scope.sql}) WHERE initial AND id = ?`)
    .bind(...scope.bindings, access.workspaceId)
    .first();
};

// Only the caller's initial workspace can use the private item scope.
// Workspace membership never authorizes instance or runner operations.
const operationRule = {
  metadata: "1",
  manage: "role = 'owner'",
  "item-read": "isInitial = 1 AND role = 'owner'",
  "item-write": "isInitial = 1 AND role = 'owner'",
  privileged: "0",
} satisfies Record<WorkspaceOperation, string>;

const workspaceAccess = (
  actor: WorkspaceActor,
  workspaceId: string | null,
  operation: WorkspaceOperation,
) => {
  const activeActor = activeWorkspaceActor(actor);
  return {
    sql: `SELECT *, (${operationRule[operation]}) AS allowed FROM (
      SELECT t.id, t.name, t.name_revision AS revision,
        w.workspace_id IS NOT NULL AS isInitial,
        CASE WHEN t.owner_id = actor.id THEN 'owner' ELSE 'member' END AS role
      FROM (${activeActor.sql}) actor
      JOIN teams t ON t.id = COALESCE(?, (
        SELECT workspace_id FROM account_initial_workspaces WHERE account_id = actor.id
      ))
      LEFT JOIN account_initial_workspaces w ON w.workspace_id = t.id
      WHERE (w.workspace_id IS NOT NULL AND w.account_id = actor.id AND t.owner_id = actor.id)
        OR (w.workspace_id IS NULL AND (t.owner_id = actor.id OR EXISTS (
          SELECT 1 FROM team_memberships m
          WHERE m.team_id = t.id AND m.account_id = actor.id AND m.accepted_at IS NOT NULL
        )))
    )`,
    bindings: [...activeActor.bindings, workspaceId],
  };
};

export const resolveWorkspaceAccess = (
  db: D1Database,
  actor: WorkspaceActor,
  workspaceId: string | null,
  operation: WorkspaceOperation,
) =>
  Effect.gen(function* () {
    if (workspaceId !== null && !Schema.is(WorkspaceId)(workspaceId))
      return yield* new WorkspaceNotFound();
    const access = workspaceAccess(actor, workspaceId, operation);
    const row = yield* Effect.tryPromise(() =>
      db
        .prepare(access.sql)
        .bind(...access.bindings)
        .first<{
          id: string;
          name: string;
          revision: number;
          role: "owner" | "member";
          isInitial: number;
          allowed: number;
        }>(),
    );
    if (!row) return yield* new WorkspaceNotFound();
    const { id, name, revision, role, isInitial, allowed } = row;
    const context: WorkspaceContext = { actor, workspaceId: id };
    return {
      context,
      workspace: { id, name, revision, role, membershipOpen: !isInitial },
      allowed: Boolean(allowed),
    };
  });

export const requireWorkspaceAccess = (
  db: D1Database,
  operation: WorkspaceOperation,
  pathWorkspaceId?: string,
) =>
  Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const explicit = request.headers[workspaceIdHeader];
    if (
      explicit !== undefined &&
      pathWorkspaceId !== undefined &&
      explicit !== pathWorkspaceId
    )
      return yield* new WorkspaceNotFound();
    return yield* resolveWorkspaceAccess(
      db,
      actor,
      pathWorkspaceId ?? explicit ?? null,
      operation,
    );
  });

// Include this predicate in the statement that uses context.workspaceId.
// The context carries identity and scope only. The statement rechecks access.
export const workspaceAccessGuard = (
  context: WorkspaceContext,
  operation: WorkspaceOperation,
) => {
  const access = workspaceAccess(context.actor, context.workspaceId, operation);
  return {
    sql: `EXISTS (SELECT 1 FROM (${access.sql}) WHERE allowed = 1)`,
    bindings: access.bindings,
  };
};
