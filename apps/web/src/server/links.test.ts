import { expect, it, vi } from "@effect/vitest";
import { cliLinkScopes } from "@orumai/core/cli-auth";
import { digestSecret } from "@orumai/core/extension-auth";
import { Link, linkPath, linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { itemsVersionHeader } from "../item-sync-contract.ts";
import { linksAccountHeader } from "../links-contract.ts";
import { readItemPage } from "./item-sync.ts";
import {
  readLinks,
  recordLinkDelete,
  recordLinkInsert,
} from "./links-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const old = { id: "old", url: "https://example.org", savedAt: 1 };
const newLink = {
  id: crypto.randomUUID(),
  url: "https://example.com",
  savedAt: 2,
};

it("updates the account item feed without writing to the historical queue", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO link_changes (owner_id, link_id) VALUES ('owner', 'previous');
    CREATE TEMP TRIGGER reject_link_change BEFORE INSERT ON link_changes
    BEGIN SELECT RAISE(ABORT, 'unexpected legacy delivery'); END;
  `);
  sqlite.run("INSERT INTO links VALUES (?, 'owner', ?, ?)", [
    old.id,
    old.url + "/",
    old.savedAt,
  ]);
  const before = sqlite.query("SELECT * FROM link_changes").all();
  expect(await readLinks(db, "owner")).toEqual({
    itemVersion: 0,
    links: [old],
  });
  expect(await recordLinkInsert(db, "owner", newLink)).toEqual({
    itemVersion: 1,
  });
  const foreign = { ...newLink, id: crypto.randomUUID() };
  expect(await recordLinkInsert(db, "other", foreign)).toEqual({
    itemVersion: 1,
  });
  expect(await readLinks(db, "owner")).toEqual({
    itemVersion: 1,
    links: [newLink, old],
  });
  const added = await readItemPage(db, "owner", 0);
  expect(added.changes).toEqual([
    {
      kind: "item",
      id: newLink.id,
      value: {
        kind: "link",
        id: newLink.id,
        title: newLink.url,
        savedAt: newLink.savedAt,
        updatedAt: newLink.savedAt,
        tagIds: [],
      },
    },
  ]);
  expect(await recordLinkDelete(db, "other", newLink.id)).toEqual({
    removed: false,
    itemVersion: 1,
  });
  expect(await recordLinkDelete(db, "owner", newLink.id)).toEqual({
    removed: true,
    itemVersion: 2,
  });
  expect((await readItemPage(db, "owner", added.version)).changes).toEqual([
    { kind: "item", id: newLink.id, value: null },
  ]);
  expect(await readLinks(db, "other")).toEqual({
    itemVersion: 1,
    links: [foreign],
  });
  expect(sqlite.query("SELECT * FROM link_changes").all()).toEqual(before);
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
    expect(await readLinks(db, "owner")).toEqual({
      links: [newLink],
      itemVersion: 2,
    });
    const remove = () => recordLinkDelete(db, "owner", newLink.id);
    expect(await remove()).toEqual({
      removed: true,
      itemVersion: 4,
    });
    expect(await remove()).toEqual({
      removed: false,
      itemVersion: 5,
    });
    expect(competing).toHaveBeenCalledTimes(4);
  } finally {
    competing.mockRestore();
  }
});

it("reports the reachable item cursor only to the signed-in browser", async () => {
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

  const expectVersion = async (response: Response) => {
    expect(response.headers.has("x-orumai-links-sequence")).toBe(false);
    const page = await readItemPage(env.DB, "owner", 0);
    expect(response.headers.get(itemsVersionHeader)).toBe(String(page.version));
  };
  const foreign = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO item_changes (account_id, resource, id, version) VALUES
      ('other', 'item', '${foreign}', 77), ('owner', 'tag', 'legacy', 4);
  `);
  const empty = await request(linksPath, { headers });
  expect(await empty.json()).toEqual([]);
  await expectVersion(empty);
  const created = await call(
    linksPath,
    { url: "https://example.com/" },
    cookie,
  );
  expect(created.status).toBe(201);
  await expectVersion(created);
  const link = Schema.decodeUnknownSync(Link)(await created.json());
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'Review', 'review')", [
    crypto.randomUUID(),
  ]);
  const listing = await request(linksPath, { headers });
  await expectVersion(listing);
  expect(await listing.json()).toEqual([link]);
  for (const status of [204, 404]) {
    const removed = await request(linkPath(link.id), {
      method: "DELETE",
      headers,
    });
    expect(removed.status).toBe(status);
    await expectVersion(removed);
  }
  const wrong = await request(linksPath, {
    headers: { ...headers, [linksAccountHeader]: "other" },
  });
  expect(wrong.status).toBe(403);
  expect(wrong.headers.has(itemsVersionHeader)).toBe(false);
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
  expect(sqlite.query("SELECT * FROM link_changes").all()).toEqual([]);
  for (const response of [saved, list, deleted]) {
    expect(response.headers.has("x-orumai-links-sequence")).toBe(false);
    expect(response.headers.has(itemsVersionHeader)).toBe(false);
  }
});
