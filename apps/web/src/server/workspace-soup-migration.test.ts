import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  auditSoup,
  auditWorkspaceSnapshot,
} from "../../../../scripts/audit-soup.ts";
import { workspaceAuditHasGaps } from "../../../../scripts/audit-soup-workspaces.ts";
import {
  seedSoupWorkspaceFixture,
  soupFixture as fixture,
  upgradeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { itemKinds } from "../items-contract.ts";
import { directoryItemsFormat } from "../item-sync-contract.ts";
import {
  dependencyStatements,
  listItemRelations,
  setItemRelation,
  setTaskDependency,
} from "./item-relations-store.ts";
import {
  probeItemScope,
  readItemPage,
  readProbeItemPage,
} from "./item-sync.ts";
import {
  createTag,
  removeTag,
  renameTag,
  setWorkspaceItemTags,
} from "./items-store.ts";
import { workspaceSoup } from "./soup-scope.ts";
import { probeItemFeed } from "./replica-release-probe.ts";

const key = new Uint8Array(32).fill(29);

it("preserves populated Soup and publishes writes from the previous Worker in the same workspace", async () => {
  using sqlite = new Database(":memory:");
  await seedSoupWorkspaceFixture(sqlite);
  sqlite.exec("PRAGMA query_only = ON");
  const before = auditWorkspaceSnapshot(sqlite, key);
  const feedAudit = auditSoup(sqlite);
  sqlite.exec("PRAGMA query_only = OFF");
  const workspace = (account: string) =>
    sqlite
      .query<{ workspace_id: string }, [string]>(
        "SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?",
      )
      .get(account)!.workspace_id;
  await upgradeSoupWorkspaceFixture(sqlite, { beforeMirrorRetirement: true });
  sqlite.exec("PRAGMA recursive_triggers = ON; PRAGMA query_only = ON");
  const after = auditWorkspaceSnapshot(sqlite, key);
  expect(after).toEqual({ ...before, schemaDigest: after.schemaDigest });
  expect(workspaceAuditHasGaps(after)).toBe(false);
  expect(auditSoup(sqlite)).toEqual(feedAudit);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);

  const db = testD1Database(sqlite);
  expect(await probeItemFeed(db, fixture.owner)).toEqual({
    items: true,
    files: true,
    tasks: true,
    tags: true,
    links: true,
    projects: true,
    contacts: true,
    relationships: true,
    dependencies: true,
  });
  expect(await probeItemFeed(db, fixture.teammate)).toMatchObject({
    items: true,
    tasks: false,
    links: false,
  });
  expect(
    await probeItemFeed(db, fixture.owner, fixture.converted),
  ).toMatchObject({
    items: false,
  });
  expect(
    await probeItemFeed(db, fixture.teammate, fixture.converted),
  ).toMatchObject({
    items: true,
    tasks: true,
    links: true,
    relationships: true,
    dependencies: true,
  });
  sqlite.exec("PRAGMA query_only = OFF");
  const owned = await readItemPage(db, fixture.owner, 0);
  const teammate = await readItemPage(db, fixture.teammate, 0);
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  sqlite.transaction(() => {
    // The old Worker still inserts into the physical account-keyed tables.
    sqlite.run(
      `INSERT INTO items VALUES (?, ?, 'task', 'Previous Worker', ?, 4, 4)`,
      [fixture.owner, id, revision],
    );
    sqlite.run("INSERT INTO tasks (account_id, item_id) VALUES (?, ?)", [
      fixture.owner,
      id,
    ]);
    sqlite.run("INSERT INTO item_tags VALUES (?, ?, ?)", [
      fixture.owner,
      id,
      fixture.tag,
    ]);
    sqlite.run("INSERT INTO item_edges VALUES (?, 'dependency', ?, ?)", [
      fixture.owner,
      id,
      fixture.prerequisite,
    ]);
    sqlite.run(
      "UPDATE tasks SET description = 'Written by the previous Worker' WHERE account_id = ? AND item_id = ?",
      [fixture.owner, id],
    );
    sqlite.run(
      "UPDATE task_views SET deleted_receipt = NULL WHERE account_id = ? AND id = ?",
      [fixture.owner, fixture.hiddenView],
    );
  })();

  const changes = await readItemPage(db, fixture.owner, owned.version);
  expect(changes.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id,
        value: expect.objectContaining({
          title: "Previous Worker",
          tagIds: [fixture.tag],
          task: expect.objectContaining({
            description: "Written by the previous Worker",
            revision,
          }),
        }),
      }),
      expect.objectContaining({
        kind: "dependency",
        sourceId: id,
        targetId: fixture.prerequisite,
        linked: true,
      }),
      expect.objectContaining({
        id: fixture.hiddenView,
        value: expect.objectContaining({ kind: "view" }),
      }),
    ]),
  );
  expect(changes.version).toBeGreaterThan(owned.version);
  expect(await readItemPage(db, fixture.teammate, 0)).toEqual(teammate);
  const kinds = new Set<string>();
  for (const account of [fixture.owner, fixture.teammate]) {
    const scope = await probeItemScope(db, account);
    expect(scope?.workspaceId).toBe(workspace(account));
    const replay = await readProbeItemPage(db, account, scope!, 0);
    expect(replay).toEqual(
      await readItemPage(db, account, 0, directoryItemsFormat),
    );
    if (typeof replay === "string") throw new Error(replay);
    for (const change of replay.changes)
      if (change.kind === "item" && change.value) kinds.add(change.value.kind);
  }
  expect(kinds).toEqual(
    new Set(itemKinds.filter((kind) => kind !== "contact")),
  );
  expect(
    await listItemRelations(
      db,
      { workspaceId: workspace(fixture.owner) },
      fixture.hiddenView,
    ),
  ).toEqual([expect.objectContaining({ id: fixture.sharedTask })]);
  const written = auditWorkspaceSnapshot(sqlite, key);
  expect(workspaceAuditHasGaps(written)).toBe(false);
  for (const scope of written.initialWorkspaces)
    expect(scope.source).toEqual(scope.projected);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);

  sqlite.run(
    "UPDATE workspace_items SET title = 'Drift' WHERE workspace_id = ? AND id = ?",
    [workspace(fixture.owner), id],
  );
  expect(auditWorkspaceSnapshot(sqlite, key).issues.projectionDifferences).toBe(
    1,
  );
});

