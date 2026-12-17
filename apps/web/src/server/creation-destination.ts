import type { D1Database } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  creationAudienceHeader,
  creationAccessHeader,
  creationDestinationsApi,
  creationProjectHeader,
  creationProblems,
  type CreationWorkspace,
  privateAudience,
  resolveDestination,
} from "../creation-destination.ts";
import {
  type ItemChange,
  type NotifyItemChange,
} from "../workspace-change-contract.ts";
import { ItemId } from "../items-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { validItemId } from "./items-store.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import {
  activeWorkspaceActor,
  notifyWorkspaceItems,
  requestedItemAccess,
  requireWorkspaceActor,
  workspaceContentAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

type Principal = WorkspaceActor | { accountId: string };
type Guard = { sql: string; bindings: (string | number)[] };
export type CreationScope = {
  workspaceId: string;
  accountId: string;
  initial: boolean;
  owner: boolean;
  accessRevision: string;
  guard: () => Guard;
};
export type CreationParent = {
  kind: "project" | "task" | "document";
  id: string;
  workspaceId?: string;
};

// Pending invitations and access changes invalidate a previously reviewed
// destination, including between an upload reservation and publication.
const audience = `(SELECT json_group_array(receipt ORDER BY receipt) FROM (
  SELECT 'member:' || m.invitation_id || ':' || coalesce(m.accepted_at, 'pending') AS receipt
    FROM team_memberships m WHERE m.team_id = t.id AND m.account_id <> t.owner_id
  UNION ALL
  SELECT 'reader:' || r.revision FROM workspace_item_readers r
    WHERE r.workspace_id = t.id AND r.account_id <> t.owner_id
))`;

const writableWorkspaces = (
  principal: Principal,
  includeAudience = true,
  initialOnly = false,
) => {
  const actor =
    "sessionId" in principal
      ? activeWorkspaceActor(principal)
      : {
          sql: "SELECT id FROM accounts WHERE id = ? AND active = 1",
          bindings: [principal.accountId],
        };
  const scoped = "sessionId" in principal;
  return {
    sql: `SELECT t.id, t.name, w.account_id IS NOT NULL AS initial, t.owner_id = a.id AS owner,
      ${includeAudience ? audience : "NULL"} AS audience, r.revision AS accessRevision
      FROM (${actor.sql}) a JOIN teams t ON ${workspaceContentAccess("t.id", "a.id")}
      JOIN workspace_item_readers r ON r.workspace_id = t.id AND r.account_id = a.id
      LEFT JOIN account_initial_workspaces w ON w.workspace_id = t.id
      WHERE ${scoped && !initialOnly ? "(w.account_id IS NULL OR w.account_id = a.id)" : "w.account_id = a.id"}`,
    bindings: actor.bindings,
  };
};

type WorkspaceRow = Omit<CreationWorkspace, "initial"> & {
  initial: number;
  owner: number;
  accessRevision: string;
};
const listWorkspaces = async (
  db: D1Database,
  principal: Principal,
  initialOnly = false,
) => {
  const { sql, bindings } = writableWorkspaces(principal, true, initialOnly);
  const { results } = await db
    .prepare(`${sql} ORDER BY t.name COLLATE NOCASE, t.id`)
    .bind(...bindings)
    .all<WorkspaceRow>();
  return results.map((row) => ({
    ...row,
    initial: Boolean(row.initial),
    owner: Boolean(row.owner),
  }));
};

const parentCheck = ({ kind }: CreationParent, workspace: string) => {
  const [table, id, condition] = {
    project: ["workspace_task_projects", "id", ""],
    task: ["workspace_tasks", "item_id", ""],
    document: ["workspace_files", "item_id", "AND p.document_key IS NOT NULL"],
  }[kind];
  return `EXISTS (SELECT 1 FROM ${table} p
    WHERE p.workspace_id = ${workspace} AND p.${id} = ? ${condition})`;
};

export const resolveCreation = async (
  db: D1Database,
  principal: Principal,
  {
    explicit,
    expectedAudience,
    parents = [],
    initialOnly = false,
  }: {
    explicit?: string | undefined;
    expectedAudience?: string | undefined;
    parents?: readonly CreationParent[];
    initialOnly?: boolean;
  } = {},
): Promise<CreationScope | { error: string }> => {
  const workspaces = await listWorkspaces(db, principal, initialOnly);
  const parentIds: string[] = [];
  for (const parent of parents) {
    const matches = await Promise.all(
      workspaces
        .filter(({ id }) =>
          parent.workspaceId ? id === parent.workspaceId : true,
        )
        .map(async ({ id }) =>
          (await db
            .prepare(`SELECT 1 WHERE ${parentCheck(parent, "?")}`)
            .bind(id, parent.id)
            .first())
            ? id
            : null,
        ),
    );
    const found = matches.filter((id) => id !== null);
    const workspaceId =
      explicit && found.includes(explicit)
        ? explicit
        : found.length === 1
          ? found[0]
          : undefined;
    if (!workspaceId) return { error: creationProblems.unavailable };
    parentIds.push(workspaceId);
  }
  const chosen = resolveDestination(workspaces, {
    explicit,
    parents: parentIds,
    global: true,
  });
  if ("error" in chosen) return chosen;
  if (
    expectedAudience === undefined
      ? chosen.audience !== privateAudience
      : expectedAudience !== chosen.audience
  )
    return {
      error:
        expectedAudience === undefined && !("sessionId" in principal)
          ? "This workspace has a shared audience. Choose and review a destination in Orumai."
          : creationProblems.changed,
    };
  const workspaceId = chosen.id;
  const accessRevision = workspaces.find(
    ({ id }) => id === workspaceId,
  )!.accessRevision;
  return {
    workspaceId,
    accountId: principal.accountId,
    initial: chosen.initial,
    owner: workspaces.find(({ id }) => id === workspaceId)!.owner,
    accessRevision,
    guard: () => {
      const current = writableWorkspaces(principal, true, initialOnly);
      return {
        sql: `EXISTS (SELECT 1 FROM (${current.sql})
          WHERE id = ? AND accessRevision = ? AND audience = ?)
          ${parents.map((parent) => `AND ${parentCheck(parent, "?")}`).join(" ")}`,
        bindings: [
          ...current.bindings,
          workspaceId,
          accessRevision,
          chosen.audience,
          ...parents.flatMap(({ id }) => [workspaceId, id]),
        ],
      };
    },
  };
};

export const requestCreation = (
  db: D1Database,
  {
    parents,
    explicit,
  }: {
    parents?: readonly CreationParent[];
    explicit?: string | undefined;
  } = {},
) =>
  Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const selected = explicit ?? request.headers[workspaceIdHeader];
    const project = request.headers[creationProjectHeader];
    if (project !== undefined && !Schema.is(ItemId)(project))
      return { error: creationProblems.unavailable };
    const required = project
      ? [...(parents ?? []), { kind: "project" as const, id: project }]
      : parents;
    const access = yield* requestedItemAccess;
    const result = yield* Effect.tryPromise(() =>
      resolveCreation(db, actor, {
        explicit: selected,
        initialOnly: selected === undefined,
        expectedAudience: request.headers[creationAudienceHeader],
        ...(required ? { parents: required } : {}),
      }),
    );
    if (
      !("error" in result) &&
      ((access !== undefined &&
        (access?.workspaceId !== result.workspaceId ||
          access.accessRevision !== result.accessRevision)) ||
        (request.headers[creationAccessHeader] !== undefined &&
          request.headers[creationAccessHeader] !== result.accessRevision))
    )
      return { error: creationProblems.changed };
    return result;
  });

