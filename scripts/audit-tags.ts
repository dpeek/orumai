import { Database } from "bun:sqlite";
import { validItemId } from "../apps/web/src/server/items-store.ts";

// Check the same account and UUID boundaries as the single-tag-feed
// migration. Keep collisions separate from gaps the migration can repair.
const audit = `WITH projections AS (
  SELECT t.name, ${validItemId("t.id")} AS valid, i.kind, i.title, c.version
  FROM tags t
  LEFT JOIN items i ON i.account_id = t.account_id AND i.id = t.id
  LEFT JOIN item_changes c ON c.account_id = t.account_id AND c.resource = 'item'
    AND c.id = t.id AND c.second_id = ''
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

type Report = {
  tags: number;
  items: number;
  collidingIds: number;
  orphanItems: number;
  missingItems: number;
  titleMismatches: number;
  missingItemKeys: number;
  legacyIds: number;
  danglingAssignments: number;
};

export const auditTags = (db: Database) => db.query<Report, []>(audit).get()!;

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length !== 1)
    throw new Error("Pass a SQLite snapshot path or --sql.");
  const file = args[0]!;
  if (file === "--sql") console.log(audit);
  else {
    using db = new Database(file, { readonly: true });
    const report = auditTags(db);
    console.log(JSON.stringify(report, null, 2));
    if (
      report.collidingIds ||
      report.orphanItems ||
      report.missingItems ||
      report.titleMismatches ||
      report.missingItemKeys ||
      report.danglingAssignments
    )
      process.exitCode = 1;
  }
}
