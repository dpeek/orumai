import type { D1Database } from "@cloudflare/workers-types";
import type { ItemSummary } from "../items-contract.ts";

import { visibleItem } from "./items-store.ts";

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
