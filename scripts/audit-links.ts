import { Database } from "bun:sqlite";
import { linksCoverAccount } from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";

// Account totals only. Look in both directions so a missing item in one
// account and a duplicate in another cannot mask one another.
const audit = `WITH owners(account_id) AS (
  SELECT owner_id FROM links
  UNION SELECT account_id FROM items WHERE kind = 'link'
)
SELECT count(*) AS accounts,
  (SELECT count(*) FROM links) AS links,
  (SELECT count(*) FROM items WHERE kind = 'link') AS items,
  count(*) FILTER (WHERE NOT (${linksCoverAccount("owners.account_id")})) AS incompleteAccounts,
  (SELECT count(*) FROM links WHERE NOT ${validItemId("id")}) AS legacyIds,
  (SELECT count(*) FROM link_changes) AS pendingDeliveries
FROM owners;`;

type Report = {
  accounts: number;
  links: number;
  items: number;
  incompleteAccounts: number;
  legacyIds: number;
  pendingDeliveries: number;
};

export const auditLinks = (db: Database) => db.query<Report, []>(audit).get()!;

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length !== 1)
    throw new Error("Pass a migrated SQLite snapshot path or --sql.");
  const file = args[0]!;
  if (file === "--sql") console.log(audit);
  else {
    using db = new Database(file, { readonly: true });
    const report = auditLinks(db);
    console.log(JSON.stringify(report, null, 2));
    if (report.incompleteAccounts || report.pendingDeliveries)
      process.exitCode = 1;
  }
}
