import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedObjectBody } from "./cloudflare.ts";
import { restoreDatabase } from "./snapshot.ts";

it("checks bytes before accepting a weak single-part R2 ETag", async () => {
  const original = "saved content";
  const tag = new Bun.CryptoHasher("md5").update(original).digest("hex");
  const download = async (text: string, header: string, expected = tag) => {
    const stream = new Blob([text]).stream();
    return new Response(
      await checkedObjectBody(stream, header, expected, "FILE_UPLOADS"),
    ).text();
  };
  expect(await download(original, `W/"${tag}"`)).toBe(original);
  await expect(download("other content", `W/"${tag}"`)).rejects.toThrow(
    /changed/,
  );
  await expect(download(original, 'W/"part-2"', "part-2")).rejects.toThrow(
    /changed/,
  );
  await expect(download(original, '"other"')).rejects.toThrow(/changed/);
  expect(await download(original, '"part-2"', "part-2")).toBe(original);
});

it.skipIf(!Bun.which("sqlite3"))(
  "restores D1 triggers on views and requires mail bodies only while recoverable",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "restore-d1-"));
    try {
      const source = join(dir, "database.sql");
      const target = join(dir, "database.sqlite");
      const sql = `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE people(photo);
CREATE TABLE contact_deletions(photo, expires_at);
CREATE TABLE personal_vault_attachments(id, ready_at);
CREATE TABLE mail_index_messages(mailbox_id, id, folder, deleted, deleted_at);
INSERT INTO mail_index_messages VALUES
  ('personal','live','inbox',0,NULL),
  ('personal','trash','sent',1,123),
  ('personal','purged','inbox',1,NULL),
  ('personal','removing','sent',2,123);
CREATE TABLE events(value TEXT);
INSERT INTO events VALUES ('one; CREATE TRIGGER inside text');
-- D1 retains the sequence table after the last AUTOINCREMENT table is dropped.
DELETE FROM sqlite_sequence;
CREATE TRIGGER publish INSTEAD OF INSERT ON publications BEGIN
  INSERT INTO events VALUES (NEW.value);
  INSERT INTO events VALUES ('done');
END;
CREATE VIEW publications AS SELECT value FROM events;`;
      await Bun.write(source, sql);
      const refs = await restoreDatabase(
        source,
        target,
        new Date().toISOString(),
      );
      expect(refs).toContainEqual({ bucket: "INBOX_MESSAGES", keys: ["live"] });
      expect(refs).toContainEqual({ bucket: "SENT_MESSAGES", keys: ["trash"] });
      expect(await Bun.file(source).text()).toBe(sql);
      using db = new Database(target);
      expect(db.query("SELECT * FROM sqlite_sequence").all()).toEqual([]);
      db.exec("INSERT INTO publications VALUES ('two')");
      expect(
        db.query("SELECT value FROM events ORDER BY rowid").values(),
      ).toEqual([["one; CREATE TRIGGER inside text"], ["two"], ["done"]]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
