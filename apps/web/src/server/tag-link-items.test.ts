import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it, vi } from "@effect/vitest";
import { normalizeLinkUrl } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { ItemId } from "../items-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { createDocument } from "./files-store.ts";
import { createTag, removeTag, renameTag, validItemId } from "./items-store.ts";
import { readLinks, recordLinkInsert } from "./links-store.ts";
import { indexConversationItem } from "./mail-conversation-items.ts";
import { mailDatabase } from "./mailbox.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { createTask } from "./tasks-store.ts";

const root = new URL("../../drizzle/", import.meta.url).pathname;
const files = Array.from(new Bun.Glob("*/migration.sql").scanSync(root)).sort();
const migration = files.find((file) => file.includes("_tag_link_items/"))!;

const setup = async (sqlite: Database, beforeProjection = false) => {
  for (const file of files) {
    if (beforeProjection && file === migration) break;
    sqlite.exec(await Bun.file(root + file).text());
  }
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1');
  `);
  return testD1Database(sqlite);
};

it("rolls back the whole backfill on a collision without changing source IDs or saved links", async () => {
  using sqlite = new Database(":memory:");
  await setup(sqlite, true);
  const id = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO links VALUES (?, 'owner', 'https://example.org/', 12)",
    [id],
  );
  sqlite.exec(`
    INSERT INTO tags VALUES ('owner', '${id}', 'Tag', 'tag');
    INSERT INTO items VALUES ('owner', '${id}', 'file', 'Keep', 'r', 1, 1), ('other', '${id}', 'task', 'Private', 'r', 1, 1);
  `);
  const links = () =>
    sqlite
      .query(
        "SELECT * FROM links WHERE owner_id = 'owner' ORDER BY saved_at DESC",
      )
      .all();
  const before = links();
  const sql = await Bun.file(root + migration).text();
  const migrate = sqlite.transaction(() => sqlite.exec(sql));
  expect(migrate).toThrow();
  expect(
    sqlite.query("SELECT title FROM items WHERE account_id='owner'").all(),
  ).toEqual([{ title: "Keep" }]);
  sqlite.exec("DELETE FROM items WHERE account_id='owner'");
  expect(migrate).toThrow();
  expect(
    sqlite.query("SELECT id FROM items WHERE account_id='owner'").all(),
  ).toEqual([]);
  sqlite.exec("DELETE FROM tags WHERE account_id='owner'");
  migrate();
  expect(
    sqlite.query("SELECT id, kind, title FROM items ORDER BY account_id").all(),
  ).toEqual([
    { id, kind: "task", title: "Private" },
    { id, kind: "link", title: "https://example.org" },
  ]);
  expect(links()).toEqual(before);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("rejects new collisions in either direction and leaves each account's source records intact", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const {
    tag: { id },
  } = (await createTag(db, "owner", "Launch"))!;
  const link = { id, url: "https://example.com", savedAt: 8 };
  await expect(recordLinkInsert(db, "owner", link)).rejects.toThrow();
  expect(await readLinks(db, "owner")).toEqual({
    itemVersion: 1,
    links: [],
  });
  await recordLinkInsert(db, "other", link);
  expect(() =>
    sqlite.run(
      "INSERT OR IGNORE INTO tags VALUES ('other',?,'Other','other')",
      [id],
    ),
  ).toThrow();
  for (const account of ["owner", "other"]) {
    expect(
      await createTask(
        db,
        { accountId: account, kind: "owner" },
        { id, title: "No" },
        1,
      ),
    ).toMatchObject({ changed: false, task: null });
    expect(
      await createTaskProject(
        db,
        account,
        { id, name: "No", repositoryUrl: "", baseBranch: "main" },
        1,
      ),
    ).toEqual({ changed: false, project: null });
  }
  expect(
    sqlite
      .query("SELECT account_id, kind, title FROM items ORDER BY account_id")
      .all(),
  ).toEqual([
    { account_id: "other", kind: "link", title: link.url },
    { account_id: "owner", kind: "tag", title: "Launch" },
  ]);
  expect(sqlite.query("SELECT id FROM tags").all()).toEqual([{ id }]);
  sqlite.exec(
    "DELETE FROM teams WHERE owner_id = 'owner'; DELETE FROM accounts WHERE id = 'owner'",
  );
  expect(
    sqlite.query("SELECT * FROM item_changes WHERE account_id='owner'").all(),
  ).toEqual([]);
  expect(await readLinks(db, "other")).toEqual({
    itemVersion: 1,
    links: [link],
  });
});

it("does not turn a tag into a document or expose a mailbox subject on an ID collision", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const bucket = { put: async () => ({}) } as unknown as R2Bucket;
  const id = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO tags VALUES ('owner', '${id}', 'Launch', 'launch');
    INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('personal', 'owner', 'Personal');
    INSERT INTO mail_index_messages (mailbox_id, id, thread_id, folder, sender, recipient, subject, timestamp)
    VALUES ('personal', 'msg', 'thread', 'inbox', '', '', 'Private subject', 123);
  `);
  expect(
    await createDocument(db, bucket, "owner", { id, title: "Document" }, 2),
  ).toEqual({ changed: false, document: null });
  const uuid = vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(id);
  try {
    await db.batch(indexConversationItem(mailDatabase(db, "personal"), "msg"));
  } finally {
    uuid.mockRestore();
  }
  expect(
    sqlite.query("SELECT kind, title FROM items WHERE id=?").get(id),
  ).toEqual({ kind: "tag", title: "Launch" });
  expect(
    sqlite.query("SELECT * FROM mail_conversations WHERE item_id=?").all(id),
  ).toEqual([]);
});

