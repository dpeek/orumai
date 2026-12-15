import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { testD1Database } from "./d1-test-adapter.ts";
import {
  createDocument,
  fileIndex,
  updateDocument,
  updateFileTags,
} from "./files-store.ts";

const prepareUpgrade = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const upgrade = migrations.find((file) =>
    file.includes("_file_item_revisions/"),
  )!;
  for (const file of migrations.filter((file) => file < upgrade))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'r'), ('other', 1, 'r');
  `);
  const sql = await Bun.file(root + upgrade).text();
  return {
    upgrade: sqlite.transaction(() => sqlite.exec(sql)),
    migrateToCurrent: async () => {
      for (const file of migrations.filter((file) => file > upgrade))
        sqlite.exec(await Bun.file(root + file).text());
    },
  };
};

it("restores missing cursor keys only for valid, complete files in the same account", async () => {
  using sqlite = new Database(":memory:");
  const { upgrade } = await prepareUpgrade(sqlite);
  const upload = crypto.randomUUID();
  const document = crypto.randomUUID();
  const missing = crypto.randomUUID();
  const task = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO items VALUES
      ('owner','${upload}','file','Upload','a',1,1),
      ('owner','${document}','file','Document','b',2,2),
      ('owner','${missing}','file','No details','c',3,3),
      ('owner','${task}','task','Task','d',4,4),
      ('owner','legacy','file','Legacy','e',5,5),
      ('other','${missing}','file','Other','f',6,6);
    INSERT INTO files (account_id,item_id,media_type,size,document_key) VALUES
      ('owner','${upload}','text/plain',7,NULL),
      ('owner','${document}','text/markdown',9,'private-body'),
      ('owner','legacy','text/plain',3,NULL),
      ('other','${missing}','text/plain',4,NULL);
    INSERT INTO file_changes (account_id,version) VALUES ('owner',37);
    DELETE FROM item_changes WHERE account_id='owner' AND id <> '${task}';
    INSERT INTO item_changes (account_id,resource,id,version) VALUES ('owner','tag','old-tag',100);
  `);
  const files = () =>
    ["items", "files", "file_changes"].map((table) =>
      sqlite.query("SELECT * FROM " + table + " ORDER BY 1").all(),
    );
  const existing = files();
  const keys = () =>
    sqlite
      .query(
        "SELECT account_id,id,version FROM item_changes WHERE resource='item' ORDER BY account_id,version",
      )
      .all();
  const before = keys();
  upgrade();
  expect(keys()).toEqual([
    ...before,
    ...[upload, document]
      .sort()
      .map((id, i) => ({ account_id: "owner", id, version: 101 + i })),
  ]);
  expect(files()).toEqual(existing);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  sqlite.exec(`
    UPDATE items SET revision='unchanged-task-time' WHERE kind='task';
    UPDATE items SET revision=revision, created_at=created_at WHERE kind='file';
    UPDATE items SET created_at=10 WHERE account_id='owner' AND id='${upload}';
  `);
  expect(keys()).toEqual([
    ...before,
    {
      account_id: "owner",
      id: document,
      version: document < upload ? 101 : 102,
    },
    { account_id: "owner", id: upload, version: 103 },
  ]);
});

it("publishes each same-millisecond document edit and revision-only file tag write once", async () => {
  using sqlite = new Database(":memory:");
  const { upgrade, migrateToCurrent } = await prepareUpgrade(sqlite);
  upgrade();
  await migrateToCurrent();
  const db = testD1Database(sqlite);
  const bucket = { put: async () => ({}) } as unknown as R2Bucket;
  const { document } = await createDocument(
    db,
    bucket,
    "owner",
    { title: "Draft", markdown: "one" },
    10,
  );
  const id = document!.file.id;
  const key = () =>
    sqlite
      .query(
        "SELECT id,version FROM item_changes WHERE account_id='owner' AND resource='item'",
      )
      .all();
  expect(key()).toEqual([{ id, version: 1 }]);
  for (const [i, markdown] of ["two", "longer", "edited"].entries()) {
    const file = (await fileIndex(db, "owner")).files[0]!;
    const title = i === 2 ? "Renamed" : "Draft";
    const updated = await updateDocument(
      db,
      bucket,
      "owner",
      id,
      { title, markdown, revision: file.revision },
      10,
    );
    expect(updated).toMatchObject({
      file: { id, size: markdown.length, name: title, updatedAt: 10 },
    });
    expect(key()).toEqual([{ id, version: i + 2 }]);
  }
  const before = await fileIndex(db, "owner");
  const write = await updateFileTags(
    db,
    "owner",
    id,
    { revision: before.files[0]!.revision, tagIds: [] },
    10,
  );
  expect(write.changed).toBe(true);
  expect(key()).toEqual([{ id, version: 5 }]);
  expect((await fileIndex(db, "owner")).version).toBe(5);
});
