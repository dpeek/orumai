import { Database } from "bun:sqlite";
import {
  fileProjectionSource,
  filesCoverAccount,
  validFile,
} from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";

// Include accounts that only have a Files counter. A deleted last file can
// still require delivery to the legacy replica. No counter means version 0.
const audit = `WITH owners(account_id) AS (
  SELECT account_id FROM files
  UNION SELECT account_id FROM items WHERE kind = 'file'
  UNION SELECT account_id FROM file_changes
), projections AS (
  SELECT i.id IS NULL AS missingItem, c.id IS NULL AS missingKey,
    ${validItemId("f.item_id")} AS validId, ${validFile} AS validMetadata
  ${fileProjectionSource}
)
SELECT count(*) AS accounts,
  (SELECT count(*) FROM files) AS files,
  (SELECT count(*) FROM items WHERE kind = 'file') AS items,
  count(*) FILTER (WHERE NOT (${filesCoverAccount("owners.account_id")})) AS incompleteAccounts,
  (SELECT count(*) FROM projections WHERE missingItem) AS missingItems,
  (SELECT count(*) FROM items i WHERE i.kind = 'file' AND NOT EXISTS (
    SELECT 1 FROM files f WHERE f.account_id = i.account_id AND f.item_id = i.id
  )) AS orphanItems,
  (SELECT count(*) FROM projections WHERE NOT missingItem AND missingKey) AS missingItemKeys,
  (SELECT count(*) FROM projections WHERE NOT validId) AS legacyIds,
  (SELECT count(*) FROM projections WHERE NOT missingItem AND NOT validMetadata) AS invalidMetadata,
  count(*) FILTER (WHERE fc.account_id IS NULL) AS missingCounters,
  count(*) FILTER (WHERE fc.account_id IS NOT NULL AND (
    typeof(fc.version) <> 'integer' OR fc.version NOT BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
    OR typeof(fc.projected_version) <> 'integer' OR fc.projected_version NOT BETWEEN 0 AND fc.version
  )) AS invalidCounters,
  count(*) FILTER (WHERE fc.projected_version < fc.version) AS pendingProjections
FROM owners LEFT JOIN file_changes fc ON fc.account_id = owners.account_id;`;

type Report = {
  accounts: number;
  files: number;
  items: number;
  incompleteAccounts: number;
  missingItems: number;
  orphanItems: number;
  missingItemKeys: number;
  legacyIds: number;
  invalidMetadata: number;
  missingCounters: number;
  invalidCounters: number;
  pendingProjections: number;
};

export const auditFiles = (db: Database) => db.query<Report, []>(audit).get()!;

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length !== 1)
    throw new Error("Pass a migrated SQLite snapshot path or --sql.");
  const file = args[0]!;
  if (file === "--sql") console.log(audit);
  else {
    using db = new Database(file, { readonly: true });
    const report = auditFiles(db);
    console.log(JSON.stringify(report, null, 2));
    if (
      report.incompleteAccounts ||
      report.invalidCounters ||
      report.pendingProjections
    )
      process.exitCode = 1;
  }
}
