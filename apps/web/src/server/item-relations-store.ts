import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { sameItemReference } from "../item-reference-contract.ts";
import { ItemRelationEndpoints } from "../item-relations-contract.ts";
import { catalogItemsFormat } from "../item-sync-contract.ts";
import type { ItemSummary } from "../items-contract.ts";
import type { Task } from "../tasks-contract.ts";
import { setPrivateMailRelation } from "./private-mail-relations.ts";
import {
  accountItemWorkspace,
  claimedIn,
  readableItemReference,
  validItemId,
  visibleItem,
  workspaceVisibleItem,
} from "./items-store.ts";
import {
  accountSoup,
  initialSoup,
  soupWriteScope,
  type SoupScope,
  type SoupTables,
} from "./soup-scope.ts";
import {
  workspaceItemSourceAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

const projection = (
  { prefix, column }: SoupTables,
  visible = column === "account_id" ? visibleItem() : workspaceVisibleItem,
) =>
  `SELECT i.id, i.kind, i.title FROM ${prefix}items i WHERE i.${column} = ?1
   AND ${visible}`;

const relationAccess = (
  collection: SoupScope,
  actor?: WorkspaceActor,
  revision?: string,
) => {
  if (typeof collection === "string" || !actor)
    return { sql: "1", bindings: [] };
  const access = workspaceItemSourceAccess(
    actor,
    collection.workspaceId,
    "write",
    revision,
  );
  let parameter = 3;
  const sql = access.sql.replace(/\?/gu, () => `?${++parameter}`);
  return {
    sql: `EXISTS (${sql})`,
    bindings: access.bindings,
  };
};

const mirroredEndpoint = (
  workspace: string,
) => `AND ${accountItemWorkspace} = ${workspace}
  AND EXISTS (
    SELECT 1 FROM workspace_items w WHERE w.workspace_id = ${workspace}
      AND w.id = i.id AND w.kind = i.kind AND w.revision = i.revision
  )`;

export const listItemRelations = async (
  db: D1Database,
  collection: SoupScope,
  id: string,
  format?: string | null,
) => {
  const scope = await soupWriteScope(db, collection);
  const { prefix, column } = scope;
  const withSoup =
    column === "account_id"
      ? `WITH ${initialSoup("items", "item_relations", "links")}`
      : "";
  const select = projection(
    scope,
    readableItemReference(format, column === "workspace_id"),
  );
  const [item, related] = await db.batch<ItemSummary>([
    db.prepare(`${withSoup} ${select} AND id = ?2`).bind(scope.id, id),
    db
      .prepare(
        `${withSoup} ${select} AND id IN (
          SELECT second_id FROM ${prefix}item_relations WHERE ${column} = ?1 AND first_id = ?2
          UNION ALL
          SELECT first_id FROM ${prefix}item_relations WHERE ${column} = ?1 AND second_id = ?2
        ) ORDER BY title COLLATE NOCASE, id`,
      )
      .bind(scope.id, id),
  ]);
  return item!.results.length ? related!.results : null;
};

export const setItemRelation = async (
  db: D1Database,
  collection: SoupScope,
  id: string,
  targetId: string,
  linked: boolean,
  actor?: WorkspaceActor,
  accessRevision?: string,
) => {
  if (id === targetId) return null;
  const scope = await soupWriteScope(db, collection);
  const { prefix, column } = scope;
  const access = relationAccess(collection, actor, accessRevision);
  const scoped = typeof collection !== "string" && actor && accessRevision;
  const mirror =
    scoped && column === "account_id"
      ? mirroredEndpoint(`?${3 + access.bindings.length}`)
      : "";
  const visible = readableItemReference(
    catalogItemsFormat,
    column === "workspace_id",
  );
  const select = projection(
    scope,
    `${visible} ${scoped ? mirror : "AND i.kind <> 'contact'"}`,
  );
  // IDs are distinct and unique within the scope. Project just these two
  // endpoints once per statement to keep visibility checks out of nested
  // predicates. Recheck in the batch to distinguish a retry from missing items.
  const endpoints = `WITH endpoints AS (${select} AND i.id IN (?2, ?3))`;
  const bothVisible = `${access.sql} AND (SELECT count(*) FROM endpoints) = 2`;
  const [first, second] = id < targetId ? [id, targetId] : [targetId, id];
  const sql = linked
    ? `INSERT INTO ${prefix}item_relations (${column}, first_id, second_id)
       SELECT ?1, ?2, ?3 WHERE ${bothVisible} ON CONFLICT DO NOTHING`
    : `DELETE FROM ${prefix}item_relations
       WHERE ${column} = ?1 AND first_id = ?2 AND second_id = ?3 AND ${bothVisible}`;
  const [write, check] = await db.batch([
    db
      .prepare(`${endpoints} ${sql}`)
      .bind(scope.id, first, second, ...access.bindings),
    db
      .prepare(`${endpoints} SELECT 1 WHERE ${bothVisible}`)
      .bind(scope.id, first, second, ...access.bindings),
  ]);
  return check!.results.length ? write!.meta.changes > 0 : null;
};

export const getTaskDependencies = async (
  db: D1Database,
  account: string,
  id: string,
) => {
  // Use each direction's edge index and read both lists in one transaction.
  const direct = (endpoint: "source_id" | "target_id") => {
    const other = endpoint === "source_id" ? "target_id" : "source_id";
    return db
      .prepare(
        `WITH ${initialSoup("items", "item_edges", "tasks")}
         SELECT i.id, i.title, t.status FROM item_edges e
         JOIN items i ON i.account_id = e.account_id AND i.id = e.${other} AND i.kind = 'task'
         JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
         WHERE e.account_id = ?1
           AND EXISTS (SELECT 1 FROM tasks source WHERE source.account_id = ?1 AND source.item_id = ?2)
           AND ${validItemId("i.id")}
           AND e.kind = 'dependency' AND e.${endpoint} = ?2
         ORDER BY i.title COLLATE NOCASE, i.id`,
      )
      .bind(account, id);
  };
  const [dependsOn, blocks] = await db.batch<
    Pick<Task, "id" | "title" | "status">
  >([direct("source_id"), direct("target_id")]);
  return { dependsOn: dependsOn!.results, blocks: blocks!.results };
};

export type DependencyEdit = {
  add: readonly string[];
  remove: readonly string[];
};
export type DependencyProblem = "missing" | "cycle";

// The insert trigger skips individual cycles. Guard the whole edit first so a
// bad target cannot leave other changes committed. Following incoming edges
// finds every task that already depends on this one, including indirectly.
// Editing this task's outgoing edges cannot change that set.
export const dependencyProblem = (
  patch: string,
  { prefix, column }: SoupTables = accountSoup,
) => `(CASE
  WHEN EXISTS (
    SELECT 1 FROM (
      SELECT value AS id FROM json_each(${patch}, '$.add')
      UNION ALL SELECT value FROM json_each(${patch}, '$.remove')
    ) requested WHERE NOT EXISTS (
      SELECT 1 FROM ${prefix}items i
      ${column === "account_id" ? "JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id" : ""}
      WHERE i.${column} = ?1 AND i.id = requested.id AND i.kind = 'task'
    )
  ) THEN 'missing'
  WHEN EXISTS (
    WITH RECURSIVE blocked(id) AS (
      SELECT ?2
      UNION
      SELECT e.source_id FROM blocked b JOIN ${prefix}item_edges e
        ON e.${column} = ?1 AND e.target_id = b.id AND e.kind = 'dependency'
    )
    SELECT 1 FROM json_each(${patch}, '$.add') WHERE value IN (SELECT id FROM blocked)
  ) THEN 'cycle'
END)`;

export const dependencyStatements = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
  patch: string,
  editingFields: boolean,
  tables: SoupTables = accountSoup,
) => {
  const { prefix, column } = tables;
  const claimed = claimedIn(tables);
  const sourceTask =
    column === "account_id"
      ? "SELECT 1 FROM tasks WHERE account_id = ?1 AND item_id = ?2"
      : "SELECT 1 FROM workspace_items WHERE workspace_id = ?1 AND id = ?2 AND kind = 'task'";
  // Field edits already checked all targets when claiming a fresh revision.
  const guard = editingFields
    ? claimed
    : `${claimed}
    AND EXISTS (${sourceTask})
    AND ${dependencyProblem("?4", tables)} IS NULL`;
  const check = editingFields
    ? db
        .prepare(
          `SELECT ${dependencyProblem("?4", tables)} AS problem WHERE NOT ${claimed}`,
        )
        .bind(account, id, revision, patch)
    : db
        .prepare(`SELECT ${dependencyProblem("?3", tables)} AS problem`)
        .bind(account, id, patch);
  return [
    check,
    db
      .prepare(
        `DELETE FROM ${prefix}item_edges
         WHERE ${column} = ?1 AND source_id = ?2 AND kind = 'dependency'
           AND target_id IN (SELECT value FROM json_each(?4, '$.remove')) AND ${guard}`,
      )
      .bind(account, id, revision, patch),
    db
      .prepare(
        `INSERT INTO ${prefix}item_edges (${column}, kind, source_id, target_id)
         SELECT ?1, 'dependency', ?2, value FROM json_each(?4, '$.add')
         WHERE ${guard} ON CONFLICT DO NOTHING`,
      )
      .bind(account, id, revision, patch),
  ];
};

