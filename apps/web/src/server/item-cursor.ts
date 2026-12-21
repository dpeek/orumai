import type { D1Database } from "@cloudflare/workers-types";
import { itemsFormat, workspaceItemsFormat } from "../item-sync-contract.ts";
import {
  privateContactWorkspace,
  readableKindsSql,
  validItemId,
  visibleItem,
} from "./items-store.ts";
import { initialSoup, initialWorkspace, scopedSoup } from "./soup-scope.ts";

// Deleted items and hidden views still need tombstones. Other non-visible
// items (including orphaned links and mail) must not disclose even an ID.
// Kind markers apply after the live row is gone, including to pair tombstones.
const visibleEndpoint = (
  column: "id" | "second_id",
  format: string | undefined,
  workspace: string,
) => `NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = item_changes.account_id
    AND i.id = item_changes.${column}
    AND (i.kind NOT IN (${readableKindsSql(format)}) OR (i.kind <> 'view' AND NOT ${visibleItem(workspace)}))
) AND NOT EXISTS (
  SELECT 1 FROM item_changes endpoint WHERE endpoint.account_id = item_changes.account_id
    AND endpoint.resource = 'kind' AND endpoint.id = item_changes.${column}
    AND (endpoint.second_id NOT IN (${readableKindsSql(format)})
      OR (endpoint.second_id = 'contact' AND NOT ${privateContactWorkspace(workspace)}))
)`;

const visibleKey = (
  format: string | undefined,
  workspace: string,
) => `(${validItemId("id")} AND ${visibleEndpoint("id", format, workspace)}
  AND (second_id = '' OR (${validItemId("second_id")} AND ${visibleEndpoint("second_id", format, workspace)}))
  AND (resource NOT IN ('related', 'dependency') OR (
    ${publishedEndpoint("id")} AND ${publishedEndpoint("second_id")}
  )))`;

// A deleted public endpoint keeps its item key. Still-live endpoints can
// include legacy hidden views that never acquired an item key.
const publishedEndpoint = (column: "id" | "second_id") => `(EXISTS (
  SELECT 1 FROM item_changes endpoint WHERE endpoint.account_id = item_changes.account_id
    AND endpoint.resource = 'item' AND endpoint.id = item_changes.${column} AND endpoint.second_id = ''
) OR EXISTS (
  SELECT 1 FROM items endpoint WHERE endpoint.account_id = item_changes.account_id
    AND endpoint.id = item_changes.${column} AND endpoint.kind = 'view'
))`;

// Filter before LIMIT. Write receipts use the same reachable cursor.
export const itemCursorCondition = (
  format: string,
  workspace = `(${initialWorkspace})`,
) =>
  `(resource IN ('item', 'related', 'dependency') AND ${visibleKey(format, workspace)})`;

// Batch this statement with account reads and writes so a concurrent edit
// cannot make an older response appear newer than its contents.
// MAX can seek the version index directly, without nesting the visibility
// and access checks inside another scalar subquery.
const cursor = (
  format: string,
  workspace?: string,
) => `SELECT coalesce(max(version), 0) AS itemVersion
  FROM item_changes WHERE account_id = ?1 AND ${itemCursorCondition(format, workspace)}`;

export const itemCursorStatement = (db: D1Database, account: string) =>
  db
    .prepare(
      `WITH ${initialSoup("items", "links", "item_changes")}
      ${cursor(itemsFormat)}`,
    )
    .bind(account);

// Receipts are used by old tabs too. Measure only their reachable keys.
export const workspaceItemCursorStatement = (
  db: D1Database,
  workspaceId: string,
  access: { sql: string; bindings: readonly unknown[] },
) =>
  db
    .prepare(
      `WITH granted AS (SELECT ?1 AS workspaceId, NULL AS initialAccount WHERE ${access.sql}),
      ${scopedSoup("items", "links", "item_changes")} ${cursor(workspaceItemsFormat, "?1")}`,
    )
    .bind(workspaceId, ...access.bindings);

// Tags deleted before the item backfill can have only a catalog tombstone.
// The legacy response synthesizes all other catalog events from item rows.
export const legacyCursorCondition = (
  format: string,
  workspace = `(${initialWorkspace})`,
) => `((resource IN ('item', 'related', 'dependency') OR (resource = 'tag' AND NOT EXISTS (
  SELECT 1 FROM item_changes c WHERE c.account_id = item_changes.account_id
    AND c.resource = 'item' AND c.id = item_changes.id AND c.second_id = ''
))) AND ${visibleKey(format, workspace)})`;
