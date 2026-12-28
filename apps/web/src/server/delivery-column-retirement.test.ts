import { readMigrationRecords } from "@alchemy.run/sql/Migrations";
import { splitSqliteStatements } from "@alchemy.run/sql/SqlFile";
import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  deliveryColumnsMigration,
  retireDeliveryColumns,
} from "../../../../scripts/fixtures/retire-delivery-columns.ts";
import { fileNameHeader, filesApi, StoredFile } from "../files-contract.ts";
import {
  itemChangesApi,
  itemCursor,
  ItemPage,
  ItemSources,
  itemSourcesApi,
  itemsAccountHeader,
  itemsFormat,
  itemsFormatHeader,
  workspaceItemsFormat,
  type ItemSource,
} from "../item-sync-contract.ts";
import { taskViewsApi } from "../task-views-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { setItemRelation } from "./item-relations-store.ts";
import { readItemPage } from "./item-sync.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const counterTables = ["task_changes", "file_changes"] as const;
const columns = (db: Database, table: string) =>
  db
    .query(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)
    .values();
const expectIntegrity = (db: Database) => {
  expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
};

it("keeps the staged file out of Alchemy discovery and drops both columns on a fresh database", async () => {
  using db = new Database(":memory:");
  // This is the D1 migration directory passed to Alchemy in alchemy.run.ts.
  const directory = fileURLToPath(new URL("../../drizzle/", import.meta.url));
  const history = await Effect.runPromise(
    readMigrationRecords(directory).pipe(Effect.provide(BunServices.layer)),
  );
  const stagedSql = await Bun.file(deliveryColumnsMigration).text();
  expect(history.some(({ sql }) => sql === stagedSql)).toBe(false);
  for (const { sql } of history) db.exec(sql);

  for (const table of counterTables)
    expect(columns(db, table)).toEqual([
      ["account_id"],
      ["version"],
      ["projected_version"],
    ]);
  retireDeliveryColumns(db);
  for (const table of counterTables)
    expect(columns(db, table)).toEqual([["account_id"], ["version"]]);
  expectIntegrity(db);
});

it("rolls back both drops when the second statement fails in a D1 batch", async () => {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      compatibilityDate: "2026-11-01",
      telemetry: { enabled: false },
      modules: [
        { path: "worker.js", type: "ESModule", contents: "export default {}" },
      ],
      d1Databases: { DB: "delivery-column-retirement" },
    }),
  );
  try {
    const db = await runtime.getD1Database("DB");
    await db.batch(
      counterTables.map((table) =>
        db.prepare(
          `CREATE TABLE ${table} (account_id TEXT PRIMARY KEY, version INTEGER NOT NULL, projected_version INTEGER NOT NULL DEFAULT 0)`,
        ),
      ),
    );
    await db
      .prepare(
        "CREATE INDEX block_file_drop ON file_changes (projected_version)",
      )
      .run();
    const statements = splitSqliteStatements(
      await Bun.file(deliveryColumnsMigration).text(),
    );
    expect(statements).toHaveLength(2);
    const drop = () => db.batch(statements.map((sql) => db.prepare(sql)));
    const readColumns = (table: string) =>
      db
        .prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)
        .raw();

    await expect(drop()).rejects.toThrow("block_file_drop");
    for (const table of counterTables)
      expect(await readColumns(table)).toEqual([
        ["account_id"],
        ["version"],
        ["projected_version"],
      ]);

    await db.prepare("DROP INDEX block_file_drop").run();
    await drop();
    for (const table of counterTables)
      expect(await readColumns(table)).toEqual([["account_id"], ["version"]]);
  } finally {
    await runtime.dispose();
  }
});