export const setTaskDependency = async (
  db: D1Database,
  collection: SoupScope,
  sourceId: string,
  targetId: string,
  linked: boolean,
  actor?: WorkspaceActor,
  accessRevision?: string,
) => {
  const scope = await soupWriteScope(db, collection);
  const { prefix, column } = scope;
  const access = relationAccess(collection, actor, accessRevision);
  const mirror =
    typeof collection !== "string" && actor && column === "account_id"
      ? mirroredEndpoint(`?${3 + access.bindings.length}`)
      : "";
  const task = (id: "?2" | "?3") =>
    `EXISTS (SELECT 1 FROM ${prefix}items i WHERE i.${column} = ?1 AND i.id = ${id} AND i.kind = 'task' ${mirror})`;
  const bothTasks = `${access.sql} AND ${task("?2")} AND ${task("?3")}`;
  const dependency = `${column} = ?1 AND kind = 'dependency' AND source_id = ?2 AND target_id = ?3`;
  const sql = linked
    ? `INSERT INTO ${prefix}item_edges (${column}, kind, source_id, target_id)
       SELECT ?1, 'dependency', ?2, ?3 WHERE ${bothTasks}
         AND NOT EXISTS (SELECT 1 FROM ${prefix}item_edges WHERE ${dependency})`
    : `DELETE FROM ${prefix}item_edges WHERE ${dependency} AND ${bothTasks}`;
  // The insert trigger skips cycles. Read back in the same transaction to
  // distinguish a skipped insert from a safe retry or an unavailable task.
  const [write, read] = await db.batch<{ linked: number }>([
    db.prepare(sql).bind(scope.id, sourceId, targetId, ...access.bindings),
    db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM ${prefix}item_edges WHERE ${dependency}) AS linked
         WHERE ${bothTasks}`,
      )
      .bind(scope.id, sourceId, targetId, ...access.bindings),
  ]);
  const result = read!.results[0];
  if (!result) return null;
  if (linked && !result.linked) return "cycle" as const;
  return write!.meta.changes > 0;
};

// The legacy writers also serve trusted account callers. Reference callers
// must supply both endpoints and the revision of the current writable grant.
export const setItemReferenceRelation = async (
  db: D1Database,
  actor: WorkspaceActor,
  endpoints: unknown,
  kind: "related" | "dependency",
  linked: boolean,
  accessRevision: string,
) => {
  if (!Schema.is(ItemRelationEndpoints)(endpoints)) return null;
  const { source, target } = endpoints;
  if (
    source.source !== "workspace" ||
    target.source !== "workspace" ||
    source.workspaceId !== target.workspaceId ||
    sameItemReference(source, target)
  )
    return null;
  const write = kind === "related" ? setItemRelation : setTaskDependency;
  return write(db, source, source.id, target.id, linked, actor, accessRevision);
};

export const setScopedPrivateMailRelation = (
  db: D1Database,
  actor: WorkspaceActor,
  endpoints: ItemRelationEndpoints,
  linked: boolean,
  {
    workspaceId,
    accessRevision,
  }: { workspaceId: string; accessRevision: string },
) => {
  const item =
    endpoints.source.source === "workspace"
      ? endpoints.source
      : endpoints.target;
  return item.source === "workspace" && item.workspaceId === workspaceId
    ? setPrivateMailRelation(
        db,
        actor,
        endpoints,
        linked,
        accessRevision,
        workspaceId,
      )
    : null;
};
