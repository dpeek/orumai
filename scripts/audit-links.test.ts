import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { auditLinks } from "./audit-links.ts";

it("checks every account against its own source records without changing them or printing their details", async () => {
  using db = new Database(":memory:");
  const migrations = new URL("../apps/web/drizzle/", import.meta.url).pathname;
  for (const file of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(migrations),
  ).sort())
    db.exec(await Bun.file(migrations + file).text());
  db.exec(`
    INSERT INTO accounts (id, active, security_revision)
      VALUES ('owner',1,'1'),('reader',1,'1'),('other',1,'1');
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','https://example.org/',12);
  `);
  expect(auditLinks(db)).toEqual({
    accounts: 1,
    links: 1,
    items: 1,
    incompleteAccounts: 0,
    legacyIds: 0,
    pendingDeliveries: 0,
  });
  // One missing link and one unrelated extra item cancel out in a count-only check.
  db.exec(`
    INSERT INTO links VALUES ('legacy','reader','https://example.org/private',20);
    INSERT INTO items VALUES ('other','${crypto.randomUUID()}','link','Extra','r',1,1);
    INSERT INTO link_changes (owner_id,link_id) VALUES ('reader','legacy');
    PRAGMA query_only=ON;
  `);
  expect(auditLinks(db)).toEqual({
    accounts: 3,
    links: 2,
    items: 2,
    incompleteAccounts: 2,
    legacyIds: 1,
    pendingDeliveries: 1,
  });
});
