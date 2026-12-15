import { expect, it, vi } from "@effect/vitest";
import { digestSecret, extensionAccessPath } from "@orumai/core/extension-auth";
import { Link, linkPath, linksPath, linksWriteScope } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  filesVersionHeader,
  itemChangesApi,
  ItemPage,
  itemPageBytes,
  itemPageRecords,
  itemsAccountHeader,
  itemsFormat,
  itemsFormatHeader,
  itemsVersionHeader,
} from "../item-sync-contract.ts";
import { itemTagLimit, Tag, tagApi, tagsApi } from "../items-contract.ts";
import { taskDescriptionLimit, tasksVersionHeader } from "../tasks-contract.ts";
import { isRunnerWake, linksChanged } from "../workspace-change-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { fileIndex } from "./files-store.ts";
import { setItemRelation, setTaskDependency } from "./item-relations-store.ts";
import { readItemPage } from "./item-sync.ts";
import { createTag, removeTag, renameTag } from "./items-store.ts";
import { readLinks } from "./links-store.ts";
import { setupMcp } from "./mcp-test-fixture.ts";
import { createTask, deleteTask, taskIndex } from "./tasks-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const pageReader =
  (
    request: Awaited<ReturnType<typeof setupWorker>>["request"],
    headers: HeadersInit,
  ) =>
  async (after = 0) => {
    const response = await request(`${itemChangesApi}?after=${after}`, {
      headers,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const format = new Headers(headers).get(itemsFormatHeader);
    expect(response.headers.get(itemsFormatHeader)).toBe(
      format === itemsFormat || format === "4" ? format : null,
    );
    const bytes = await response.arrayBuffer();
    expect(bytes.byteLength).toBeLessThanOrEqual(itemPageBytes);
    return Schema.decodeUnknownSync(ItemPage)(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
  };

const setup = async (sqlite: Database) => {
  const { cookies, request, signIn, env, origin } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const headers = { cookie, [itemsAccountHeader]: "owner" };
  return {
    db: env.DB,
    page: pageReader(request, { ...headers, [itemsFormatHeader]: itemsFormat }),
    legacy: pageReader(request, headers),
    request,
    origin,
    headers,
  };
};

it("backfills only visible keys per account, then discards them on account deletion", async () => {
  using sqlite = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const upgrade = migrations.find((file) => file.includes("_item_changes/"))!;
  for (const file of migrations.filter((file) => file < upgrade))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1'), ('legacy', 1, '1');
    INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at) VALUES
      ('owner', '${id(1)}', 'file', 'Owner file', '1', 1, 1),
      ('legacy', '${id(1)}', 'file', 'Legacy file', '1', 1, 1),
      ('other', '${id(1)}', 'task', 'Private task', '1', 1, 1),
      ('other', '${id(2)}', 'file', 'Private file', '1', 1, 1),
      ('other', '${id(3)}', 'mail-conversation', 'Mail', '1', 1, 1);
    INSERT INTO tags VALUES ('other', '${id(4)}', 'Plan', 'plan');
    INSERT INTO item_tags VALUES ('other', '${id(1)}', '${id(4)}');
    INSERT INTO item_relations VALUES ('other', '${id(1)}', '${id(2)}'), ('other', '${id(1)}', '${id(3)}');
    INSERT INTO links VALUES ('${id(5)}', 'owner', 'https://example.net/', 41);
    INSERT INTO links VALUES ('old-link', 'legacy', 'https://legacy.example.net/', 42);
    INSERT INTO tags VALUES ('legacy', 'old-tag', 'Old', 'old');
    INSERT INTO item_tags VALUES ('legacy', '${id(1)}', 'old-tag');
  `);
  for (const file of migrations.filter((file) => file >= upgrade)) {
    const sql = await Bun.file(root + file).text();
    sqlite.transaction(() => sqlite.exec(sql))();
  }
  const db = testD1Database(sqlite);
  const owner = Schema.decodeUnknownSync(ItemPage)(
    await readItemPage(db, "owner", 0),
  );
  expect(owner).toMatchObject({
    version: 2,
    linksComplete: true,
    changes: [
      { value: { title: "Owner file", tagIds: [] } },
      {
        kind: "item",
        id: id(5),
        value: {
          kind: "link",
          id: id(5),
          title: "https://example.net",
          updatedAt: 41,
          savedAt: 41,
          tagIds: [],
        },
      },
    ],
  });
  const legacy = Schema.decodeUnknownSync(ItemPage)(
    await readItemPage(db, "legacy", 0),
  );
  expect(legacy.linksComplete).toBe(false);
  expect(legacy.changes).toMatchObject([
    { value: { title: "Legacy file", tagIds: [] } },
  ]);
  const other = await readItemPage(db, "other", 0);
  expect(other).toMatchObject({
    version: 5,
    changes: [
      { kind: "item", value: { title: "Private task", tagIds: [id(4)] } },
      { kind: "item", value: { title: "Private file" } },
      { kind: "related", firstId: id(1), secondId: id(2), linked: true },
      {
        kind: "item",
        id: id(4),
        value: {
          kind: "tag",
          id: id(4),
          title: "Plan",
          updatedAt: 0,
          tagIds: [],
        },
      },
    ],
  });
  sqlite.run(
    "UPDATE items SET updated_at = 2 WHERE account_id = 'other' AND id = ?",
    [id(2)],
  );
  expect(await readItemPage(db, "other", other.version)).toMatchObject({
    version: 6,
    changes: [{ id: id(2), value: { updatedAt: 2 } }],
  });
  sqlite.exec(
    "DELETE FROM teams WHERE owner_id = 'other'; DELETE FROM accounts WHERE id = 'other'",
  );
  expect(await readItemPage(db, "other", 0)).toEqual({
    version: 0,
    filesVersion: 0,
    tasksVersion: 0,
    projectsComplete: true,
    more: false,
    linksComplete: true,
    changes: [],
  });
  expect(await readItemPage(db, "owner", 0)).toEqual(owner);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("syncs scoped changes while preserving item revisions and existing task counters", async () => {
  using sqlite = new Database(":memory:");
  const { page, legacy, db, request, headers } = await setup(sqlite);
  expect((await request(itemChangesApi, {})).status).toBe(401);
  expect(
    (await request(itemChangesApi, { headers: { cookie: headers.cookie } }))
      .status,
  ).toBe(403);
  expect(
    (
      await request(itemChangesApi, {
        headers: { ...headers, [itemsAccountHeader]: "other" },
      })
    ).status,
  ).toBe(403);
  for (const cursor of [
    "",
    "-1",
    "1.1",
    "0x1",
    "NaN",
    "9007199254740992",
    "1&after=2",
  ])
    expect(
      (await request(`${itemChangesApi}?after=${cursor}`, { headers })).status,
    ).toBe(400);
  expect(await page()).toEqual({
    version: 0,
    filesVersion: 0,
    tasksVersion: 0,
    projectsComplete: true,
    more: false,
    linksComplete: true,
    changes: [],
  });

  const { tag } = (await createTag(db, "owner", "Red"))!;
  const { task, version } = await createTask(
    db,
    { accountId: "owner", kind: "owner" },
    {
      id: id(1),
      title: "Plan",
      description: "Private notes",
      tagIds: [tag.id],
    },
    10,
  );
  expect(version).toBe(2);
  sqlite.run(
    `INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
    VALUES ('owner', ?, 'file', 'Notes', 'r', 1, 20)`,
    [id(2)],
  );
  await setItemRelation(db, "owner", id(2), id(1), true);
  const pair = { kind: "related", firstId: id(1), secondId: id(2) };
  const value = {
    id: id(1),
    title: "Plan",
    kind: "task",
    updatedAt: 10,
    tagIds: [tag.id],
  };
  const details = {
    revision: task!.revision,
    createdAt: 10,
    description: "Private notes",
    status: "not-started",
    priority: null,
    dueOn: null,
    author: "owner",
    assignee: "owner",
    projectId: null,
    latestRun: null,
  };
  const snapshot = await page();
  const tagItem = (title: string) => ({
    kind: "item",
    id: tag.id,
    value: {
      kind: "tag",
      id: tag.id,
      title,
      updatedAt: expect.any(Number),
      tagIds: [],
    },
  });
  expect(snapshot.changes).toEqual([
    tagItem("Red"),
    { kind: "item", id: id(1), value: { ...value, task: details } },
    {
      kind: "item",
      id: id(2),
      value: {
        id: id(2),
        title: "Notes",
        kind: "file",
        updatedAt: 20,
        tagIds: [],
      },
    },
    { ...pair, linked: true },
  ]);
  expect(await readItemPage(db, "owner", 0)).toEqual(snapshot);
  const { filesVersion, tasksVersion, projectsComplete, ...oldSnapshot } =
    snapshot;
  expect(projectsComplete).toBe(true);
  expect(filesVersion).toBeNull();
  expect(tasksVersion).toBe(2);
  const v3 = await pageReader(request, {
    ...headers,
    [itemsFormatHeader]: "3",
  })();
  expect(v3).toEqual({
    ...oldSnapshot,
    filesVersion,
    changes: [
      tagItem("Red"),
      { kind: "item", id: id(1), value },
      ...snapshot.changes.slice(2),
    ],
  });
  expect(await legacy()).toEqual({
    ...oldSnapshot,
    changes: [{ kind: "tag", id: tag.id, value: tag }, ...v3.changes],
  });
  await setItemRelation(db, "owner", id(1), id(2), true);
  await createTag(db, "owner", "Red");
  sqlite.run(
    `INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
    VALUES ('owner', ?, 'mail-conversation', 'Private', 'r', 1, 20)`,
    [id(3)],
  );
  sqlite.run("INSERT INTO item_tags VALUES ('owner', ?, ?)", [id(3), tag.id]);
  sqlite.run("INSERT INTO item_relations VALUES ('owner', ?, ?)", [
    id(1),
    id(3),
  ]);
  sqlite.run("DELETE FROM items WHERE id = ?", [id(3)]);
  expect(await page(snapshot.version)).toEqual({
    version: snapshot.version,
    filesVersion: 1,
    tasksVersion: 2,
    more: false,
    changes: [],
  });
  await renameTag(db, "owner", tag.id, "Blue");
  await setItemRelation(db, "owner", id(1), id(2), false);
  const edits = await page(snapshot.version);
  expect(edits.changes).toEqual([tagItem("Blue"), { ...pair, linked: false }]);
  const {
    filesVersion: editedVersion,
    tasksVersion: editedTasks,
    projectsComplete: editedProjects,
    ...oldEdits
  } = edits;
  expect(editedProjects).toBe(true);
  expect(editedVersion).toBeNull();
  expect(editedTasks).toBe(3);
  expect(await legacy(snapshot.version)).toEqual({
    ...oldEdits,
    changes: [
      { kind: "tag", id: tag.id, value: { ...tag, name: "Blue" } },
      ...edits.changes,
    ],
  });
  await removeTag(db, "owner", tag.id);
  const removed = await page(edits.version);
  expect(removed.changes).toEqual(
    expect.arrayContaining([
      {
        kind: "item",
        id: id(1),
        value: { ...value, task: details, tagIds: [] },
      },
      { kind: "item", id: tag.id, value: null },
    ]),
  );
  expect(removed.changes).toHaveLength(2);
  const oldDelete = await legacy(edits.version);
  expect(oldDelete.version).toBe(removed.version);
  expect(oldDelete.changes).toHaveLength(3);
  expect(oldDelete.changes).toContainEqual({
    kind: "tag",
    id: tag.id,
    value: null,
  });
  await setItemRelation(db, "owner", id(1), id(2), true);
  const relinked = await page(removed.version);
  expect(relinked.changes).toEqual([{ ...pair, linked: true }]);
  expect(await deleteTask(db, "owner", id(1), task!.revision)).toEqual({
    status: "deleted",
    version: 5,
  });
  const deleted = await page(relinked.version);
  expect(deleted.changes).toEqual(
    expect.arrayContaining([
      { ...pair, linked: false },
      { kind: "item", id: id(1), value: null },
    ]),
  );
  expect((await page()).changes).toHaveLength(4);
});

it("checks the expected account on every tag route and returns the tag's own cursor without changing response bodies", async () => {
  using sqlite = new Database(":memory:");
  const { page, request, headers, origin } = await setup(sqlite);
  const send = (
    method: string,
    path: string,
    name?: string,
    account = "owner",
  ) =>
    request(path, {
      method,
      headers: {
        ...headers,
        [itemsAccountHeader]: account,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "application/json",
      },
      body: name ? JSON.stringify({ name }) : undefined,
    });
  const created = await send("POST", tagsApi, "Plan");
  const tag = Schema.decodeUnknownSync(Tag)(await created.json());
  const path = tagApi(tag.id);
  const version = (await page()).version;
  expect(created.headers.get(itemsVersionHeader)).toBe(String(version));
  expect(created.headers.get(tasksVersionHeader)).toBe("1");
  expect(created.headers.get(filesVersionHeader)).toBe("1");
  for (const denied of [
    await send("GET", tagsApi, undefined, "other"),
    await send("POST", tagsApi, "Other", "other"),
    await send("PUT", path, "Changed", "other"),
    await send("DELETE", path, undefined, "other"),
  ]) {
    expect(denied.status).toBe(403);
    expect(denied.headers.has(itemsVersionHeader)).toBe(false);
  }
  expect(await (await send("GET", tagsApi)).json()).toEqual([tag]);
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'task', 'Different item', 'r', 1, 2)",
    [id(1)],
  );
  const existing = await send("POST", tagsApi, "Plan");
  expect(existing.headers.get(itemsVersionHeader)).toBe(String(version));
  expect(await existing.json()).toEqual(tag);
  const renamed = await send("PUT", path, "Ship");
  expect(await renamed.json()).toEqual({ ...tag, name: "Ship" });
  expect(renamed.headers.get(itemsVersionHeader)).toBe(
    String((await page()).version),
  );
  const removed = await send("DELETE", path);
  expect(removed.status).toBe(204);
  expect(removed.headers.get(itemsVersionHeader)).toBe(
    String((await page()).version),
  );
  expect((await send("DELETE", path)).headers.has(itemsVersionHeader)).toBe(
    false,
  );
  const untracked = id(2);
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'No cursor', 'no cursor')", [
    untracked,
  ]);
  sqlite.run("DELETE FROM item_changes WHERE account_id='owner' AND id=?", [
    untracked,
  ]);
  const unchanged = await send("POST", tagsApi, "No cursor");
  expect(unchanged.status).toBe(200);
  expect(unchanged.headers.has(itemsVersionHeader)).toBe(false);
  expect(await unchanged.json()).toEqual({ id: untracked, name: "No cursor" });
});

it("skips historical catalog keys before paging but lets old tabs remove pre-backfill tags without exposing private IDs", async () => {
  using sqlite = new Database(":memory:");
  const { page, legacy, db } = await setup(sqlite);
  const insert = sqlite.query(
    "INSERT INTO item_changes (account_id, resource, id, version) VALUES ('owner', 'tag', ?, ?)",
  );
  for (let i = 1; i <= itemPageRecords; i++) insert.run(id(i), i);
  const visible = id(itemPageRecords + 1);
  const hidden = id(itemPageRecords + 2);
  sqlite.exec(`
    INSERT INTO items VALUES ('owner','${visible}','file','Public','r',1,1);
    INSERT INTO items VALUES ('owner','${hidden}','mail-conversation','Private','r',1,1);
    INSERT INTO item_changes (account_id, resource, id, version) VALUES
      ('owner','item','${hidden}',300), ('owner','tag','${hidden}',301);
    INSERT INTO item_changes VALUES ('owner','related','${visible}','${hidden}',302);
  `);
  const modern = await page();
  expect(modern).toMatchObject({
    version: itemPageRecords + 1,
    more: false,
    changes: [{ kind: "item", id: visible }],
  });
  const first = await legacy();
  expect(first.more).toBe(true);
  expect(first.changes).toHaveLength(itemPageRecords);
  expect(first.changes.at(-1)).toEqual({
    kind: "tag",
    id: id(itemPageRecords),
    value: null,
  });
  const { filesVersion, tasksVersion, projectsComplete, ...older } = modern;
  expect(projectsComplete).toBe(true);
  expect(filesVersion).toBeNull();
  expect(tasksVersion).toBe(0);
  expect(await legacy(first.version)).toEqual(older);
  const deletedBeforeBackfill = id(400);
  insert.run(deletedBeforeBackfill, 400);
  expect(await page(modern.version)).toEqual({
    version: modern.version,
    changes: [],
    more: false,
  });
  expect((await legacy(modern.version)).changes).toEqual([
    { kind: "tag", id: deletedBeforeBackfill, value: null },
  ]);
  expect((await readItemPage(db, "owner", 0)).version).toBe(modern.version);
  expect((await readLinks(db, "owner")).itemVersion).toBe(modern.version);
});

it("keeps a legacy tag and its item together across record and UTF-8 byte limits", async () => {
  using sqlite = new Database(":memory:");
  const { page, legacy } = await setup(sqlite);
  const addFile = sqlite.query(
    "INSERT INTO items VALUES ('owner', ?, 'file', ?, 'r', 1, 1)",
  );
  const addTag = sqlite.query("INSERT INTO tags VALUES ('owner', ?, ?, ?)");
  for (let i = 1; i < itemPageRecords; i++) addFile.run(id(i), "Small");
  const key = id(itemPageRecords);
  addTag.run(key, "Plan", "plan");
  const modern = await page();
  expect(modern.changes).toHaveLength(itemPageRecords);
  expect(modern.more).toBe(false);
  const first = await legacy();
  expect(first.changes).toEqual(modern.changes.slice(0, -1));
  expect(first.more).toBe(true);
  expect(first.linksComplete).toBeUndefined();
  const second = await legacy(first.version);
  expect(second.changes).toEqual([
    { kind: "tag", id: key, value: { id: key, name: "Plan" } },
    modern.changes.at(-1),
  ]);
  expect(second.version).toBe(modern.version);
  expect(second.more).toBe(false);

  // One catalog entry would fit, but the full pair would not.
  const large = id(300);
  const tag = id(301);
  addFile.run(large, "界".repeat(Math.floor((itemPageBytes - 500) / 3)));
  addTag.run(tag, "Ship", "ship");
  const bounded = await legacy(second.version);
  expect(bounded.more).toBe(true);
  expect(bounded.changes).toMatchObject([{ kind: "item", id: large }]);
  const rest = await legacy(bounded.version);
  expect(rest.more).toBe(false);
  expect(rest.changes).toMatchObject([
    { kind: "tag", id: tag },
    { kind: "item", id: tag },
  ]);

  // A full page of pairs can consume fewer cursor rows than output events.
  for (let i = 0; i <= itemPageRecords / 2; i++)
    addTag.run(id(500 + i), "Tag " + i, "tag " + i);
  const pairs = await legacy(rest.version);
  expect(pairs.changes).toHaveLength(itemPageRecords);
  expect(pairs.more).toBe(true);
  expect((await legacy(pairs.version)).changes).toHaveLength(2);
});

it("flags missing, extra, untracked and mismatched tag items only on affected account snapshots", async () => {
  using sqlite = new Database(":memory:");
  const { page, legacy, request, headers } = await setup(sqlite);
  const key = id(1);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO items VALUES ('other','${key}','tag','Foreign orphan','r',1,1);
    INSERT INTO tags VALUES ('owner','old-tag','Legacy','legacy');
    INSERT INTO tags VALUES ('owner','${key}','Launch','launch');
  `);
  const valid = await page();
  expect(valid.tagsComplete).toBeUndefined();
  expect(await (await request(tagsApi, { headers })).json()).toEqual([
    { id: key, name: "Launch" },
  ]);
  sqlite.run(
    "UPDATE items SET title = 'Mismatch' WHERE account_id='owner' AND id=?",
    [key],
  );
  const stale = await page(valid.version);
  expect(stale.tagsComplete).toBe(false);
  expect((await page(stale.version)).tagsComplete).toBeUndefined();
  expect((await legacy(valid.version)).changes[0]).toEqual({
    kind: "tag",
    id: key,
    value: { id: key, name: "Launch" },
  });
  sqlite.run(
    "UPDATE items SET title = 'Launch' WHERE account_id='owner' AND id=?",
    [key],
  );
  expect((await page(stale.version)).tagsComplete).toBeUndefined();
  sqlite.run("INSERT INTO items VALUES ('owner',?,'tag','Extra','r',1,1)", [
    id(2),
  ]);
  expect((await page()).tagsComplete).toBe(false);
  sqlite.run("DELETE FROM items WHERE id=?", [id(2)]);
  expect((await page()).tagsComplete).toBeUndefined();
  sqlite.run("DELETE FROM item_changes WHERE account_id='owner' AND id=?", [
    key,
  ]);
  expect((await page()).tagsComplete).toBe(false);
  sqlite.run(
    "INSERT INTO item_changes (account_id,resource,id,version) VALUES ('owner','item',?,100)",
    [key],
  );
  expect((await page()).tagsComplete).toBeUndefined();
  sqlite.run("DELETE FROM items WHERE account_id='owner' AND id=?", [key]);
  expect((await page(100)).tagsComplete).toBe(false);
});

it("publishes saved link changes from web, CLI, extension and MCP to the item feed", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { env, session, call, request, connect, useTool, origin } =
    await setupMcp(sqlite, {
      INBOX_UPDATES: {
        getByName: () => ({ publish }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
    });
  const token = (await connect([linksWriteScope])).access_token;
  const cli = `one_${"c".repeat(43)}`;
  sqlite.run(
    "INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes) VALUES (?, 'owner', 'Links', ?, ?, ?)",
    [
      crypto.randomUUID(),
      await digestSecret(cli),
      Date.now(),
      JSON.stringify([linksWriteScope]),
    ],
  );
  const extension = `one_ext_${"x".repeat(43)}`;
  const grant = {
    id: crypto.randomUUID(),
    digest: await digestSecret(extension),
  };
  expect((await call(extensionAccessPath, grant, session)).status).toBe(204);
  const save = async (source: string, secret?: string) => {
    const url = `https://example.org/${source}`;
    const response = secret
      ? await request(linksPath, {
          method: "POST",
          headers: {
            authorization: `Bearer ${secret}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ url }),
        })
      : await call(linksPath, { url }, session);
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(Link)(await response.json());
  };
  publish.mockClear();
  const webLink = await save("web");
  const cliLink = await save("cli", cli);
  const extensionLink = await save("extension", extension);
  const result = await useTool(token, "save_link", {
    url: "https://example.org/mcp",
  });
  const { link } = Schema.decodeUnknownSync(Schema.Struct({ link: Link }))(
    result.result?.structuredContent,
  );
  const links = [webLink, cliLink, extensionLink, link];
  const notified = () => {
    expect(sqlite.query("SELECT * FROM link_changes").all()).toEqual([]);
    expect(publish.mock.calls).toEqual(
      links.map(() => [linksChanged, "owner"]),
    );
    expect(isRunnerWake(linksChanged)).toBe(false);
    publish.mockClear();
  };
  notified();
  const page = pageReader(request, {
    cookie: session,
    [itemsAccountHeader]: "owner",
    [itemsFormatHeader]: itemsFormat,
  });
  const added = await page(0);
  expect(added.linksComplete).toBe(true);
  expect(added.changes).toEqual(
    links.map(({ id, url, savedAt }) => ({
      kind: "item",
      id,
      value: {
        kind: "link",
        id,
        title: url,
        savedAt,
        updatedAt: savedAt,
        tagIds: [],
      },
    })),
  );
  const { tag } = (await createTag(env.DB, "owner", "Review"))!;
  const [firstId, secondId] = [webLink.id, tag.id].sort();
  const pair = { kind: "related", firstId, secondId };
  expect(await setItemRelation(env.DB, "owner", webLink.id, tag.id, true)).toBe(
    true,
  );
  const linked = await page(added.version);
  expect(linked.changes).toContainEqual({ ...pair, linked: true });
  const remove = async (id: string, secret?: string) =>
    (
      await request(linkPath(id), {
        method: "DELETE",
        headers: secret
          ? { authorization: `Bearer ${secret}` }
          : { cookie: session, origin, "x-effect-auth-csrf": "1" },
      })
    ).status;
  expect(await remove(webLink.id)).toBe(204);
  expect(await remove(webLink.id)).toBe(404);
  expect(await remove(cliLink.id, cli)).toBe(204);
  expect(await remove(extensionLink.id, extension)).toBe(401);
  expect(await remove(extensionLink.id)).toBe(204);
  expect(
    (await useTool(token, "delete_link", { id: link.id })).result
      ?.structuredContent,
  ).toEqual({ id: link.id });
  notified();
  const removed = await page(linked.version);
  expect(removed.linksComplete).toBe(true);
  expect(removed.changes).toHaveLength(links.length + 1);
  expect(removed.changes).toContainEqual({ ...pair, linked: false });
  expect(removed.changes.filter(({ kind }) => kind === "item")).toEqual(
    links.map(({ id }) => ({ kind: "item", id, value: null })),
  );
});

it("withholds unverified project details without interrupting the rest of the index", async () => {
  using sqlite = new Database(":memory:");
  const { page, db } = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other',1,'1');
    INSERT INTO task_projects VALUES
      ('${id(1)}','owner','Owned','ssh://git@example.net/repo','main',1,'Plan'),
      ('${id(2)}','other','Private','git@example.net:repo','main',1,'Private notes');
  `);
  const valid = await page();
  expect(valid.projectsComplete).toBe(true);
  expect(valid.changes).toHaveLength(1);
  expect((await page(valid.version)).projectsComplete).toBeUndefined();
  // A summary dropped by the page reader cannot certify an empty project list.
  sqlite.exec("SAVEPOINT excess_tags");
  for (let n = 0; n <= itemTagLimit; n++) {
    sqlite.exec(`
      INSERT INTO tags VALUES ('owner','${id(10 + n)}','Tag ${n}','tag ${n}');
      INSERT INTO item_tags VALUES ('owner','${id(1)}','${id(10 + n)}');
    `);
  }
  expect((await page()).projectsComplete).toBe(false);
  sqlite.exec("ROLLBACK TO excess_tags; RELEASE excess_tags");
  for (const update of [
    "UPDATE items SET title = 'Outdated' WHERE account_id='owner'",
    "UPDATE items SET created_at = 0 WHERE account_id='owner'",
    "UPDATE task_projects SET repository_url='https://name:secret@example.org/repo' WHERE account_id='owner'",
    "UPDATE task_projects SET base_branch='branch..name' WHERE account_id='owner'",
    `UPDATE task_projects SET description=hex(zeroblob(${itemPageBytes})) WHERE account_id='owner'`,
  ]) {
    sqlite.exec("SAVEPOINT malformed");
    sqlite.exec(update);
    const invalid = await page();
    expect(invalid.projectsComplete).toBe(false);
    expect(invalid.changes[0]).not.toHaveProperty("value.project");
    sqlite.exec("ROLLBACK TO malformed; RELEASE malformed");
  }
  sqlite.exec(
    `INSERT INTO items VALUES ('owner','${id(2)}','project','Unmatched','r',1,1)`,
  );
  const extra = await page(valid.version);
  expect(extra.projectsComplete).toBe(false);
  expect(extra.changes).toHaveLength(1);
  expect(extra.changes[0]).not.toHaveProperty("value.project");
  expect((await readItemPage(db, "other", 0)).projectsComplete).toBe(true);
  sqlite.exec(`DELETE FROM items WHERE account_id='owner' AND id='${id(2)}'`);
  expect((await page()).projectsComplete).toBe(true);
  sqlite.exec(
    `DELETE FROM item_changes WHERE account_id='owner' AND id='${id(1)}'`,
  );
  expect((await page()).projectsComplete).toBe(false);
  sqlite.exec(
    `INSERT INTO item_changes(account_id,resource,id,version) VALUES ('owner','item','${id(1)}',100)`,
  );
  expect((await page()).projectsComplete).toBe(true);
  sqlite.exec(`DELETE FROM items WHERE account_id='owner' AND id='${id(1)}'`);
  expect((await page()).projectsComplete).toBe(false);
  sqlite.exec("DELETE FROM task_projects WHERE account_id='owner'");
  const cleared = await page();
  expect(cleared.projectsComplete).toBe(true);
  sqlite.exec(
    "INSERT INTO task_projects VALUES ('old-id','owner','Old','git@example.org:repo','main',1,'Old')",
  );
  expect((await page()).projectsComplete).toBe(false);
  expect(await page(cleared.version)).toMatchObject({
    projectsComplete: false,
    changes: [],
  });
});

it("bounds mixed task and project pages without losing project descriptions", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  const description = "界".repeat(8_000);
  sqlite.exec(
    `INSERT INTO items VALUES ('owner','${id(1)}','task','Task','${id(11)}',1,1)`,
  );
  sqlite.run(
    "INSERT INTO tasks (account_id,item_id,description) VALUES ('owner',?,?)",
    [id(1), "界".repeat(taskDescriptionLimit)],
  );
  const insert = sqlite.query(
    "INSERT INTO task_projects VALUES (?,'owner','Project','https://example.net/repo','main',1,?)",
  );
  for (let n = 2; n <= 10; n++) insert.run(id(n), description);
  const first = await page();
  expect(first.more).toBe(true);
  expect(first.projectsComplete).toBeUndefined();
  const last = await page(first.version);
  expect(last.more).toBe(false);
  expect(last.projectsComplete).toBe(true);
  const changes = [...first.changes, ...last.changes];
  expect(changes).toHaveLength(10);
  for (const [n, change] of changes.slice(1).entries())
    expect(change).toMatchObject({
      id: id(n + 2),
      value: { project: { description } },
    });
});

it("matches the Tasks index including projects, assignments and public run fields", async () => {
  using sqlite = new Database(":memory:");
  const { db, page, request, headers } = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other',1,'1');
    INSERT INTO task_projects (id,account_id,name,repository_url,base_branch,created_at)
      VALUES ('${id(20)}','owner','Plan','git@example.org:private-repository','main',1);
    INSERT INTO items VALUES
      ('owner','${id(1)}','task','Release','${id(11)}',1,3),
      ('owner','${id(2)}','task','Review','${id(12)}',2,2),
      ('other','${id(1)}','task','Hidden','${id(13)}',1,3);
    INSERT INTO tasks (account_id,item_id,description,status,priority,due_on,author,assignee,project_id) VALUES
      ('owner','${id(1)}','Body','in-progress','high','2028-02-29','owner','oru','${id(20)}'),
      ('owner','${id(2)}','Review notes','in-review',NULL,NULL,'oru','owner',NULL),
      ('other','${id(1)}','Private notes','completed',NULL,NULL,'oru',NULL,NULL);
    INSERT INTO task_runs (account_id,task_id,id,claim_revision,assignment_request_revision,
      phase,started_at,updated_at,expires_at,finished_at,outcome,summary,reason,deployment_url) VALUES
      ('owner','${id(1)}','${id(31)}','private-claim','private-assignment',
        'deployment',4,5,10,NULL,NULL,'Running',NULL,'https://example.org/deploy'),
      ('owner','${id(2)}','${id(32)}','private-claim',NULL,
        'finished',1,3,NULL,3,'published','Done',NULL,'https://example.org/review'),
      ('other','${id(1)}','${id(33)}','private-claim',NULL,
        'finished',1,3,NULL,3,'deployed','Private summary',NULL,NULL);
    INSERT INTO task_changes (account_id,version) VALUES ('owner',4),('other',8);
  `);
  const source = await taskIndex(db, "owner");
  const current = await page();
  expect(current.projectsComplete).toBe(true);
  expect(current.changes[0]).toMatchObject({
    value: {
      project: {
        createdAt: 1,
        repositoryUrl: "git@example.org:private-repository",
        baseBranch: "main",
        description: "",
      },
    },
  });
  expect(current.tasksVersion).toBe(source.version);
  expect(current.changes.slice(1)).toEqual(
    source.tasks.map(({ id, title, updatedAt, tagIds, ...task }) => ({
      kind: "item",
      id,
      value: { kind: "task", id, title, updatedAt, tagIds, task },
    })),
  );
  const raw = await request(itemChangesApi, {
    headers: { ...headers, [itemsFormatHeader]: itemsFormat },
  });
  expect(await raw.json()).toEqual(current);
  const v4 = await pageReader(request, {
    ...headers,
    [itemsFormatHeader]: "4",
  })();
  expect(v4).not.toHaveProperty("projectsComplete");
  expect(v4.changes[0]).not.toHaveProperty("value.project");
  expect(v4.changes.slice(1)).toEqual(current.changes.slice(1));
  expect(v4.tasksVersion).toBe(source.version);
  for (const format of ["2", "3"]) {
    const old = await pageReader(request, {
      ...headers,
      [itemsFormatHeader]: format,
    })();
    expect(old).not.toHaveProperty("tasksVersion");
    expect(old.changes[1]).not.toHaveProperty("value.task");
    expect(old.changes[2]).not.toHaveProperty("value.task");
  }
  sqlite.exec(`
    UPDATE task_runs SET phase='finished', finished_at=10, expires_at=NULL, outcome='deployed'
      WHERE account_id='owner' AND task_id='${id(1)}';
    UPDATE task_changes SET version=5 WHERE account_id='owner';
  `);
  expect(await page(current.version)).toMatchObject({
    tasksVersion: 5,
    changes: [
      {
        id: id(1),
        value: {
          task: { latestRun: { phase: "finished", outcome: "deployed" } },
        },
      },
    ],
  });
});

it("isolates malformed task data and missing publications from the shared feed", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other',1,'1');
    INSERT INTO task_projects (id,account_id,name,repository_url,base_branch,created_at)
      VALUES ('${id(20)}','other','Private project','private','main',1);
    INSERT INTO items VALUES ('owner','${id(1)}','task','Track','${id(11)}',1,1),
      ('owner','${id(2)}','file','File','${id(12)}',1,1);
  `);
  const missing = await page();
  expect(missing.tasksVersion).toBeNull();
  expect(missing.changes[0]).not.toHaveProperty("value.task");
  sqlite.exec(`
    INSERT INTO tasks (account_id,item_id,description) VALUES ('owner','${id(1)}','Body');
    INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at)
      VALUES ('owner','${id(1)}','${id(21)}','private','setup',1,2);
  `);
  expect((await page()).tasksVersion).toBe(0);
  for (const update of [
    "UPDATE items SET revision='old' WHERE kind='task'",
    "UPDATE tasks SET priority='unknown'",
    "UPDATE tasks SET due_on='2027-02-29'",
    `UPDATE tasks SET description=hex(zeroblob(${itemPageBytes}))`,
    "UPDATE task_runs SET phase='bad'",
    "UPDATE task_runs SET deployment_url='file:///secret'",
    "UPDATE task_runs SET summary=zeroblob(9)",
  ]) {
    sqlite.exec("SAVEPOINT malformed");
    sqlite.exec(update);
    const invalid = await page();
    expect(invalid.tasksVersion).toBeNull();
    expect(invalid.changes).toHaveLength(2);
    expect(invalid.changes).toContainEqual(missing.changes[0]);
    sqlite.exec("ROLLBACK TO malformed; RELEASE malformed");
  }
  sqlite.run("UPDATE tasks SET project_id = ?", [id(20)]);
  expect((await page()).changes).toContainEqual(
    expect.objectContaining({
      id: id(1),
      value: expect.objectContaining({
        task: expect.objectContaining({ projectId: null }),
      }),
    }),
  );
  sqlite.exec("UPDATE tasks SET project_id = NULL");
  for (const field of [
    "updated_at='invalid'",
    `title=hex(zeroblob(${itemPageBytes}))`,
  ]) {
    sqlite.exec("SAVEPOINT malformed");
    sqlite.exec(`UPDATE items SET ${field} WHERE kind='task'`);
    const invalid = await page();
    expect(invalid.tasksVersion).toBeNull();
    expect(invalid.changes).toContainEqual({
      kind: "item",
      id: id(1),
      value: null,
    });
    expect(invalid.changes).toContainEqual(missing.changes[1]);
    sqlite.exec("ROLLBACK TO malformed; RELEASE malformed");
  }
  sqlite.exec(
    `INSERT INTO tasks (account_id,item_id) VALUES ('owner','${id(2)}')`,
  );
  expect((await page()).tasksVersion).toBeNull();
  sqlite.exec(`
    DELETE FROM tasks WHERE item_id='${id(2)}';
    DELETE FROM item_changes WHERE id='${id(1)}';
  `);
  expect((await page()).tasksVersion).toBeNull();
  sqlite.exec(`
    DELETE FROM items WHERE id='${id(1)}';
    INSERT INTO items VALUES ('owner','old-id','task','Old','${id(11)}',1,1);
    INSERT INTO tasks (account_id,item_id) VALUES ('owner','old-id');
  `);
  const old = await page();
  expect(old.tasksVersion).toBeNull();
  expect(await page(old.version)).toMatchObject({
    tasksVersion: null,
    changes: [],
  });
});

it("keeps complete descriptions and run summaries together across byte-limited pages", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  const insert = sqlite.query(
    "INSERT INTO items VALUES ('owner',?,'task','Task',?,1,1)",
  );
  const task = sqlite.query(
    "INSERT INTO tasks (account_id,item_id,description) VALUES ('owner',?,?)",
  );
  const run =
    sqlite.query(`INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at,summary,reason)
    VALUES ('owner',?,?,'private','checks',1,2,?,?)`);
  const summary = "界".repeat(2_000);
  const description = "界".repeat(taskDescriptionLimit);
  for (let n = 1; n <= 7; n++) {
    insert.run(id(n), id(n + 10));
    task.run(id(n), description);
    run.run(id(n), id(n + 20), summary, summary);
  }
  let after = 0;
  for (let n = 0; n < 4; n++) {
    const next = await page(after);
    expect(next.version).toBeGreaterThan(after);
    expect(next.tasksVersion).toBe(n === 3 ? 0 : undefined);
    expect(next.more).toBe(n !== 3);
    expect(next.changes).toHaveLength(n === 3 ? 1 : 2);
    next.changes.forEach((change, offset) => {
      expect(change).toMatchObject({
        id: id(2 * n + offset + 1),
        value: {
          task: { description, latestRun: { summary, reason: summary } },
        },
      });
    });
    after = next.version;
  }
});

it("publishes the same account's Files metadata and version only to current clients", async () => {
  using sqlite = new Database(":memory:");
  const { page, legacy, db, request, headers } = await setup(sqlite);
  const { tag } = (await createTag(db, "owner", "Review"))!;
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO items VALUES
      ('owner','${id(1)}','file','Photo','${id(11)}',12,13),
      ('owner','${id(2)}','file','Draft','${id(12)}',11,15),
      ('other','${id(2)}','file','Private','${id(13)}',11,18);
    INSERT INTO files VALUES
      ('owner','${id(1)}','image/png',50,'image/png',NULL),
      ('owner','${id(2)}','text/markdown',20,NULL,'private-document-key'),
      ('other','${id(2)}','application/pdf',60,'application/pdf',NULL);
    INSERT INTO item_tags VALUES ('owner','${id(2)}','${tag.id}');
    UPDATE file_changes SET version = 5 WHERE account_id = 'owner';
    INSERT INTO file_changes (account_id, version) VALUES ('other', 19);
  `);
  const index = await fileIndex(db, "owner");
  const modern = await page();
  expect(modern.filesVersion).toBe(index.version);
  const { tasksVersion, projectsComplete, ...filesPage } = modern;
  expect(projectsComplete).toBe(true);
  expect(tasksVersion).toBe(1);
  expect(
    await pageReader(request, { ...headers, [itemsFormatHeader]: "3" })(),
  ).toEqual(filesPage);
  expect(modern.changes.slice(1)).toEqual(
    index.files.map(({ id, name, updatedAt, tagIds, ...file }) => ({
      kind: "item",
      id,
      value: { id, kind: "file", title: name, updatedAt, tagIds, file },
    })),
  );
  // Check raw JSON too. Decoding the page would strip extra properties.
  const response = await request(itemChangesApi, {
    headers: { ...headers, [itemsFormatHeader]: itemsFormat },
  });
  expect(await response.json()).toEqual(modern);
  const v2 = await pageReader(request, {
    ...headers,
    [itemsFormatHeader]: "2",
  })();
  expect(v2).not.toHaveProperty("filesVersion");
  expect(v2.changes).toEqual([
    modern.changes[0],
    ...index.files.map(({ id, name, updatedAt, tagIds }) => ({
      kind: "item",
      id,
      value: { id, kind: "file", title: name, updatedAt, tagIds },
    })),
  ]);
  expect(await legacy()).toEqual({
    ...v2,
    changes: [{ kind: "tag", id: tag.id, value: tag }, ...v2.changes],
  });
  // A no-op rename advances the Files counter without moving an item key.
  await renameTag(db, "owner", tag.id, tag.name);
  expect(await page(modern.version)).toEqual({
    version: modern.version,
    more: false,
    changes: [],
    filesVersion: 6,
    tasksVersion: 2,
  });
  sqlite.exec(`
    UPDATE items SET revision = '${id(22)}' WHERE account_id = 'owner' AND id = '${id(2)}';
    UPDATE file_changes SET version = 7 WHERE account_id = 'owner';
  `);
  expect(await page(modern.version)).toMatchObject({
    filesVersion: 7,
    changes: [
      { id: id(2), value: { file: { revision: id(22), authored: true } } },
    ],
  });
});

it("falls back for malformed, missing or untracked Files rows without losing other items", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO items VALUES
      ('owner','${id(1)}','task','Public','r',1,1),
      ('owner','${id(2)}','file','Report','${id(12)}',1,1);
  `);
  const missing = await page();
  expect(missing.filesVersion).toBeNull();
  expect(missing.changes[1]).not.toHaveProperty("value.file");
  sqlite.exec(
    `INSERT INTO files VALUES ('owner','${id(2)}','application/pdf',14,'application/pdf',NULL)`,
  );
  const valid = await page();
  expect(valid.filesVersion).toBe(0);
  expect(valid.changes[1]).toMatchObject({
    value: { file: { previewType: "application/pdf" } },
  });
  for (const update of [
    "UPDATE items SET revision = 'old' WHERE kind = 'file'",
    "UPDATE files SET size = -1",
    `UPDATE files SET media_type = hex(zeroblob(${itemPageBytes}))`,
    "UPDATE files SET preview_type = 'text/html'",
    "UPDATE items SET created_at = 'bad' WHERE kind = 'file'",
  ]) {
    sqlite.exec("SAVEPOINT malformed");
    sqlite.exec(update);
    const invalid = await page();
    expect(invalid.filesVersion).toBeNull();
    expect(invalid.changes).toEqual(missing.changes);
    sqlite.exec("ROLLBACK TO malformed; RELEASE malformed");
  }
  sqlite.exec(
    "INSERT INTO file_changes (account_id, version) VALUES ('owner', -1)",
  );
  expect((await page()).filesVersion).toBeNull();
  sqlite.exec("DELETE FROM file_changes");
  sqlite.exec(
    `INSERT INTO files VALUES ('owner','${id(1)}','text/plain',0,NULL,NULL)`,
  );
  expect((await page()).filesVersion).toBeNull();
  sqlite.exec(`
    DELETE FROM files WHERE item_id = '${id(1)}';
    DELETE FROM item_changes WHERE id = '${id(2)}';
  `);
  expect((await page()).filesVersion).toBeNull();
  sqlite.exec(`
    DELETE FROM items WHERE id = '${id(2)}';
    INSERT INTO items VALUES ('owner','old-id','file','Old','${id(13)}',1,1);
    INSERT INTO files VALUES ('owner','old-id','text/plain',0,NULL,NULL);
  `);
  const old = await page();
  expect(old.filesVersion).toBeNull();
  expect(await page(old.version)).toMatchObject({
    filesVersion: null,
    changes: [],
  });
});

it("rechecks Links parity on changes, including after a previously complete snapshot", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  const key = id(1);
  sqlite.run(
    "INSERT INTO links VALUES (?, 'owner', 'https://example.org/', 20)",
    [key],
  );
  const initial = await page();
  expect(initial.linksComplete).toBe(true);
  expect(await page(initial.version)).toEqual({
    version: initial.version,
    changes: [],
    more: false,
  });

  sqlite.run(
    "UPDATE items SET title = 'https://wrong.example.org' WHERE id = ?",
    [key],
  );
  const mismatch = await page(initial.version);
  expect(mismatch.linksComplete).toBe(false);
  expect(mismatch.changes).toMatchObject([
    { kind: "item", id: key, value: { kind: "link", savedAt: 20 } },
  ]);
  expect((await page(mismatch.version)).linksComplete).toBeUndefined();

  sqlite.run(
    "UPDATE links SET url = 'https://example.org/path/' WHERE id = ?",
    [key],
  );
  const repaired = await page(mismatch.version);
  expect(repaired.linksComplete).toBe(true);
  expect(repaired.changes).toMatchObject([
    {
      value: { kind: "link", title: "https://example.org/path/", savedAt: 20 },
    },
  ]);
  expect(repaired.changes[0]).not.toMatchObject({ value: { updatedAt: 20 } });

  sqlite.run("UPDATE items SET created_at = 21, updated_at = 22 WHERE id = ?", [
    key,
  ]);
  const wrongTime = await page(repaired.version);
  expect(wrongTime.linksComplete).toBe(false);
  sqlite.run("DELETE FROM items WHERE id = ?", [key]);
  const missing = await page(wrongTime.version);
  expect(missing.linksComplete).toBe(false);
  expect(missing.changes).toEqual([{ kind: "item", id: key, value: null }]);
});

