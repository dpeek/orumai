import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { itemPageRecords } from "../item-sync-contract.ts";
import { replicaProbeIndependent } from "../replica-release-proof.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { probeItemFeed } from "./replica-release-probe.ts";

const setup = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  for (const file of migrations)
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1');
  `);
  return testD1Database(sqlite);
};

const healthy = {
  items: true,
  projects: true,
  tasks: true,
  files: true,
  links: true,
  tags: true,
  contacts: true,
  relationships: true,
  dependencies: true,
};

const addTask = (sqlite: Database, id: string) => {
  sqlite.run("INSERT INTO items VALUES ('owner', ?, 'task', 'Task', ?, 1, 1)", [
    id,
    crypto.randomUUID(),
  ]);
  sqlite.run("INSERT INTO tasks (account_id, item_id) VALUES ('owner', ?)", [
    id,
  ]);
};

it("reads every current-format page from D1 without writing or exposing account data", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const project = crypto.randomUUID();
  const task = crypto.randomUUID();
  const file = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO task_projects VALUES
      ('${project}','owner','Owned','https://example.net/repo','main',1,'Plan'),
      ('old-id','other','Private','git@example.net:repo','main',1,'Private notes');
    INSERT INTO items VALUES
      ('owner','${task}','task','Track','${crypto.randomUUID()}',1,1),
      ('owner','${file}','file','Notes','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id,description,project_id)
      VALUES ('owner','${task}','Task notes','${project}');
    INSERT INTO files VALUES ('owner','${file}','text/plain',14,NULL,NULL);
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','https://example.net/',41);
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','broken-url',42);
  `);
  const tag = sqlite.query("INSERT INTO tags VALUES ('owner',?,?,?)");
  for (let n = 0; n < itemPageRecords; n++)
    tag.run(crypto.randomUUID(), "Tag " + n, "tag " + n);
  // D1 coverage can be complete even when a first-page URL cannot be rendered.
  expect(await probeItemFeed(db, "owner")).toEqual({
    ...healthy,
    links: false,
  });
  sqlite.exec("DELETE FROM links WHERE url='broken-url'");
  sqlite.exec("PRAGMA query_only = ON");
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);
  expect(await probeItemFeed(db, "other")).toEqual({
    ...healthy,
    projects: false,
  });
});

it("fails closed on broken reads and reports incomplete projections separately", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);
  expect((await probeItemFeed(db, "missing")).items).toBe(false);
  for (const [kind, key] of [
    ["project", "projects"],
    ["file", "files"],
    ["task", "tasks"],
    ["link", "links"],
    ["tag", "tags"],
  ] as const) {
    sqlite.exec(`SAVEPOINT orphan;
      INSERT INTO items VALUES ('owner','${crypto.randomUUID()}','${kind}','Orphan','r',1,1)`);
    expect(await probeItemFeed(db, "owner")).toMatchObject({
      items: true,
      [key]: false,
    });
    sqlite.exec("ROLLBACK TO orphan; RELEASE orphan");
  }
  sqlite.exec("DROP TABLE workspace_item_changes");
  expect(
    Object.values(await probeItemFeed(db, "owner")).every((flag) => !flag),
  ).toBe(true);
});

it("checks live links and directed dependencies against initial source records", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const [first, second, deleted] = Array.from({ length: 3 }, () =>
    crypto.randomUUID(),
  ).sort() as [string, string, string];
  for (const id of [first, second, deleted]) addTask(sqlite, id);
  sqlite.exec(`
    INSERT INTO item_relations VALUES ('owner', '${first}', '${second}'), ('owner', '${first}', '${deleted}');
    INSERT INTO item_edges VALUES ('owner', 'dependency', '${first}', '${second}'),
      ('owner', 'dependency', '${first}', '${deleted}');
    INSERT INTO items VALUES ('owner','${crypto.randomUUID()}','mail-conversation','Private mail','r',1,1);
    INSERT INTO item_relations SELECT 'owner', min('${first}', id), max('${first}', id)
      FROM items WHERE kind = 'mail-conversation';
    DELETE FROM items WHERE id = '${deleted}';
  `);
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);

  // Keep the legacy source intact and reverse the edge only in the feed.
  sqlite.exec(`SAVEPOINT reverse;
    DELETE FROM workspace_item_edges WHERE source_id = '${first}';
    INSERT INTO workspace_item_edges SELECT workspace_id, 'dependency', '${second}', '${first}'
      FROM account_initial_workspaces WHERE account_id = 'owner';
    INSERT INTO workspace_item_changes SELECT workspace_id, 'dependency', '${second}', '${first}',
      (SELECT max(version) + 1 FROM workspace_item_changes)
      FROM account_initial_workspaces WHERE account_id = 'owner';`);
  expect(await probeItemFeed(db, "owner")).toEqual({
    ...healthy,
    dependencies: false,
  });
  sqlite.exec("ROLLBACK TO reverse; RELEASE reverse");

  sqlite.run(
    "DELETE FROM workspace_item_changes WHERE resource = 'related' AND second_id = ?",
    [second],
  );
  expect(await probeItemFeed(db, "owner")).toEqual({
    ...healthy,
    relationships: false,
  });

  sqlite.exec(`
    DELETE FROM item_relations WHERE first_id = '${first}' AND second_id = '${second}';
    PRAGMA foreign_keys = OFF;
    INSERT INTO item_relations VALUES ('owner', '${first}', '${deleted}');
  `);
  // A live row with a missing endpoint is different from its old tombstone.
  expect(await probeItemFeed(db, "owner")).toEqual({
    ...healthy,
    relationships: false,
  });
});

it("discards an in-flight comparison when publications advance", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  for (const id of [first, second]) addTask(sqlite, id);
  const pair = [first, second].sort();
  sqlite.run("INSERT INTO item_relations VALUES ('owner', ?, ?)", pair);
  for (let n = 0; n < itemPageRecords; n++)
    sqlite.run("INSERT INTO tags VALUES ('owner', ?, ?, ?)", [
      crypto.randomUUID(),
      "Tag " + n,
      "tag " + n,
    ]);
  const batch = db.batch.bind(db);
  let comparisons = 0;
  vi.spyOn(db, "batch").mockImplementation(async (statements) => {
    if (++comparisons === 1) {
      sqlite.run(
        "DELETE FROM item_relations WHERE account_id = 'owner' AND first_id = ? AND second_id = ?",
        pair,
      );
    }
    return batch(statements);
  });
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);
  expect(comparisons).toBe(2);
});

it("fails a selected workspace if the grant is revoked before the comparison completes", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const workspace = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Shared', 'other')",
    [workspace],
  );
  sqlite.run(
    "INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at) VALUES (?, 'owner', 'accepted-fixture', 1)",
    [workspace],
  );
  sqlite.run(
    "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, 'owner')",
    [workspace],
  );
  const batch = db.batch.bind(db);
  vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
    const result = await batch(statements);
    sqlite.run(
      "DELETE FROM team_memberships WHERE team_id = ? AND account_id = 'owner'",
      [workspace],
    );
    return result;
  });
  const revoked = await probeItemFeed(db, "owner", replicaProbeIndependent);
  expect(Object.values(revoked).every((flag) => flag === false)).toBe(true);
  expect(await probeItemFeed(db, "owner", replicaProbeIndependent)).toEqual(
    healthy,
  );
});
