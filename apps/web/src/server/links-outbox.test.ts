import { expect, it, vi } from "@effect/vitest";
import { cliLinkScopes } from "@orumai/core/cli-auth";
import { digestSecret } from "@orumai/core/extension-auth";
import { Link, linkPath, linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  applyLinkChanges,
  linksAccountHeader,
  linksSequenceHeader,
} from "../links-sync-contract.ts";
import { readItemPage } from "./item-sync.ts";
import {
  acknowledgeLinkChanges,
  readLinkChanges,
  readLinksSnapshot,
  readLinksWithVersions,
  recordLinkDelete,
  recordLinkInsert,
} from "./links-outbox.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const old = { id: "old", url: "https://example.org", savedAt: 1 };
const newLink = {
  id: crypto.randomUUID(),
  url: "https://example.com",
  savedAt: 2,
};

it("seeds existing links and survives lost acknowledgement without resurrecting removals", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1')",
  );
  sqlite
    .query("INSERT INTO links VALUES (?, 'owner', ?, ?)")
    .run(old.id, old.url + "/", old.savedAt);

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
    id: crypto.randomUUID(),
  });
  const removed = await recordLinkDelete(db, "owner", newLink.id);
  expect(saved.itemVersion).toBe(1);
  expect(removed.itemVersion).toBe(2);
  expect(await recordLinkDelete(db, "other", old.id)).toEqual({
    removed: false,
    sequence: removed.sequence,
    itemVersion: 1,
  });
  const changes = await readLinkChanges(db, "owner", initial.sequence);
  expect(changes.map(({ sequence }) => sequence)).toEqual([
    saved.sequence,
    removed.sequence,
  ]);
  const projected = applyLinkChanges(initial, changes);
  expect(projected).toEqual({ sequence: removed.sequence, links: [old] });
  expect(applyLinkChanges(projected, changes)).toBe(projected);
  await acknowledgeLinkChanges(db, "owner", projected.sequence);
  expect(await readLinkChanges(db, "owner", 0)).toEqual([]);
  expect((await readLinkChanges(db, "other", 0))[0]?.sequence).toBe(
    foreign.sequence,
  );
  expect(await readLinksSnapshot(db, "owner")).toEqual(projected);
});

it("keeps each Links response at its own commit when another item changes immediately afterwards", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  const batch = db.batch.bind(db);
  const competing = vi
    .spyOn(db, "batch")
    .mockImplementation(async (statements: Parameters<typeof batch>[0]) => {
      const result = await batch(statements);
      sqlite.run(
        "INSERT INTO items VALUES ('owner', ?, 'file', 'Notes', 'r', 1, 1)",
        [crypto.randomUUID()],
      );
      return result;
    });
  try {
    expect((await recordLinkInsert(db, "owner", newLink)).itemVersion).toBe(1);
    expect(await readLinksWithVersions(db, "owner")).toEqual({
      links: [newLink],
      sequence: 1,
      itemVersion: 2,
    });
    const remove = () => recordLinkDelete(db, "owner", newLink.id);
    expect(await remove()).toEqual({
      removed: true,
      sequence: 2,
      itemVersion: 4,
    });
    expect(await remove()).toEqual({
      removed: false,
      sequence: 2,
      itemVersion: 5,
    });
    expect(competing).toHaveBeenCalledTimes(4);
  } finally {
    competing.mockRestore();
  }
});

it("reports the reachable item cursor only to the signed-in browser alongside the old Links sequence", async () => {
  using sqlite = new Database(":memory:");
  const { env, request, call, cookies, signIn, origin } =
    await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [linksAccountHeader]: "owner",
  };
  const itemVersion = "x-orumai-items-version";
  const expectVersions = async (response: Response, sequence: number) => {
    expect(response.headers.get(linksSequenceHeader)).toBe(String(sequence));
    const page = await readItemPage(env.DB, "owner", 0);
    expect(response.headers.get(itemVersion)).toBe(String(page.version));
  };
  const foreign = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO item_changes (account_id, resource, id, version) VALUES
      ('other', 'item', '${foreign}', 77), ('owner', 'tag', 'legacy', 4);
  `);
  const empty = await request(linksPath, { headers });
  expect(await empty.json()).toEqual([]);
  await expectVersions(empty, 0);
  const created = await call(
    linksPath,
    { url: "https://example.com/" },
    cookie,
  );
  expect(created.status).toBe(201);
  await expectVersions(created, 1);
  const link = Schema.decodeUnknownSync(Link)(await created.json());
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'Review', 'review')", [
    crypto.randomUUID(),
  ]);
  const listing = await request(linksPath, { headers });
  await expectVersions(listing, 1);
  expect(await listing.json()).toEqual([link]);
  for (const status of [204, 404]) {
    const removed = await request(linkPath(link.id), {
      method: "DELETE",
      headers,
    });
    expect(removed.status).toBe(status);
    await expectVersions(removed, 2);
  }
  const wrong = await request(linksPath, {
    headers: { ...headers, [linksAccountHeader]: "other" },
  });
  expect(wrong.status).toBe(403);
  expect(wrong.headers.has(itemVersion)).toBe(false);
  const secret = `one_${"a".repeat(43)}`;
  sqlite.run(
    "INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes) VALUES (?, 'owner','Links',?,?,?)",
    [
      crypto.randomUUID(),
      await digestSecret(secret),
      Date.now(),
      JSON.stringify(cliLinkScopes),
    ],
  );
  const bearer = {
    authorization: `Bearer ${secret}`,
    "content-type": "application/json",
    cookie,
  };
  const saved = await request(linksPath, {
    method: "POST",
    headers: bearer,
    body: JSON.stringify({ url: link.url }),
  });
  expect(saved.status).toBe(201);
  const retained = Schema.decodeUnknownSync(Link)(await saved.json());
  const list = await request(linksPath, { headers: bearer });
  expect(list.status).toBe(200);
  const deleted = await request(linkPath(retained.id), {
    method: "DELETE",
    headers: bearer,
  });
  expect(deleted.status).toBe(204);
  for (const response of [saved, list, deleted]) {
    expect(response.headers.has(linksSequenceHeader)).toBe(true);
    expect(response.headers.has(itemVersion)).toBe(false);
  }
});