it("preserves populated records and replays Tasks, Files and Related from pre-drop cursors", async () => {
  using db = new Database(":memory:");
  const { call, cookies, env, origin, request, signIn } = await setupWorker(
    db,
    {
      FILE_UPLOADS: {
        put: async (_key: string, bytes: ArrayBuffer) => ({
          size: bytes.byteLength,
        }),
      } as unknown as WorkerEnv["FILE_UPLOADS"],
    },
  );
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [itemsAccountHeader]: "owner",
  };
  const addTask = async (id: string, title: string) =>
    expect((await call(tasksApi, { id, title }, cookie)).status).toBe(201);
  const addFile = async (name: string) => {
    const response = await request(filesApi, {
      method: "POST",
      headers: {
        ...headers,
        [fileNameHeader]: name,
        "content-type": "text/plain",
      },
      body: "fixture",
    });
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(StoredFile)(await response.json());
  };
  const writeView = async (
    id: string,
    _tag: "Create" | "Delete" | "Restore",
    receipt?: string,
  ) =>
    expect(
      (await call(taskViewsApi, { id, _tag, receipt }, cookie)).status,
    ).toBe(200);
  const page = async (after = 0, source?: ItemSource) => {
    const response = await request(
      `${itemChangesApi}?after=${source ? itemCursor(source, after) : after}`,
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

  const task = crypto.randomUUID();
  const view = crypto.randomUUID();
  const hidden = crypto.randomUUID();
  const independent = crypto.randomUUID();
  const hiddenReceipt = crypto.randomUUID();
  await addTask(task, "Existing task");
  const existingFile = await addFile("existing.txt");
  await writeView(view, "Create");
  await writeView(hidden, "Create");
  await writeView(hidden, "Delete", hiddenReceipt);
  expect(await setItemRelation(env.DB, "owner", view, task, true)).toBe(true);
  const [firstId, secondId] = [task, view].sort();
  const related = { kind: "related", firstId, secondId };

  db.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('peer', 1, 'r');
    INSERT INTO teams (id, name, owner_id) VALUES ('${independent}', 'Independent', 'owner');
    INSERT INTO items VALUES ('peer', '${task}', 'task', 'Peer task', 'r', 1, 1);
    INSERT INTO tasks (account_id, item_id) VALUES ('peer', '${task}');
    INSERT INTO workspace_items VALUES ('${independent}', '${task}', 'task', 'Independent task', 'r', 1, 1);
    INSERT INTO workspace_tasks (workspace_id, item_id) VALUES ('${independent}', '${task}');
    INSERT INTO task_changes (account_id, version, projected_version) VALUES ('peer', 7, 2);
    UPDATE task_changes SET version = 11, projected_version = 3 WHERE account_id = 'owner';
    UPDATE file_changes SET version = 17, projected_version = 5 WHERE account_id = 'owner';
  `);

  const sources = Schema.decodeUnknownSync(ItemSources)(
    await (await request(itemSourcesApi, { headers })).json(),
  );
  const initial = sources.find((source) => source.initial)!;
  const other = sources.find((source) => source.workspaceId === independent)!;
  const account = await page();
  const workspace = await page(0, initial);
  const peer = await readItemPage(env.DB, "peer", 0, itemsFormat);
  const otherWorkspace = await page(0, other);
  const item = (id: string, value: object) =>
    expect.objectContaining({
      kind: "item",
      id,
      value: expect.objectContaining(value),
    });
  for (const baseline of [account, workspace]) {
    expect(baseline).toMatchObject({
      tasksVersion: 11,
      filesVersion: 17,
      more: false,
    });
    expect(baseline.changes).toEqual(
      expect.arrayContaining([
        item(task, { kind: "task", title: "Existing task" }),
        item(existingFile.id, { kind: "file", title: "existing.txt" }),
        { ...related, linked: true },
      ]),
    );
  }
  expect(peer.changes).toContainEqual(item(task, { title: "Peer task" }));
  expect(otherWorkspace.changes).toContainEqual(
    item(task, { title: "Independent task" }),
  );
  expect(
    db
      .query("SELECT deleted_receipt FROM saved_views WHERE item_id = ?")
      .values(hidden),
  ).toEqual([[hiddenReceipt]]);

  const counters = () =>
    counterTables.map((table) =>
      db
        .query(`SELECT account_id, version FROM ${table} ORDER BY account_id`)
        .all(),
    );
  const records = () => [
    ...counters(),
    ...[
      "items",
      "workspace_items",
      "tasks",
      "workspace_tasks",
      "files",
      "workspace_files",
      "saved_views",
      "workspace_saved_views",
      "item_relations",
      "workspace_item_relations",
      "item_changes",
      "workspace_item_changes",
    ].map((table) => db.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all()),
  ];
  const baseline = records();
  retireDeliveryColumns(db);
  for (const table of counterTables)
    expect(columns(db, table)).toEqual([["account_id"], ["version"]]);
  expect(records()).toEqual(baseline);
  expectIntegrity(db);
  expect(await page()).toEqual(account);
  expect(await page(0, initial)).toEqual(workspace);

  const newTask = crypto.randomUUID();
  await addTask(newTask, "New task");
  const newFile = await addFile("new.txt");
  const receipt = crypto.randomUUID();
  await writeView(view, "Delete", receipt);
  const accountDeleted = await page(account.version);
  const workspaceDeleted = await page(workspace.version, initial);
  for (const replay of [accountDeleted, workspaceDeleted]) {
    expect(replay).toMatchObject({
      tasksVersion: 12,
      filesVersion: 18,
      more: false,
    });
    expect(replay.changes).toEqual(
      expect.arrayContaining([
        item(newTask, { kind: "task", title: "New task" }),
        item(newFile.id, { kind: "file", title: "new.txt" }),
        { kind: "item", id: view, value: null },
        { ...related, linked: false },
      ]),
    );
  }
  expect(accountDeleted.version).toBeGreaterThan(account.version);
  expect(workspaceDeleted.version).toBeGreaterThan(workspace.version);
  expect(counters()).toEqual([
    [
      { account_id: "owner", version: 12 },
      { account_id: "peer", version: 7 },
    ],
    [{ account_id: "owner", version: 18 }],
  ]);

  await writeView(view, "Restore", receipt);
  for (const [before, source] of [
    [accountDeleted, undefined],
    [workspaceDeleted, initial],
  ] as const) {
    const restored = await page(before.version, source);
    expect(restored.version).toBeGreaterThan(before.version);
    expect(restored.changes).toEqual(
      expect.arrayContaining([
        item(view, { kind: "view" }),
        { ...related, linked: true },
      ]),
    );
  }
  expect(await readItemPage(env.DB, "peer", 0, itemsFormat)).toEqual(peer);
  expect(await page(0, other)).toEqual(otherWorkspace);
  expect((await page(otherWorkspace.version, other)).changes).toEqual([]);
  expectIntegrity(db);
});
