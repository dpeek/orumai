import type { D1Database } from "@cloudflare/workers-types";
import type { ItemSummary } from "../items-contract.ts";
import type { Task } from "../tasks-contract.ts";
import { claimed, visibleItem } from "./items-store.ts";

const projection = `SELECT i.id, i.kind, i.title FROM items i WHERE i.account_id = ?1 AND ${visibleItem}`;

export const listItemRelations = async (
  db: D1Database,
  account: string,
  id: string,
) => {
  const [item, related] = await db.batch<ItemSummary>([
    db.prepare(`${projection} AND id = ?2`).bind(account, id),
    db
      .prepare(
        `${projection} AND id IN (
          SELECT second_id FROM item_relations WHERE account_id = ?1 AND first_id = ?2
          UNION ALL
          SELECT first_id FROM item_relations WHERE account_id = ?1 AND second_id = ?2
        ) ORDER BY title COLLATE NOCASE, id`,
      )
      .bind(account, id),
  ]);
  return item!.results.length ? related!.results : null;
};

const bothVisible = `EXISTS (${projection} AND id = ?2)
  AND EXISTS (${projection} AND id = ?3)`;

export const setItemRelation = async (
  db: D1Database,
  account: string,
  id: string,
  targetId: string,
  linked: boolean,
) => {
  // Store an unordered pair once. Check both endpoints in the write itself,
  // and distinguish missing items from an idempotent retry in the same batch.
  const [first, second] = id < targetId ? [id, targetId] : [targetId, id];
  const sql = linked
    ? `INSERT INTO item_relations (account_id, first_id, second_id)
       SELECT ?1, ?2, ?3 WHERE ${bothVisible} ON CONFLICT DO NOTHING`
    : `DELETE FROM item_relations
       WHERE account_id = ?1 AND first_id = ?2 AND second_id = ?3 AND ${bothVisible}`;
  const [write, endpoints] = await db.batch([
    db.prepare(sql).bind(account, first, second),
    db.prepare(`SELECT 1 WHERE ${bothVisible}`).bind(account, first, second),
  ]);
  return endpoints!.results.length ? write!.meta.changes > 0 : null;
};

const bothTasks = `EXISTS (SELECT 1 FROM items WHERE account_id = ?1 AND id = ?2 AND kind = 'task')
  AND EXISTS (SELECT 1 FROM items WHERE account_id = ?1 AND id = ?3 AND kind = 'task')`;
const dependency = `account_id = ?1 AND kind = 'dependency' AND source_id = ?2 AND target_id = ?3`;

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
        `SELECT i.id, i.title, t.status FROM item_edges e
         JOIN items i ON i.account_id = e.account_id AND i.id = e.${other} AND i.kind = 'task'
         JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
         WHERE e.account_id = ?1 AND e.kind = 'dependency' AND e.${endpoint} = ?2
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
export const dependencyProblem = (patch: string) => `(CASE
  WHEN EXISTS (
    SELECT 1 FROM (
      SELECT value AS id FROM json_each(${patch}, '$.add')
      UNION ALL SELECT value FROM json_each(${patch}, '$.remove')
    ) requested WHERE NOT EXISTS (
      SELECT 1 FROM items i JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
      WHERE i.account_id = ?1 AND i.id = requested.id AND i.kind = 'task'
    )
  ) THEN 'missing'
  WHEN EXISTS (
    WITH RECURSIVE blocked(id) AS (
      SELECT ?2
      UNION
      SELECT e.source_id FROM blocked b JOIN item_edges e
        ON e.account_id = ?1 AND e.target_id = b.id AND e.kind = 'dependency'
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
) => {
  // Field edits already checked all targets when claiming a fresh revision.
  const guard = editingFields
    ? claimed
    : `${claimed}
    AND EXISTS (SELECT 1 FROM tasks WHERE account_id = ?1 AND item_id = ?2)
    AND ${dependencyProblem("?4")} IS NULL`;
  const check = editingFields
    ? db
        .prepare(
          `SELECT ${dependencyProblem("?4")} AS problem WHERE NOT ${claimed}`,
        )
        .bind(account, id, revision, patch)
    : db
        .prepare(`SELECT ${dependencyProblem("?3")} AS problem`)
        .bind(account, id, patch);
  return [
    check,
    db
      .prepare(
        `DELETE FROM item_edges
         WHERE account_id = ?1 AND source_id = ?2 AND kind = 'dependency'
           AND target_id IN (SELECT value FROM json_each(?4, '$.remove')) AND ${guard}`,
      )
      .bind(account, id, revision, patch),
    db
      .prepare(
        `INSERT INTO item_edges (account_id, kind, source_id, target_id)
         SELECT ?1, 'dependency', ?2, value FROM json_each(?4, '$.add')
         WHERE ${guard} ON CONFLICT DO NOTHING`,
      )
      .bind(account, id, revision, patch),
  ];
};

export const setTaskDependency = async (
  db: D1Database,
  account: string,
  sourceId: string,
  targetId: string,
  linked: boolean,
) => {
  const sql = linked
    ? `INSERT INTO item_edges (account_id, kind, source_id, target_id)
       SELECT ?1, 'dependency', ?2, ?3 WHERE ${bothTasks}
         AND NOT EXISTS (SELECT 1 FROM item_edges WHERE ${dependency})`
    : `DELETE FROM item_edges WHERE ${dependency} AND ${bothTasks}`;
  // The insert trigger skips cycles. Read back in the same transaction to
  // distinguish a skipped insert from a safe retry or an unavailable task.
  const [write, read] = await db.batch<{ linked: number }>([
    db.prepare(sql).bind(account, sourceId, targetId),
    db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM item_edges WHERE ${dependency}) AS linked WHERE ${bothTasks}`,
      )
      .bind(account, sourceId, targetId),
  ]);
  const result = read!.results[0];
  if (!result) return null;
  if (linked && !result.linked) return "cycle" as const;
  return write!.meta.changes > 0;
};
