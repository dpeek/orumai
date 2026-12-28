import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { auditFiles } from "./audit-files.ts";
import { retireDeliveryColumns } from "./fixtures/retire-delivery-columns.ts";

const migrate = async (db: Database) => {
  const root = new URL("../apps/web/drizzle/", import.meta.url).pathname;
  for (const file of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort())
    db.exec(await Bun.file(root + file).text());
  retireDeliveryColumns(db);
};

it("checks both sides per account and reports only totals on a read-only snapshot", async () => {
  using db = new Database(":memory:");
  await migrate(db);
  const id = crypto.randomUUID();
  db.exec(`
    INSERT INTO accounts (id, active, security_revision)
      VALUES ('owner',1,'1'),('reader',1,'1'),('other',1,'1');
    INSERT INTO items VALUES ('owner','${id}','file','Draft','${crypto.randomUUID()}',1,1);
    INSERT INTO files VALUES ('owner','${id}','text/markdown',7,NULL,'private-key');
  `);
  // Pre-counter files are valid at version zero.
  const initial = auditFiles(db);
  expect(initial).toEqual({
    accounts: 1,
    files: 1,
    items: 1,
    incompleteAccounts: 0,
    missingItems: 0,
    orphanItems: 0,
    missingItemKeys: 0,
    legacyIds: 0,
    invalidMetadata: 0,
    missingCounters: 1,
    invalidCounters: 0,
  });
  // The global counts match, but neither of these accounts has a usable file.
  db.exec(`
    INSERT INTO items VALUES
      ('reader','${id}','task','Private','${crypto.randomUUID()}',1,1),
      ('other','${id}','file','Extra','${crypto.randomUUID()}',1,1);
    INSERT INTO files VALUES ('reader','${id}','image/png',11,'image/png',NULL);
    INSERT INTO file_changes (account_id, version) VALUES ('owner',3),('reader',2),('other',0);
    PRAGMA query_only=ON;
  `);
  expect(auditFiles(db)).toEqual({
    ...initial,
    accounts: 3,
    files: 2,
    items: 2,
    incompleteAccounts: 2,
    missingItems: 1,
    orphanItems: 1,
    missingCounters: 0,
  });
});

it("flags invalid metadata, legacy IDs, unpublished keys and corrupt counters", async () => {
  using db = new Database(":memory:");
  await migrate(db);
  const revision = crypto.randomUUID();
  const unpublished = crypto.randomUUID();
  const unreachable = crypto.randomUUID();
  db.exec(`
    INSERT INTO accounts (id, active, security_revision)
      VALUES ('owner',1,'1'),('reader',1,'1'),('other',1,'1');
    INSERT INTO items VALUES
      ('owner','legacy','file','Old','${revision}',1,1),
      ('owner','${crypto.randomUUID()}','file','Revision','old',1,1),
      ('owner','${crypto.randomUUID()}','file','Preview','${revision}',1,1),
      ('owner','${crypto.randomUUID()}','file','Size','${revision}',1,1),
      ('owner','${unreachable}','file','Unreachable','${revision}',1,1),
      ('owner','${unpublished}','file','Unpublished','${revision}',1,1);
    INSERT INTO files SELECT account_id, id, 'image/png',
      CASE WHEN title = 'Size' THEN -1 ELSE 7 END,
      CASE WHEN title = 'Preview' THEN 'text/html' ELSE 'image/png' END, NULL
      FROM items WHERE kind = 'file';
    DELETE FROM item_changes WHERE id = '${unpublished}';
    UPDATE item_changes SET version = 0 WHERE id = '${unreachable}';
    INSERT INTO file_changes (account_id, version) VALUES ('owner',3),('reader',-1),('other',1.5);
    PRAGMA query_only=ON;
  `);
  expect(auditFiles(db)).toEqual({
    accounts: 3,
    files: 6,
    items: 6,
    incompleteAccounts: 1,
    missingItems: 0,
    orphanItems: 0,
    missingItemKeys: 2,
    legacyIds: 1,
    invalidMetadata: 3,
    missingCounters: 0,
    invalidCounters: 2,
  });
});
