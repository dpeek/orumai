import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { applyLinkChanges } from "../links-sync-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import {
  acknowledgeLinkChanges,
  readLinkChanges,
  readLinksSnapshot,
  recordLinkDelete,
  recordLinkInsert,
} from "./links-outbox.ts";

const old = { id: "old", url: "https://example.org", savedAt: 1 };
const newLink = { id: "new", url: "https://example.com", savedAt: 2 };

it("seeds existing links and survives lost acknowledgement without resurrecting removals", async () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY)");
  sqlite.exec("INSERT INTO accounts VALUES ('owner'), ('other')");
  const directory = new URL("../../drizzle/", import.meta.url);
  for (const migration of [
    "20261112032223_saved_links",
    "20261201004402_saved_links_outbox",
  ]) {
    sqlite.exec(
      await Bun.file(new URL(`${migration}/migration.sql`, directory)).text(),
    );
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite
    .query("INSERT INTO links VALUES (?, 'owner', ?, ?)")
    .run(old.id, old.url + "/", old.savedAt);
  const db = testD1Database(sqlite);

  const initial = await readLinksSnapshot(db, "owner");
  expect(initial).toEqual({ sequence: 0, links: [old] });
  sqlite.exec(`
    CREATE TEMP TRIGGER reject_link_change BEFORE INSERT ON link_changes
    BEGIN SELECT RAISE(ABORT, 'fixture rejected change'); END;
  `);
  await expect(recordLinkInsert(db, "owner", newLink)).rejects.toThrow();
  expect(await readLinksSnapshot(db, "owner")).toEqual(initial);
  sqlite.exec("DROP TRIGGER reject_link_change");

  const saved = await recordLinkInsert(db, "owner", newLink);
  const foreign = await recordLinkInsert(db, "other", {
    ...newLink,
    id: "foreign",
  });
  const removed = await recordLinkDelete(db, "owner", newLink.id);
  expect(await recordLinkDelete(db, "other", old.id)).toEqual({
    removed: false,
    sequence: removed.sequence,
  });
  const changes = await readLinkChanges(db, "owner", initial.sequence);
  expect(changes.map(({ sequence }) => sequence)).toEqual([
    saved,
    removed.sequence,
  ]);
  const projected = applyLinkChanges(initial, changes);
  expect(projected).toEqual({ sequence: removed.sequence, links: [old] });
  expect(applyLinkChanges(projected, changes)).toBe(projected);
  await acknowledgeLinkChanges(db, "owner", projected.sequence);
  expect(await readLinkChanges(db, "owner", 0)).toEqual([]);
  expect((await readLinkChanges(db, "other", 0))[0]?.sequence).toBe(foreign);
  expect(await readLinksSnapshot(db, "owner")).toEqual(projected);
});
