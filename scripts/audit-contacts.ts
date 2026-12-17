import type { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { Schema } from "effect";
import { ItemId } from "../apps/web/src/items-contract.ts";
import { PersonId } from "../apps/web/src/people-contract.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import type { Manifest } from "./backup/snapshot.ts";

const directory = `
  SELECT * FROM people WHERE directory_owner_id IS NOT NULL AND account_id IS NULL`;
const owners = `
  SELECT directory_owner_id AS account_id FROM directory
  UNION SELECT directory_owner_id FROM contact_deletions`;
const scope = `WITH directory AS (${directory}), owners AS (${owners})`;

const issuesSql = `${scope},
  mappings AS (
    SELECT m.* FROM account_initial_workspaces m JOIN owners o USING (account_id)
  ), candidates AS (
    SELECT id, directory_owner_id AS account_id FROM directory WHERE ${validItemId("id")}
    UNION SELECT id, directory_owner_id FROM contact_deletions WHERE ${validItemId("id")}
  )
SELECT
  (SELECT count(*) FROM owners o WHERE NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id=o.account_id
  )) AS missingDirectoryOwners,
  (SELECT count(*) FROM people WHERE (account_id IS NULL) = (directory_owner_id IS NULL)) AS ambiguousPeopleScopes,
  (SELECT count(*) FROM owners o WHERE NOT EXISTS (
    SELECT 1 FROM mappings m WHERE m.account_id=o.account_id
  )) AS missingMappings,
  (SELECT count(*) FROM owners o WHERE (
    SELECT count(*) FROM mappings m WHERE m.account_id=o.account_id
  ) > 1 OR EXISTS (
    SELECT 1 FROM mappings m WHERE m.account_id=o.account_id AND (
      SELECT count(*) FROM account_initial_workspaces other WHERE other.workspace_id=m.workspace_id
    ) > 1
  )) AS conflictingMappings,
  (SELECT count(*) FROM mappings m LEFT JOIN teams t ON t.id=m.workspace_id
    WHERE t.id IS NULL OR t.owner_id IS NOT m.account_id OR NOT coalesce(${validItemId("m.workspace_id")}, 0)
  ) AS invalidDestinations,
  (SELECT count(*) FROM mappings m WHERE EXISTS (
    SELECT 1 FROM team_memberships r WHERE r.team_id=m.workspace_id
  )) AS destinationsWithMemberships,
  (SELECT count(*) FROM mappings m WHERE EXISTS (
    SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id=m.workspace_id AND r.account_id IS NOT m.account_id
  )) AS destinationsWithOtherReaders,
  (SELECT count(*) FROM mappings m WHERE NOT EXISTS (
    SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id=m.workspace_id AND r.account_id=m.account_id
  )) AS destinationsWithoutOwnerGrant,
  (SELECT count(*) FROM candidates c WHERE EXISTS (
    SELECT 1 FROM items i WHERE i.account_id=c.account_id AND i.id=c.id
  ) OR EXISTS (
    SELECT 1 FROM item_changes i WHERE i.account_id=c.account_id AND i.id=c.id AND i.resource='item' AND i.second_id=''
  )) AS accountItemCollisions,
  (SELECT count(*) FROM candidates c JOIN mappings m USING (account_id) WHERE EXISTS (
    SELECT 1 FROM workspace_items i WHERE i.workspace_id=m.workspace_id AND i.id=c.id
  ) OR EXISTS (
    SELECT 1 FROM workspace_item_changes i WHERE i.workspace_id=m.workspace_id AND i.id=c.id AND i.resource='item' AND i.second_id=''
  )) AS workspaceItemCollisions,
  (SELECT count(*) FROM contact_deletions d JOIN people p USING (id)) AS undoIdCollisions,
  (SELECT count(*) FROM person_addresses a LEFT JOIN people p ON p.id=a.person_id
    WHERE p.id IS NULL) AS orphanedAddresses,
  (SELECT count(*) FROM person_addresses a JOIN people p ON p.id=a.person_id
    WHERE p.kind IS NOT 'person' OR a.owner_account_id IS NOT coalesce(p.directory_owner_id, p.account_id)
      OR NOT EXISTS (SELECT 1 FROM accounts o WHERE o.id=a.owner_account_id)
  ) AS invalidAddressParents,
  (SELECT count(*) FROM company_domains d LEFT JOIN people p ON p.id=d.company_id
    WHERE p.id IS NULL) AS orphanedDomains,
  (SELECT count(*) FROM company_domains d JOIN people p ON p.id=d.company_id
    WHERE p.kind IS NOT 'company' OR p.account_id IS NOT NULL OR p.directory_owner_id IS NULL
  ) AS invalidDomainParents,
  (SELECT count(*) FROM company_domains d WHERE typeof(d.position) <> 'integer' OR d.position < 0 OR EXISTS (
    SELECT 1 FROM company_domains other WHERE other.company_id=d.company_id AND other.position=d.position AND other.domain<>d.domain
  )) AS invalidDomainPositions;`;

const isItemId = Schema.is(ItemId);
const isPersonId = Schema.is(PersonId);
const mac = (key: Uint8Array, domain: string) =>
  createHmac("sha256", key).update(`contacts-v1/${domain}\n`);

const fingerprint = (db: Database, key: Uint8Array, table: string) => {
  const columns = db.query(`SELECT * FROM ${table} LIMIT 0`).columnNames;
  const order = columns.map(
    (column) => `"${column.replaceAll('"', '""')}" COLLATE BINARY`,
  );
  const rows = db.query(`SELECT * FROM ${table} ORDER BY ${order.join(", ")}`);
  rows.safeIntegers(true);
  const digest = mac(key, table);
  let count = 0;
  for (const row of rows.iterate()) {
    digest.update(
      JSON.stringify(row, (_name, cell: unknown) =>
        typeof cell === "bigint"
          ? { integer: String(cell) }
          : cell instanceof Uint8Array
            ? { blob: Buffer.from(cell).toString("hex") }
            : cell,
      ) + "\n",
    );
    count++;
  }
  return { count, digest: digest.digest("hex") };
};

const emptyKind = () => ({
  records: 0,
  legacyIds: 0,
  outsidePersonId: 0,
  missingNames: 0,
  missingHistoricalTimestamps: 0,
  photoReferences: 0,
  undoReceipts: 0,
  legacyUndoIds: 0,
  undoPhotoReferences: 0,
});

const stringArray = (json: string): string[] | null => {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) &&
      value.every((entry) => typeof entry === "string")
      ? value
      : null;
  } catch {
    return null;
  }
};