it("rolls back the migration when an account mapping is missing", async () => {
  using sqlite = new Database(":memory:");
  await seedSoupWorkspaceFixture(sqlite);
  sqlite.run("DELETE FROM account_initial_workspaces WHERE account_id = ?", [
    fixture.owner,
  ]);
  const items = sqlite
    .query("SELECT * FROM items ORDER BY account_id, id")
    .all();
  await expect(upgradeSoupWorkspaceFixture(sqlite)).rejects.toThrow("NOT NULL");
  expect(
    sqlite.query("SELECT * FROM items ORDER BY account_id, id").all(),
  ).toEqual(items);
  expect(sqlite.query("SELECT * FROM workspace_items").all()).toEqual([]);
  expect(
    sqlite
      .query("SELECT name FROM sqlite_schema WHERE name = 'workspace_tags'")
      .get(),
  ).toBeNull();
});

it("keeps IDs, tag names, relationships and clocks independent on a fresh database", async () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  for (const path of [...new Bun.Glob("*/migration.sql").scanSync(root)].sort())
    sqlite.exec(await Bun.file(root + path).text());
  const db = testD1Database(sqlite);
  const first = { workspaceId: crypto.randomUUID() };
  const second = { workspaceId: crypto.randomUUID() };
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'r')",
  );
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'First', 'owner'), (?, 'Second', 'owner')",
    [first.workspaceId, second.workspaceId],
  );
  const [a, b, c, elsewhere, revision] = Array.from({ length: 5 }, () =>
    crypto.randomUUID(),
  ) as [string, string, string, string, string];
  for (const [workspace, id, title] of [
    [first, a, "First A"],
    [first, b, "First B"],
    [first, c, "First C"],
    [second, a, "Second A"],
    [second, b, "Second B"],
    [second, elsewhere, "Second only"],
  ] as const) {
    sqlite.run(
      "INSERT INTO workspace_items VALUES (?, ?, 'task', ?, ?, 1, 1)",
      [workspace.workspaceId, id, title, revision],
    );
  }
  const clock = (workspace: typeof first) =>
    sqlite
      .query<{ version: number }, [string]>(
        "SELECT max(version) AS version FROM workspace_item_changes WHERE workspace_id = ?",
      )
      .get(workspace.workspaceId)!.version;

  const firstTag = (await createTag(db, first, "Launch"))!.tag;
  const secondTag = (await createTag(db, second, "launch"))!.tag;
  expect(firstTag.id).not.toBe(secondTag.id);
  const beforeRetry = clock(first);
  expect(await createTag(db, first, "LAUNCH")).toMatchObject({
    changed: false,
    tag: firstTag,
  });
  expect(clock(first)).toBe(beforeRetry);
  expect(
    await setWorkspaceItemTags(db, first.workspaceId, a, revision, [
      firstTag.id,
    ]),
  ).toBe(true);
  expect(await setItemRelation(db, first, b, a, true)).toBe(true);
  expect(await setTaskDependency(db, first, a, b, true)).toBe(true);
  expect(await setTaskDependency(db, first, b, c, true)).toBe(true);
  const firstVersion = clock(first);
  expect(
    await setWorkspaceItemTags(db, first.workspaceId, a, revision, [
      firstTag.id,
    ]),
  ).toBe(true);
  expect(
    await setWorkspaceItemTags(db, first.workspaceId, a, revision, [
      firstTag.id,
      secondTag.id,
    ]),
  ).toBe(false);
  expect(await setItemRelation(db, first, a, b, true)).toBe(false);
  expect(await setItemRelation(db, first, a, elsewhere, true)).toBeNull();
  expect(await setTaskDependency(db, first, a, b, true)).toBe(false);
  expect(await setTaskDependency(db, first, a, elsewhere, true)).toBeNull();
  expect(await setTaskDependency(db, first, c, a, true)).toBe("cycle");
  const [problem] = await db.batch(
    dependencyStatements(
      db,
      first.workspaceId,
      a,
      revision,
      JSON.stringify({ add: [c, elsewhere], remove: [b] }),
      false,
      workspaceSoup,
    ),
  );
  expect(problem!.results).toEqual([{ problem: "missing" }]);
  expect(clock(first)).toBe(firstVersion);
  expect(() =>
    sqlite.run("INSERT INTO workspace_item_tags VALUES (?, ?, ?)", [
      first.workspaceId,
      a,
      secondTag.id,
    ]),
  ).toThrow("FOREIGN KEY");
  const [low, high] = [a, elsewhere].sort();
  expect(() =>
    sqlite.run("INSERT INTO workspace_item_relations VALUES (?, ?, ?)", [
      first.workspaceId,
      low!,
      high!,
    ]),
  ).toThrow("FOREIGN KEY");
  expect(() =>
    sqlite.run(
      "INSERT INTO workspace_item_edges VALUES (?, 'dependency', ?, ?)",
      [first.workspaceId, a, elsewhere],
    ),
  ).toThrow("Dependencies require two tasks");

  expect(await setItemRelation(db, second, a, b, true)).toBe(true);
  expect(await setTaskDependency(db, second, b, a, true)).toBe(true);
  expect(
    await setWorkspaceItemTags(db, second.workspaceId, a, revision, [
      secondTag.id,
    ]),
  ).toBe(true);
  const secondVersion = clock(second);
  const firstScope = (await probeItemScope(db, "owner", first.workspaceId))!;
  const secondScope = (await probeItemScope(db, "owner", second.workspaceId))!;
  const firstPage = await readProbeItemPage(db, "owner", firstScope, 0);
  const secondPage = await readProbeItemPage(db, "owner", secondScope, 0);
  expect(firstPage).toMatchObject({
    changes: expect.arrayContaining([
      {
        kind: "related",
        firstId: [a, b].sort()[0],
        secondId: [a, b].sort()[1],
        linked: true,
      },
      { kind: "dependency", sourceId: a, targetId: b, linked: true },
    ]),
  });
  expect(secondPage).toMatchObject({
    changes: expect.arrayContaining([
      { kind: "dependency", sourceId: b, targetId: a, linked: true },
      expect.objectContaining({
        id: a,
        value: expect.objectContaining({ title: "Second A" }),
      }),
    ]),
  });
  await renameTag(db, first, firstTag.id, "Ship");
  await removeTag(db, first, firstTag.id);
  sqlite.run("DELETE FROM workspace_items WHERE workspace_id = ? AND id = ?", [
    first.workspaceId,
    a,
  ]);
  expect(clock(first)).toBeGreaterThan(firstVersion);
  expect(clock(second)).toBe(secondVersion);
  expect(
    await readProbeItemPage(db, "owner", firstScope, firstVersion),
  ).toMatchObject({
    changes: expect.arrayContaining([
      { kind: "item", id: a, value: null },
      { kind: "dependency", sourceId: a, targetId: b, linked: false },
    ]),
  });
  expect(
    await readProbeItemPage(db, "owner", secondScope, secondVersion),
  ).toMatchObject({
    version: secondVersion,
    changes: [],
  });
  expect(await listItemRelations(db, first, b)).toEqual([]);
  expect(await listItemRelations(db, second, b)).toEqual([
    { id: a, kind: "task", title: "Second A" },
  ]);
  expect(await readItemPage(db, "owner", 0)).toMatchObject({
    version: 0,
    changes: [],
  });
  expect(sqlite.query("SELECT count(*) AS count FROM accounts").get()).toEqual({
    count: 1,
  });
  expect(
    sqlite
      .query(
        `SELECT resource FROM workspace_item_changes
    WHERE workspace_id = ? AND (id = ? OR second_id = ?) ORDER BY resource`,
      )
      .all(first.workspaceId, a, a),
  ).toEqual([
    { resource: "dependency" },
    { resource: "item" },
    { resource: "related" },
  ]);
  sqlite.transaction(() => {
    sqlite.run("DELETE FROM workspace_items WHERE workspace_id = ?", [
      first.workspaceId,
    ]);
    sqlite.run("DELETE FROM teams WHERE id = ?", [first.workspaceId]);
  })();
  expect(
    sqlite
      .query("SELECT 1 FROM workspace_item_changes WHERE workspace_id = ?")
      .get(first.workspaceId),
  ).toBeNull();
  expect(clock(second)).toBe(secondVersion);
  expect(await listItemRelations(db, second, b)).toEqual([
    { id: a, kind: "task", title: "Second A" },
  ]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});
