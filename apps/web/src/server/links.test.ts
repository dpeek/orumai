import { expect, it, vi } from "@effect/vitest";
import { cliLinkScopes } from "@orumai/core/cli-auth";
import { digestSecret } from "@orumai/core/extension-auth";
import { Link, linkPath, linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  itemChangesApi,
  itemCursor,
  ItemPage,
  ItemSources,
  itemSourcesApi,
  itemsAccountHeader,
  itemsFallbackHeader,
  itemsFormat,
  itemsFormatHeader,
  itemsVersionHeader,
  workspaceItemsFormat,
  type ItemSource,
} from "../item-sync-contract.ts";
import { linksAccountHeader } from "../links-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { setItemRelation } from "./item-relations-store.ts";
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

it("updates the account item feed on the migrated schema", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  expect(sqlite.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(
    sqlite
      .query("SELECT name FROM sqlite_schema WHERE tbl_name='link_changes'")
      .all(),
  ).toEqual([]);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
  `);
  sqlite.run("INSERT INTO links VALUES (?, 'owner', ?, ?)", [
    old.id,
    old.url + "/",
    old.savedAt,
  ]);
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
});

it("replays account and workspace Link and Related changes across the outbox drop", async () => {
  using sqlite = new Database(":memory:");
  const {
    applyRemainingMigrations,
    call,
    cookies,
    env,
    origin,
    request,
    signIn,
  } = await setupWorker(sqlite, undefined, "retire_links_outbox");
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [itemsAccountHeader]: "owner",
  };
  const tag = crypto.randomUUID();
  const shared = crypto.randomUUID();
  const foreign = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO teams (id, name, owner_id) VALUES ('${shared}', 'Shared', 'owner');
    INSERT INTO links VALUES ('${foreign}', 'other', 'https://example.org/other', 1);
    INSERT INTO tags VALUES ('owner', '${tag}', 'Review', 'review');
    INSERT INTO task_changes (account_id, version) VALUES ('owner', 3);
    INSERT INTO file_changes (account_id, version) VALUES ('owner', 5);
  `);
  const save = async (url: string) => {
    const response = await call(linksPath, { url }, cookie);
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(Link)(await response.json());
  };
  const relate = async (link: typeof Link.Type) => {
    expect(await setItemRelation(env.DB, "owner", link.id, tag, true)).toBe(
      true,
    );
    const [firstId, secondId] = [link.id, tag].sort();
    return { kind: "related", firstId, secondId };
  };
  const existing = await save("https://example.org/existing");
  const existingRelation = await relate(existing);
  sqlite.run(
    `INSERT INTO link_changes (owner_id, link_id, url, saved_at)
      VALUES ('owner', ?, ?, ?), ('other', 'removed-link', NULL, NULL)`,
    [existing.id, existing.url, existing.savedAt],
  );
  expect(sqlite.query("SELECT count(*) FROM link_changes").values()).toEqual([
    [2],
  ]);
  expect(
    sqlite
      .query(
        "SELECT name FROM sqlite_schema WHERE tbl_name='link_changes' ORDER BY name",
      )
      .values(),
  ).toEqual([["link_changes"], ["link_changes_owner_sequence"]]);

  const sources = Schema.decodeUnknownSync(ItemSources)(
    await (await request(itemSourcesApi, { headers })).json(),
  );
  const initial = sources.find((source) => source.initial)!;
  const independent = sources.find((source) => source.workspaceId === shared)!;
  const page = async (version: number, source?: ItemSource) => {
    const response = await request(
      `${itemChangesApi}?after=${source ? itemCursor(source, version) : version}`,
      {
        headers: {
          ...headers,
          [itemsFormatHeader]: source ? workspaceItemsFormat : itemsFormat,
          ...(source && { [workspaceIdHeader]: source.workspaceId }),
        },
      },
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(ItemPage)(await response.json());
  };
  const account = await page(0);
  const workspace = await page(0, initial);
  const otherWorkspace = await page(0, independent);
  const otherAccount = await readItemPage(env.DB, "other", 0);
  for (const before of [account, workspace]) {
    expect(before.changes).toContainEqual({
      ...existingRelation,
      linked: true,
    });
  }
  const rows = () =>
    [
      "links",
      "workspace_links",
      "item_relations",
      "workspace_item_relations",
      "item_changes",
      "workspace_item_changes",
    ]
      .map((table) =>
        sqlite.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all(),
      )
      .concat(
        ["task_changes", "file_changes"].map((table) =>
          sqlite
            .query(
              `SELECT account_id, version FROM ${table} ORDER BY account_id`,
            )
            .all(),
        ),
      );
  const before = rows();
  await applyRemainingMigrations();
  expect(
    sqlite
      .query("SELECT name FROM sqlite_schema WHERE tbl_name='link_changes'")
      .all(),
  ).toEqual([]);
  expect(sqlite.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(rows()).toEqual(before);
  expect(await page(0)).toEqual(account);
  expect(await page(0, initial)).toEqual(workspace);

  const listing = () => request(linksPath, { headers });
  expect(await (await listing()).json()).toEqual([existing]);
  const added = await save("https://example.org/added");
  const addedRelation = await relate(added);
  const remove = (link: typeof Link.Type) =>
    request(linkPath(link.id), { method: "DELETE", headers });
  expect((await remove({ ...existing, id: foreign })).status).toBe(404);
  expect((await remove(existing)).status).toBe(204);
  expect(await (await listing()).json()).toEqual([added]);

  for (const replay of [
    await page(account.version),
    await page(workspace.version, initial),
  ]) {
    expect(replay.changes).toHaveLength(4);
    expect(replay.changes).toEqual(
      expect.arrayContaining([
        { kind: "item", id: existing.id, value: null },
        { ...existingRelation, linked: false },
        expect.objectContaining({
          kind: "item",
          id: added.id,
          value: expect.objectContaining({ kind: "link", title: added.url }),
        }),
        { ...addedRelation, linked: true },
      ]),
    );
  }
  expect(await page(otherWorkspace.version, independent)).toEqual(
    otherWorkspace,
  );
  expect(await readItemPage(env.DB, "other", 0)).toEqual(otherAccount);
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
  for (const response of [saved, list, deleted]) {
    expect(response.headers.has("x-orumai-links-sequence")).toBe(false);
    expect(response.headers.has(itemsVersionHeader)).toBe(false);
  }

  sqlite.run("INSERT INTO links VALUES (?, 'owner', ?, ?)", [
    old.id,
    old.url,
    old.savedAt,
  ]);
  const incomplete = await readItemPage(env.DB, "owner", 0);
  expect(incomplete.linksComplete).toBe(false);
  expect(incomplete.changes).not.toContainEqual(
    expect.objectContaining({ kind: "item", id: old.id }),
  );
  const fallback = await request(linksPath, {
    headers: { ...headers, [itemsFallbackHeader]: "1" },
  });
  expect(fallback.status).toBe(200);
  await expectVersion(fallback);
  expect(await fallback.json()).toEqual([old]);
});