type DirectoryRow = {
  account: string;
  id: string;
  kind: string;
  name: string;
  photo: string | null;
  receipt: string | null;
  addresses: string | null;
  domains: string | null;
  expires: number | null;
  undo: 0 | 1;
};

export const auditContacts = (
  db: Database,
  key: Uint8Array,
  manifest?: Manifest,
) =>
  db.transaction(() => {
    if (key.length !== 32) throw new Error("Expected a 32-byte audit key.");
    const issues = db.query<Record<string, number>, []>(issuesSql).get()!;
    const issuesWithInventory = {
      ...issues,
      invalidKinds: 0,
      invalidUndoReceipts: 0,
      invalidPhotoKeys: 0,
      sharedPhotoKeys: 0,
    };
    const destinationIds = db
      .query<{ account: string; workspace: string | null }, []>(
        `${scope}
    SELECT o.account_id AS account, m.workspace_id AS workspace FROM owners o
    LEFT JOIN account_initial_workspaces m USING (account_id)
    ORDER BY m.workspace_id COLLATE BINARY`,
      )
      .all();
    const directories = new Map<
      string,
      {
        owner: string;
        destinations: string[];
        person: ReturnType<typeof emptyKind>;
        company: ReturnType<typeof emptyKind>;
      }
    >();
    for (const { account, workspace } of destinationIds) {
      const entry = directories.get(account) ?? {
        owner: mac(key, "account").update(account).digest("hex"),
        destinations: [],
        person: emptyKind(),
        company: emptyKind(),
      };
      if (workspace !== null)
        entry.destinations.push(
          mac(key, "workspace").update(workspace).digest("hex"),
        );
      directories.set(account, entry);
    }
    for (const row of db
      .query<DirectoryRow, []>(
        `${scope}
    SELECT directory_owner_id AS account, id, kind, name, photo,
      NULL AS receipt, NULL AS addresses, NULL AS domains, NULL AS expires, 0 AS undo FROM directory
    UNION ALL SELECT directory_owner_id, id, kind, name, photo,
      receipt, addresses, domains, expires_at, 1 FROM contact_deletions`,
      )
      .iterate()) {
      if (row.kind !== "person" && row.kind !== "company") {
        issuesWithInventory.invalidKinds++;
        continue;
      }
      const counts = directories.get(row.account)![row.kind];
      if (row.undo) {
        counts.undoReceipts++;
        if (!isItemId(row.id)) counts.legacyUndoIds++;
        if (row.photo !== null) counts.undoPhotoReferences++;
        const addresses = stringArray(row.addresses ?? "");
        const domains = stringArray(row.domains ?? "");
        if (
          !isPersonId(row.receipt) ||
          !Number.isSafeInteger(row.expires) ||
          !addresses ||
          !domains ||
          (row.kind === "person" ? domains.length : addresses.length)
        )
          issuesWithInventory.invalidUndoReceipts++;
        continue;
      }
      counts.records++;
      // The directory does not store created_at or updated_at. A revision is opaque.
      counts.missingHistoricalTimestamps++;
      if (!isItemId(row.id)) counts.legacyIds++;
      if (!isPersonId(row.id)) counts.outsidePersonId++;
      if (!row.name.trim()) counts.missingNames++;
      if (row.photo !== null) counts.photoReferences++;
    }

    const at = manifest ? Date.parse(manifest.createdAt) : 0;
    if (!Number.isFinite(at))
      throw new Error("Invalid photo manifest capture time.");
    const photos = db
      .query<{ key: string; refs: number; required: number }, [number]>(
        `
    SELECT photo AS key, count(*) AS refs, max(required) AS required FROM (
      SELECT photo, 1 AS required FROM people WHERE photo IS NOT NULL
      UNION ALL SELECT photo, expires_at > ?1 FROM contact_deletions WHERE photo IS NOT NULL
    ) GROUP BY photo ORDER BY photo COLLATE BINARY`,
      )
      .all(at);
    for (const { key: photo, refs } of photos) {
      if (!isPersonId(photo)) issuesWithInventory.invalidPhotoKeys++;
      if (refs > 1) issuesWithInventory.sharedPhotoKeys++;
    }
    const objects = manifest?.objects.PROFILE_PHOTOS;
    const photoInventory = objects
      ? (() => {
          const indexed = new Map(
            objects.map((object) => [object.key, object]),
          );
          const digest = mac(key, "photo-objects");
          let missing = 0;
          let required = 0;
          for (const photo of photos) {
            if (!photo.required) continue;
            required++;
            const object = indexed.get(photo.key);
            if (!object) missing++;
            else
              digest.update(
                JSON.stringify([object.key, object.size, object.sha256]) + "\n",
              );
          }
          return {
            required,
            missing,
            duplicateKeys: objects.length - indexed.size,
            digest: digest.digest("hex"),
          };
        })()
      : null;

    return {
      version: 1,
      keyId: mac(key, "key").digest("hex"),
      owners: [...directories.values()]
        .map((entry) => ({ ...entry, destinations: entry.destinations.sort() }))
        .sort((a, b) => a.owner.localeCompare(b.owner)),
      source: {
        people: fingerprint(db, key, "people"),
        addresses: fingerprint(db, key, "person_addresses"),
        domains: fingerprint(db, key, "company_domains"),
        undo: fingerprint(db, key, "contact_deletions"),
      },
      photoInventory,
      issues: issuesWithInventory,
    };
  })();

export const contactsAuditHasGaps = (
  report: ReturnType<typeof auditContacts>,
) =>
  Object.values(report.issues).some(Boolean) ||
  Boolean(
    report.photoInventory?.missing || report.photoInventory?.duplicateKeys,
  );
