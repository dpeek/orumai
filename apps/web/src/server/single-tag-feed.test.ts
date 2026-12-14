import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { auditTags } from "../../../../scripts/audit-tags.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { createTag, removeTag, renameTag } from "./items-store.ts";

const prepareUpgrade = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const upgrade = migrations.find((file) =>
    file.includes("_single_tag_feed/"),
  )!;
  for (const file of migrations.filter((file) => file < upgrade))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'r'), ('other', 1, 'r');
  `);
  const sql = await Bun.file(root + upgrade).text();
  return sqlite.transaction(() => sqlite.exec(sql));
};

const legacyChanges = (sqlite: Database) =>
  sqlite
    .query(
      "SELECT * FROM item_changes WHERE resource = 'tag' ORDER BY account_id, version",
    )
    .all();

const cursor = (sqlite: Database) =>
  sqlite
    .query<{ version: number }, []>(
      "SELECT coalesce(max(version),0) AS version FROM item_changes WHERE account_id = 'owner'",
    )
    .get()!.version;

it("publishes exactly one item key for each new tag write and keeps task and file versions", async () => {
  using sqlite = new Database(":memory:");
  const upgrade = await prepareUpgrade(sqlite);
  upgrade();
  const db = testD1Database(sqlite);
  const { tag } = (await createTag(db, "owner", "Launch"))!;
  expect(cursor(sqlite)).toBe(1);
  expect((await createTag(db, "owner", "LAUNCH"))!.changed).toBe(false);
  expect(cursor(sqlite)).toBe(1);
  await renameTag(db, "owner", tag.id, "Ship");
  expect(cursor(sqlite)).toBe(2);
  expect(
    sqlite.query("SELECT kind,title FROM items WHERE id=?").get(tag.id),
  ).toEqual({ kind: "tag", title: "Ship" });
  await removeTag(db, "owner", tag.id);
  expect(
    sqlite.query("SELECT resource,id,version FROM item_changes").all(),
  ).toEqual([{ resource: "item", id: tag.id, version: 3 }]);
  expect(sqlite.query("SELECT * FROM items").all()).toEqual([]);
  for (const table of ["task_changes", "file_changes"])
    expect(
      sqlite
        .query(`SELECT version FROM ${table} WHERE account_id = 'owner'`)
        .get(),
    ).toEqual({ version: 3 });
});

it("repairs missing tag items and keys above the old cursor without changing good rows or legacy keys", async () => {
  using sqlite = new Database(":memory:");
  const upgrade = await prepareUpgrade(sqlite);
  const [kept, missing, stale, first, second, task] = Array.from(
    { length: 6 },
    () => crypto.randomUUID(),
  );
  const deletedBeforeProjection = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO tags VALUES ('owner','${kept}','Keep','keep'),('owner','${missing}','Missing','missing'),
      ('owner','${stale}','Name','name'),('owner','${first}','First','first'),('owner','${second}','Second','second'),
      ('owner','legacy','Legacy','legacy'),('other','${kept}','Other','other');
    INSERT INTO items VALUES ('owner','${task}','task','Member','r',1,1);
    INSERT INTO item_tags VALUES ('owner','${task}','${kept}'),('owner','${task}','${missing}'),('owner','${task}','legacy');
    DELETE FROM items WHERE id = '${missing}';
    UPDATE items SET title = 'Stale' WHERE id = '${stale}';
    DELETE FROM item_changes WHERE resource='item' AND id IN ('${first}','${second}');
    INSERT INTO item_changes (account_id,resource,id,version) VALUES
      ('owner','tag','legacy',99),('owner','tag','${deletedBeforeProjection}',100);
  `);
  const stable = () =>
    sqlite
      .query(
        `SELECT * FROM items WHERE id IN ('${kept}','${task}') ORDER BY account_id, id`,
      )
      .all();
  const members = () =>
    sqlite.query("SELECT * FROM item_tags ORDER BY tag_id").all();
  const before = stable();
  const memberships = members();
  const old = legacyChanges(sqlite);
  const version = cursor(sqlite);
  const report = auditTags(sqlite);
  expect(report).toEqual({
    tags: 7,
    items: 5,
    collidingIds: 0,
    orphanItems: 0,
    missingItems: 1,
    titleMismatches: 1,
    missingItemKeys: 2,
    legacyIds: 1,
    danglingAssignments: 0,
  });
  upgrade();
  expect(auditTags(sqlite)).toEqual({
    ...report,
    items: 6,
    missingItems: 0,
    titleMismatches: 0,
    missingItemKeys: 0,
  });
  expect(legacyChanges(sqlite)).toEqual(old);
  expect(stable()).toEqual(before);
  expect(members()).toEqual(memberships);
  expect(
    sqlite
      .query("SELECT title,created_at,updated_at FROM items WHERE id=?")
      .get(missing!),
  ).toEqual({ title: "Missing", created_at: 0, updated_at: 0 });
  expect(
    sqlite.query("SELECT title FROM items WHERE id=?").get(stale!),
  ).toEqual({ title: "Name" });
  expect(sqlite.query("SELECT * FROM items WHERE id='legacy'").all()).toEqual(
    [],
  );
  expect(
    sqlite
      .query(
        "SELECT id FROM item_changes WHERE account_id='owner' AND resource='item' AND version > ? ORDER BY id",
      )
      .all(version),
  ).toEqual([missing, stale, first, second].sort().map((id) => ({ id })));
  expect(cursor(sqlite)).toBe(version + 4);
  const db = testD1Database(sqlite);
  await renameTag(db, "owner", kept!, "Renamed");
  expect(cursor(sqlite)).toBe(version + 5);
  await removeTag(db, "owner", kept!);
  expect(cursor(sqlite)).toBe(version + 7);
  expect(
    sqlite
      .query(
        "SELECT id FROM item_changes WHERE account_id='owner' AND version > ? ORDER BY id",
      )
      .all(version + 5),
  ).toEqual([kept, task].sort().map((id) => ({ id })));
  expect(legacyChanges(sqlite)).toEqual(old);
  expect(members()).toHaveLength(2);
  expect(
    sqlite.query("SELECT title FROM items WHERE account_id='other'").all(),
  ).toEqual([{ title: "Other" }]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("aborts on conflicting kinds or orphaned valid tag items without overwriting data", async () => {
  using sqlite = new Database(":memory:");
  const upgrade = await prepareUpgrade(sqlite);
  const tag = crypto.randomUUID();
  const orphan = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO tags VALUES ('owner','${tag}','Keep','keep');
    DELETE FROM items WHERE id='${tag}';
    INSERT INTO items VALUES ('owner','${tag}','file','File','r',1,1);
  `);
  expect(auditTags(sqlite)).toMatchObject({
    collidingIds: 1,
    orphanItems: 0,
    missingItems: 0,
    titleMismatches: 0,
  });
  expect(upgrade).toThrow();
  expect(sqlite.query("SELECT title FROM items").all()).toEqual([
    { title: "File" },
  ]);
  sqlite.exec(`
    DELETE FROM items WHERE id='${tag}';
    INSERT INTO items VALUES ('owner','${orphan}','tag','Inspect','r',1,1);
  `);
  const version = cursor(sqlite);
  const report = auditTags(sqlite);
  expect(report).toMatchObject({
    collidingIds: 0,
    orphanItems: 1,
    missingItems: 1,
  });
  expect(upgrade).toThrow();
  expect(auditTags(sqlite)).toEqual(report);
  expect(cursor(sqlite)).toBe(version);
  expect(sqlite.query("SELECT title FROM items").all()).toEqual([
    { title: "Inspect" },
  ]);
  expect(sqlite.query("SELECT name FROM tags").all()).toEqual([
    { name: "Keep" },
  ]);
});

it("counts broken assignments within their account and ignores legacy tag IDs", async () => {
  using sqlite = new Database(":memory:");
  const upgrade = await prepareUpgrade(sqlite);
  upgrade();
  const task = crypto.randomUUID();
  const tag = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO items VALUES ('owner','${task}','task','Member','r',1,1);
    INSERT INTO tags VALUES ('other','${tag}','Private','private');
    PRAGMA foreign_keys = OFF;
    INSERT INTO item_tags VALUES ('owner','${task}','${tag}'),('other','${task}','${tag}'),('owner','${task}','legacy');
    PRAGMA foreign_keys = ON;
  `);
  expect(auditTags(sqlite).danglingAssignments).toBe(2);
});