it("keeps the source counters and item revisions independent", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const item = sqlite.query<
    { title: string; revision: string; created: number; updated: number },
    [string]
  >(
    "SELECT title,revision,created_at AS created,updated_at AS updated FROM items WHERE account_id='owner' AND id=?",
  );
  const {
    tag: { id },
  } = (await createTag(db, "owner", "Launch"))!;
  const before = item.get(id)!;
  expect(Schema.is(ItemId)(before.revision)).toBe(true);
  expect(before.created).toBeGreaterThan(0);
  expect(await createTag(db, "owner", "LAUNCH")).toMatchObject({
    changed: false,
    version: 1,
  });
  expect(item.get(id)).toEqual(before);
  await renameTag(db, "owner", id, "Ship");
  const after = item.get(id)!;
  expect(after.title).toBe("Ship");
  expect(after.revision).not.toBe(before.revision);
  expect(after.updated).toBeGreaterThan(before.updated);
  expect(after.created).toBe(before.created);
  await removeTag(db, "owner", id);
  expect(item.get(id)).toBeNull();
  for (const table of ["task_changes", "file_changes"])
    expect(
      sqlite
        .query(`SELECT version FROM ${table} WHERE account_id='owner'`)
        .get(),
    ).toEqual({ version: 3 });
  const link = crypto.randomUUID();
  await recordLinkInsert(db, "owner", {
    id: link,
    url: "https://example.org/",
    savedAt: 30,
  });
  const saved = item.get(link)!;
  expect(saved).toMatchObject({
    title: "https://example.org",
    created: 30,
    updated: 30,
  });
  for (const url of [
    "HTTPS://example.com/",
    "http://example.com:8000/",
    "https://example.org/a/",
    "https://example.org?b/",
    "https://example.org#c/",
  ]) {
    sqlite.run("UPDATE links SET url=? WHERE id=?", [url, link]);
    expect(item.get(link)!.title).toBe(normalizeLinkUrl(url));
  }
  expect(item.get(link)!.revision).not.toBe(saved.revision);
  expect(item.get(link)!.updated).toBeGreaterThan(saved.updated);
});

it("mirrors ItemId for historical rows and new source writes", async () => {
  using sqlite = new Database(":memory:");
  await setup(sqlite);
  const id = "17C894E7-E233-4A78-A635-BCA58665DCE5";
  for (const [i, key] of [
    id,
    "legacy",
    id.replace("4A78", "5A78"),
    id.replace("A635", "C635"),
    "G" + id.slice(1),
    "-" + id.slice(1),
    id + "\0",
  ].entries()) {
    const valid = Schema.is(ItemId)(key);
    sqlite.run("INSERT INTO tags VALUES ('owner',?,?,?)", [
      key,
      "Tag " + i,
      "tag " + i,
    ]);
    sqlite.run("INSERT INTO links VALUES (?,'other','https://example.com',1)", [
      key,
    ]);
    expect(
      sqlite.query(`SELECT ${validItemId("?1")} AS valid`).get(key),
    ).toEqual({ valid: Number(valid) });
    expect(
      sqlite.query("SELECT kind FROM items WHERE id=?").all(key),
    ).toHaveLength(valid ? 2 : 0);
  }
});
