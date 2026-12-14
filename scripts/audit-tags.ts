import { validItemId } from "../apps/web/src/server/items-store.ts";
import { countAudit } from "./audit-counts.ts";

// Check the same account and UUID boundaries as the single-tag-feed
// migration. Keep collisions separate from gaps the migration can repair.
const audit = `WITH projections AS (
  SELECT t.name, ${validItemId("t.id")} AS valid, i.kind, i.title, c.version
  FROM tags t
  LEFT JOIN items i ON i.account_id = t.account_id AND i.id = t.id
  LEFT JOIN item_changes c ON c.account_id = t.account_id AND c.resource = 'item'
    AND c.id = t.id AND c.second_id = ''
    AND typeof(c.version) = 'integer' AND c.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
)
SELECT count(*) AS tags,
  (SELECT count(*) FROM items WHERE kind = 'tag') AS items,
  count(*) FILTER (WHERE valid AND kind <> 'tag') AS collidingIds,
  (SELECT count(*) FROM items i WHERE i.kind = 'tag' AND ${validItemId("i.id")}
    AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.account_id = i.account_id AND t.id = i.id)
  ) AS orphanItems,
  count(*) FILTER (WHERE valid AND kind IS NULL) AS missingItems,
  count(*) FILTER (WHERE valid AND kind = 'tag' AND title IS NOT name) AS titleMismatches,
  count(*) FILTER (WHERE valid AND kind = 'tag' AND version IS NULL) AS missingItemKeys,
  count(*) FILTER (WHERE NOT valid) AS legacyIds,
  (SELECT count(*) FROM item_tags a WHERE ${validItemId("a.tag_id")} AND (
    NOT EXISTS (SELECT 1 FROM tags t WHERE t.account_id = a.account_id AND t.id = a.tag_id)
    OR NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = a.account_id AND i.id = a.item_id)
  )) AS danglingAssignments
FROM projections;`;

export const tagsAudit = countAudit(
  audit,
  ["tags", "items", "legacyIds"],
  [
    "collidingIds",
    "orphanItems",
    "missingItems",
    "titleMismatches",
    "missingItemKeys",
    "danglingAssignments",
  ],
);
export const auditTags = tagsAudit.read;

if (import.meta.main) tagsAudit.run();
