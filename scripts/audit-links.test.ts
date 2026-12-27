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
  const link = crypto.randomUUID();
  db.exec(`
    INSERT INTO accounts (id, active, security_revision)
      VALUES ('owner',1,'1'),('reader',1,'1'),('other',1,'1');
    INSERT INTO links VALUES ('${link}','owner','https://example.org/',12);
  `);
  expect(auditLinks(db)).toEqual({
    accounts: 1,
    links: 1,
    items: 1,
    incompleteAccounts: 0,
    legacyIds: 0,
  });
  for (const change of [
    "DELETE FROM items WHERE kind='link'",
    "DELETE FROM item_changes",
    "UPDATE item_changes SET version=0",
  ]) {
    db.exec("SAVEPOINT drift");
    db.exec(change);
    expect(auditLinks(db).incompleteAccounts).toBe(1);
    db.exec("ROLLBACK TO drift; RELEASE drift");
  }
  // One missing link and one unrelated extra item cancel out in a count-only check.
  db.exec(`
    INSERT INTO links VALUES ('legacy','reader','https://example.org/private',20);
    INSERT INTO items VALUES ('other','${crypto.randomUUID()}','link','Extra','r',1,1);
    PRAGMA query_only=ON;
  `);
  expect(auditLinks(db)).toEqual({
    accounts: 3,
    links: 2,
    items: 2,
    incompleteAccounts: 2,
    legacyIds: 1,
  });
});
