import { linksCoverAccount } from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import { countAudit } from "./audit-counts.ts";

// Account totals only. Look in both directions so a missing item in one
// account and a duplicate in another cannot mask one another.
const audit = `WITH owners(account_id) AS (
  SELECT owner_id FROM links
  UNION SELECT account_id FROM items WHERE kind = 'link'
)
SELECT count(*) AS accounts,
  (SELECT count(*) FROM links) AS links,
  (SELECT count(*) FROM items WHERE kind = 'link') AS items,
  count(*) FILTER (WHERE NOT (${linksCoverAccount("owners.account_id")}) OR EXISTS (
    SELECT 1 FROM links l JOIN item_changes c ON c.account_id = l.owner_id
      AND c.resource = 'item' AND c.id = l.id AND c.second_id = ''
    WHERE l.owner_id = owners.account_id AND
      (typeof(c.version) <> 'integer' OR c.version NOT BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})
  )) AS incompleteAccounts,
  (SELECT count(*) FROM links WHERE NOT ${validItemId("id")}) AS legacyIds,
  (SELECT count(*) FROM link_changes) AS pendingDeliveries
FROM owners;`;

export const linksAudit = countAudit(
  audit,
  ["accounts", "links", "items"],
  ["incompleteAccounts", "legacyIds", "pendingDeliveries"],
);
export const auditLinks = linksAudit.read;

if (import.meta.main) linksAudit.run();