export const creationRoutes = (db: D1Database) =>
  HttpRouter.add(
    "GET",
    creationDestinationsApi,
    Effect.gen(function* () {
      const actor = yield* requireWorkspaceActor;
      const rows = yield* Effect.tryPromise(async () => {
        const grant = writableWorkspaces(actor, false);
        const [workspaces, projects, tags] = await Promise.all([
          listWorkspaces(db, actor),
          db
            .prepare(
              `SELECT workspace_id AS workspaceId, id, name
          FROM workspace_task_projects WHERE workspace_id IN (SELECT id FROM (${grant.sql}))
          AND ${validItemId("id")} ORDER BY name COLLATE NOCASE, id`,
            )
            .bind(...grant.bindings)
            .all<{ workspaceId: string; id: string; name: string }>(),
          db
            .prepare(
              `SELECT workspace_id AS workspaceId, id, name
          FROM workspace_tags WHERE workspace_id IN (SELECT id FROM (${grant.sql}))
          AND ${validItemId("id")} ORDER BY name_key, id`,
            )
            .bind(...grant.bindings)
            .all<{ workspaceId: string; id: string; name: string }>(),
        ]);
        const byWorkspace = (entries: typeof projects.results) =>
          Map.groupBy(entries, ({ workspaceId }) => workspaceId);
        const projectIndex = byWorkspace(projects.results);
        const tagIndex = byWorkspace(tags.results);
        return workspaces.map((row) => ({
          ...row,
          projects: projectIndex.get(row.id) ?? [],
          tags: tagIndex.get(row.id) ?? [],
        }));
      });
      return yield* HttpServerResponse.json(rows, { headers: privateHeaders });
    }).pipe(
      Effect.catchTag("AuthenticationRequired", () =>
        jsonError(401, "Sign in required."),
      ),
      Effect.catch(() =>
        jsonError(503, "Could not load writable workspaces. Try again."),
      ),
    ),
  );

export const notifyCreation = async (
  db: D1Database,
  scope: CreationScope,
  notify: NotifyItemChange,
  change: ItemChange,
) => {
  if (scope.initial) notify(scope.accountId, change);
  else
    await notifyWorkspaceItems(db, scope.workspaceId, notify).catch(() =>
      console.warn("Could not notify workspace item readers"),
    );
};