it("rejects extra, foreign, malformed or untracked link projections without disclosing link details", async () => {
  using sqlite = new Database(":memory:");
  const { page, db } = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO links VALUES ('${id(1)}', 'other', 'https://private.example.net', 1);
    INSERT INTO items VALUES ('owner','${id(0)}','task','Task','r',1,1);
  `);
  const before = await page();
  expect(before.linksComplete).toBe(true);
  sqlite.exec(`
    INSERT INTO items VALUES ('owner','${id(1)}','link','https://private.example.net','r',1,1);
    INSERT INTO item_relations VALUES ('owner','${id(0)}','${id(1)}');
  `);
  expect(await page(before.version)).toEqual({
    version: before.version,
    more: false,
    changes: [],
    linksComplete: false,
  });
  expect((await page()).changes).toEqual(before.changes);
  expect((await readItemPage(db, "other", 0)).linksComplete).toBe(true);
  sqlite.exec("DELETE FROM items WHERE account_id='owner'");
  expect((await page()).linksComplete).toBe(true);

  sqlite.exec(
    `INSERT INTO items VALUES ('owner','${id(2)}','link','https://extra.example.org','r',1,1)`,
  );
  expect((await page()).linksComplete).toBe(false);
  sqlite.exec(`
    DELETE FROM items WHERE account_id='owner';
    INSERT INTO links VALUES ('legacy','owner','https://legacy.example.org',1);
    INSERT INTO items VALUES ('owner','legacy','link','https://legacy.example.org','r',1,1);
  `);
  expect((await page()).linksComplete).toBe(false);
  sqlite.exec(`
    DELETE FROM links WHERE owner_id='owner';
    INSERT INTO links VALUES ('${id(3)}','owner','https://fraction.example.org',1.25);
  `);
  const invalid = await page();
  expect(invalid.linksComplete).toBe(false);
  expect(invalid.changes.at(-1)).toMatchObject({
    kind: "item",
    id: id(3),
    value: { kind: "link" },
  });
  expect(invalid.changes.at(-1)).not.toHaveProperty("value.savedAt");
  sqlite.exec("DELETE FROM links WHERE owner_id='owner'");
  const deleted = await page(invalid.version);
  expect(deleted.linksComplete).toBe(true);
  expect(deleted.changes).toEqual([{ kind: "item", id: id(3), value: null }]);
  sqlite.exec(`
    INSERT INTO links VALUES ('${id(4)}','owner','https://untracked.example.org',4);
    DELETE FROM item_changes WHERE account_id='owner' AND id='${id(4)}';
  `);
  expect((await page()).linksComplete).toBe(false);
});

it("pages task dependencies in source order separately from Related and other accounts", async () => {
  using sqlite = new Database(":memory:");
  const { page, db } = await setup(sqlite);
  sqlite.run(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1')",
  );
  const sourceId = id(2);
  const targetId = id(1);
  for (const accountId of ["owner", "other"]) {
    for (const key of [sourceId, targetId])
      await createTask(
        db,
        { accountId, kind: "owner" },
        { id: key, title: "Plan" },
        1,
      );
  }
  const edge = { kind: "dependency", sourceId, targetId };
  const related = { kind: "related", firstId: targetId, secondId: sourceId };
  const other = await readItemPage(db, "other", 0);
  expect(await setTaskDependency(db, "other", sourceId, targetId, true)).toBe(
    true,
  );
  const insert = sqlite.query(
    "INSERT INTO items VALUES ('owner', ?, 'file', 'Notes', 'r', 1, 1)",
  );
  for (let i = 3; i < itemPageRecords; i++) insert.run(id(i));
  expect(await setItemRelation(db, "owner", sourceId, targetId, true)).toBe(
    true,
  );
  expect(await setTaskDependency(db, "owner", sourceId, targetId, true)).toBe(
    true,
  );
  const first = await page();
  expect(first.more).toBe(true);
  expect(first.changes.at(-1)).toEqual({ ...related, linked: true });
  const linked = await page(first.version);
  expect(linked.more).toBe(false);
  expect(linked.changes).toEqual([{ ...edge, linked: true }]);
  expect(await setTaskDependency(db, "owner", sourceId, targetId, false)).toBe(
    true,
  );
  const removed = await page(linked.version);
  expect(removed.changes).toEqual([{ ...edge, linked: false }]);
  expect((await readItemPage(db, "other", other.version)).changes).toEqual([
    { ...edge, linked: true },
  ]);
  expect(await setTaskDependency(db, "owner", sourceId, targetId, true)).toBe(
    true,
  );
  const restored = await page(removed.version);
  expect(restored.changes).toEqual([{ ...edge, linked: true }]);
  sqlite.run("DELETE FROM items WHERE account_id = 'owner' AND id = ?", [
    targetId,
  ]);
  expect((await page(restored.version)).changes).toEqual(
    expect.arrayContaining([
      { ...edge, linked: false },
      { ...related, linked: false },
      { kind: "item", id: targetId, value: null },
    ]),
  );
});

it("bounds pages by record count and UTF-8 bytes while edits move keys past the cursor", async () => {
  using sqlite = new Database(":memory:");
  const { page } = await setup(sqlite);
  const insert =
    sqlite.query(`INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
    VALUES ('owner', ?, 'file', ?, '${id(999)}', 1, 10)`);
  for (let i = 0; i < itemPageRecords; i++) insert.run(id(i), "Small");
  const large = "界".repeat(250);
  for (let i = itemPageRecords; i < itemPageRecords * 2; i++)
    insert.run(id(i), large);
  sqlite.exec(
    `INSERT INTO files SELECT account_id, id, 'image/png', 12, 'image/png', NULL FROM items WHERE kind = 'file'`,
  );
  const first = await page();
  expect(first.changes).toHaveLength(itemPageRecords);
  expect(first.more).toBe(true);
  expect(first.linksComplete).toBeUndefined();
  expect(first.filesVersion).toBeUndefined();
  sqlite.run("UPDATE items SET title = 'Changed' WHERE id = ?", [id(0)]);
  sqlite.run("DELETE FROM items WHERE id = ?", [id(1)]);
  sqlite.run("UPDATE items SET title = 'Moved' WHERE id = ?", [
    id(itemPageRecords),
  ]);
  const second = await page(first.version);
  expect(second.changes.length).toBeLessThan(itemPageRecords);
  expect(second.version).toBeGreaterThan(first.version);
  expect(second.more).toBe(true);
  expect(second.linksComplete).toBeUndefined();
  expect(second.filesVersion).toBeUndefined();
  const third = await page(second.version);
  expect(third.more).toBe(false);
  expect(third.linksComplete).toBe(true);
  expect(third.filesVersion).toBe(0);
  expect(third.version).toBeGreaterThan(second.version);
  const rest = [...second.changes, ...third.changes];
  expect(rest).toHaveLength(itemPageRecords + 2);
  expect(rest.slice(-3)).toMatchObject([
    { id: id(0), value: { title: "Changed" } },
    { id: id(1), value: null },
    { id: id(itemPageRecords), value: { title: "Moved" } },
  ]);
});
