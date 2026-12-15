import type { D1Database } from "@cloudflare/workers-types";
import { validItemId, visibleItem } from "./items-store.ts";
import { initialSoup } from "./soup-scope.ts";

// Deleted items and hidden views still need tombstones. Other non-visible
// items (including orphaned links and mail) must not disclose even an ID.
const visibleEndpoint = (column: "id" | "second_id") => `NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = item_changes.account_id
    AND i.id = item_changes.${column} AND i.kind <> 'view' AND NOT ${visibleItem}
)`;

const visibleKey = `(${validItemId("id")} AND ${visibleEndpoint("id")}
  AND (second_id = '' OR (${validItemId("second_id")} AND ${visibleEndpoint("second_id")})))`;

// Filter before LIMIT. Write receipts use the same reachable cursor.
export const itemCursorCondition = `(resource <> 'tag' AND ${visibleKey})`;

// Batch this statement with account reads and writes so a concurrent edit
// cannot make an older response appear newer than its contents.
export const itemCursorStatement = (db: D1Database, account: string) =>
  db
    .prepare(
      `WITH ${initialSoup("items", "links", "item_changes")}
      SELECT coalesce((
      SELECT version FROM item_changes WHERE account_id = ?1 AND ${itemCursorCondition}
      ORDER BY version DESC LIMIT 1
    ), 0) AS itemVersion`,
    )
    .bind(account);

// Tags deleted before the item backfill can have only a catalog tombstone.
// The legacy response synthesizes all other catalog events from item rows.
export const legacyCursorCondition = `((resource <> 'tag' OR NOT EXISTS (
  SELECT 1 FROM item_changes c WHERE c.account_id = item_changes.account_id
    AND c.resource = 'item' AND c.id = item_changes.id AND c.second_id = ''
)) AND ${visibleKey})`;
