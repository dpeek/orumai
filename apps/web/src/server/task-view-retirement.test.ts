import {
  ALCHEMY_DEFAULT_TABLE,
  applyAlchemyFormat,
  MigrationError,
  readMigrationRecords,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { splitSqliteStatements } from "@alchemy.run/sql/SqlFile";
import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { chmod, copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditSoup,
  auditWorkspaceSnapshot,
  runSoupAudit,
} from "../../../../scripts/audit-soup.ts";
import {
  fileDigest,
  restoreSnapshot,
} from "../../../../scripts/backup/snapshot.ts";
import {
  retireRestoredFixture,
  taskViewRetirementMigration,
} from "../../../../scripts/fixtures/retire-task-view-mirror.ts";
import { deleteAccountPath } from "../account-invitation-contract.ts";
import { taskRouteFor, taskViewPath } from "../tasks-route.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import {
  archiveSoupWorkspaceFixture,
  soupFixture as f,
  upgradeSoupWorkspaceFixture,
  writeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import {
  catalogItemsFormat,
  itemChangesApi,
  itemCursor,
  ItemSources,
  itemSourcesApi,
  type ItemSource,
  workspaceDirectoryItemsFormat,
  ItemPage,
  itemsAccountHeader,
  itemsFormatHeader,
} from "../item-sync-contract.ts";
import {
  SavedView,
  savedViewsApi,
  taskViewDefinition,
} from "../saved-views-contract.ts";
import {
  revisionedTaskViewsApi,
  taskViewsApi,
} from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { readItemPage } from "./item-sync.ts";
import { listItemRelations, setItemRelation } from "./item-relations-store.ts";
import { legacyTaskViews } from "./legacy-task-view-test-fixture.ts";
import { listSavedViews } from "./saved-views-store.ts";
import { connectWorkerFixture, password } from "./worker-test-fixture.ts";

const readView = async (response: Response) => {
  expect(response.status).toBe(200);
  return Schema.decodeUnknownSync(SavedView)(await response.json());
};

const taskDefinition = taskViewDefinition({
  filters: emptyFilters,
  sort: "due",
});
const otherDefinitions = [
  {
    source: "files",
    query: { category: "document", tagFilter: null },
    sort: "updated",
    layout: "table",
    grouped: true,
    columns: ["name"],
  },
  {
    source: "search",
    query: { query: "", type: "all", tagIds: [] },
    sort: "title",
    layout: "list",
    grouped: false,
    columns: ["title"],
  },
] as const;

const canonicalRows = (db: Database) => ({
  items: db
    .query("SELECT * FROM items WHERE kind = 'view' ORDER BY account_id, id")
    .all(),
  views: db
    .query("SELECT * FROM saved_views ORDER BY account_id, item_id")
    .all(),
  related: db
    .query(
      "SELECT * FROM item_relations ORDER BY account_id, first_id, second_id",
    )
    .all(),
  accountKeys: db
    .query("SELECT * FROM item_changes ORDER BY account_id, version")
    .all(),
  workspaceItems: db
    .query(
      "SELECT * FROM workspace_items WHERE kind = 'view' ORDER BY workspace_id, id",
    )
    .all(),
  workspaceViews: db
    .query("SELECT * FROM workspace_saved_views ORDER BY workspace_id, item_id")
    .all(),
  workspaceRelated: db
    .query(
      "SELECT * FROM workspace_item_relations ORDER BY workspace_id, first_id, second_id",
    )
    .all(),
  workspaceKeys: db
    .query(
      "SELECT * FROM workspace_item_changes ORDER BY workspace_id, version",
    )
    .all(),
});

type SchemaObject = {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
};
const appSchema = (db: Database) =>
  db
    .query<SchemaObject, []>(
      `SELECT type, name, tbl_name, sql FROM sqlite_schema
      WHERE name NOT GLOB '_cf_*' AND name <> '${ALCHEMY_DEFAULT_TABLE}'
      ORDER BY type, name`,
    )
    .all();

const migrateRestoredD1 = async (storage: string, restore: string) => {
  const directory = fileURLToPath(new URL("../../drizzle/", import.meta.url));
  const history = await Effect.runPromise(
    readMigrationRecords(directory).pipe(Effect.provide(BunServices.layer)),
  );
  const index = history.findIndex(
    ({ name }) => name === taskViewRetirementMigration,
  );
  const migration = history[index];
  if (!migration) throw new Error("Missing mirror retirement migration.");
  const beforeRetirement = history.slice(0, index);

  const start = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        host: "127.0.0.1",
        compatibilityDate: "2026-11-01",
        resourcePersistencePath: storage,
        telemetry: { enabled: false },
        modules: [
          {
            path: "worker.js",
            type: "ESModule",
            contents: "export default {}",
          },
        ],
        d1Databases: { DB: "task-view-retirement" },
      }),
    );
  const empty = start();
  try {
    const db = await empty.getD1Database("DB");
    await db.prepare("SELECT 1").first();
  } finally {
    await empty.dispose();
  }
  const d1Dir = join(storage, "d1");
  const files = (await readdir(d1Dir, { recursive: true })).filter((file) =>
    /(?:^|\/)[a-f0-9]{64}\.sqlite$/.test(file),
  );
  expect(files).toHaveLength(1);
  const path = join(d1Dir, files[0]!);
  await copyFile(restore, path);

  const worker = start();
  try {
    const db = await worker.getD1Database("DB");
    const table = ALCHEMY_DEFAULT_TABLE;
    const rows = async (sql: string, params: readonly unknown[] = []) =>
      (
        await db
          .prepare(sql)
          .bind(...params)
          .all()
      ).results;
    // The Soup seeder stopped just before the mirror retirement.
    await db
      .prepare(
        `CREATE TABLE ${table} (
        id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric,
        name text, applied_at TEXT
      )`,
      )
      .run();
    await db.batch(
      beforeRetirement.map(({ hash, createdAtMillis, name }) =>
        db
          .prepare(
            `INSERT INTO ${table} (hash, created_at, name) VALUES (?, ?, ?)`,
          )
          .bind(hash, createdAtMillis ?? null, name),
      ),
    );
    const attempt = <A>(run: () => Promise<A>) =>
      Effect.tryPromise({
        try: run,
        catch: (cause) => new MigrationError({ message: String(cause), cause }),
      });
    const executor: SqlExecutor = {
      dialect: "sqlite",
      query: (sql, params) => attempt(() => rows(sql, params)),
      batch: (statements) =>
        attempt(async () => {
          const queries = statements.flatMap(splitSqliteStatements);
          await db.batch(queries.map((sql) => db.prepare(sql)));
        }),
    };
    const apply = (records = history.slice(0, index + 1)) =>
      Effect.runPromise(applyAlchemyFormat({ executor, table, records }));
    const schema = () =>
      rows("SELECT * FROM sqlite_schema ORDER BY type, name");
    const ledger = () => rows(`SELECT * FROM ${table} ORDER BY id`);
    const beforeLedger = await ledger();
    const beforeSchema = await schema();
    await apply(beforeRetirement);
    expect(await schema()).toEqual(beforeSchema);
    expect(await ledger()).toEqual(beforeLedger);

    // Fail the bookkeeping INSERT after all the drops have run in the batch.
    await db
      .prepare(
        `CREATE TRIGGER reject_migration BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END`,
      )
      .run();
    const faultedSchema = await schema();
    await expect(apply()).rejects.toThrow("injected ledger failure");
    expect(await schema()).toEqual(faultedSchema);
    expect(await ledger()).toEqual(beforeLedger);
    await db.prepare("DROP TRIGGER reject_migration").run();

    await apply();
    // Later releases must skip the irreversible SQL already in the ledger.
    await apply();
    expect(await ledger()).toEqual([
      ...beforeLedger,
      expect.objectContaining({ name: migration.name, hash: migration.hash }),
    ]);
  } finally {
    await worker.dispose();
  }
  return path;
};

const closeoutBindings = () => {
  const namespace = {
    getByName: () => ({
      disconnectAccount: async () => {},
      publish: async () => {},
      eraseAccount: async () => {},
    }),
  };
  return {
    FILE_UPLOADS: { list: async () => ({ objects: [], truncated: false }) },
    INBOX_UPDATES: namespace,
    SAVED_LINKS: namespace,
    FILES_INDEX: namespace,
    TASKS_REPLICA: namespace,
  };
};

const connect = async (db: Database, restoredCookie?: string) => {
  const fixture = await connectWorkerFixture(db);
  db.exec("PRAGMA recursive_triggers = ON");
  const cookie =
    restoredCookie ?? fixture.cookies(await fixture.signIn(password));
  expect(cookie).toBeTruthy();
  const headers = {
    cookie,
    origin: fixture.origin,
    [itemsAccountHeader]: f.owner,
    [itemsFormatHeader]: catalogItemsFormat,
    "content-type": "application/json",
    "x-effect-auth-csrf": "1",
  };
  const write = (input: object, path = savedViewsApi, account = f.owner) =>
    fixture.request(path, {
      method: "POST",
      headers: { ...headers, [itemsAccountHeader]: account },
      body: JSON.stringify(input),
    });
  return {
    ...fixture,
    cookie,
    views: async (path = taskViewsApi) => {
      const response = await fixture.request(path, { headers });
      expect(response.status).toBe(200);
      return response.json();
    },
    initialSource: async () => {
      const response = await fixture.request(itemSourcesApi, { headers });
      expect(response.status).toBe(200);
      const source = Schema.decodeUnknownSync(ItemSources)(
        await response.json(),
      ).find(({ initial }) => initial);
      expect(source).toBeDefined();
      return source!;
    },
    page: async (after = 0, source?: ItemSource) => {
      const response = await fixture.request(
        `${itemChangesApi}?after=${source ? itemCursor(source, after) : after}`,
        {
          headers: source
            ? {
                ...headers,
                [workspaceIdHeader]: source.workspaceId,
                [itemsFormatHeader]: workspaceDirectoryItemsFormat,
              }
            : headers,
        },
      );
      expect(response.status).toBe(200);
      return Schema.decodeUnknownSync(ItemPage)(await response.json());
    },
    write,
    taskWrite: (input: object) => write(input, revisionedTaskViewsApi),
  };
};

it.skipIf(
  !Bun.which("age") || !Bun.which("age-keygen") || !Bun.which("sqlite3"),
)(
  "restores a frozen Soup backup, switches writers, and verifies task view retirement on isolated D1",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "task-view-rehearsal-"));
    try {
      const fixture = join(dir, "fixture");
      const database = join(fixture, "database.sqlite");
      const objects = await writeSoupWorkspaceFixture(fixture, {
        provisionOwner: connectWorkerFixture,
      });
      const key = join(fixture, "audit.key");
      const audit = (path: string, baseline?: string) =>
        runSoupAudit([
          "--workspaces",
          path,
          "--key-file",
          key,
          ...(baseline ? ["--compare", baseline] : []),
        ]);

      const id = crypto.randomUUID();
      const receipt = crypto.randomUUID();
      const [firstId, secondId] = [f.file, id].sort();
      const related = { kind: "related", firstId, secondId };
      const tombstone = { kind: "item", id, value: null };
      const otherViews: SavedView[] = [];
      let cookie: string;
      let cursor: number;
      let original: SavedView;
      let initialSource: ItemSource;
      let workspaceCursor: number;
      let untouchedAccount: ItemPage;
      {
        using db = new Database(database);
        db.exec("PRAGMA foreign_keys = ON");
        await upgradeSoupWorkspaceFixture(db, { beforeMirrorRetirement: true });
        const current = await connect(db);
        const d1 = current.env.DB;
        cookie = current.cookie;
        await legacyTaskViews(d1).create(id);
        const other = legacyTaskViews(d1, f.teammate);
        await other.create(id);
        await other.rename(id, "Other account");
        await legacyTaskViews(d1, f.invitee).create(id);
        untouchedAccount = await readItemPage(
          d1,
          f.teammate,
          0,
          catalogItemsFormat,
        );
        expect(await setItemRelation(d1, f.owner, id, f.file, true)).toBe(true);
        for (const definition of otherDefinitions) {
          otherViews.push(
            await readView(
              await current.write({
                _tag: "Create",
                id: crypto.randomUUID(),
                name: definition.source,
                definition,
              }),
            ),
          );
        }
        original = (await listSavedViews(d1, f.owner, "tasks"))[0]!;
        expect(original.id).toBe(id);
        const page = await current.page();
        expect(page.changes).toContainEqual(expect.objectContaining({ id }));
        cursor = page.version;
        initialSource = await current.initialSource();
        workspaceCursor = (await current.page(0, initialSource)).version;
      }

      const identity = join(dir, "identity");
      expect(
        Bun.spawnSync(["age-keygen", "-o", identity], { stderr: "ignore" })
          .exitCode,
      ).toBe(0);
      const recipient = Bun.spawnSync(["age-keygen", "-y", identity]);
      expect(recipient.exitCode).toBe(0);
      await archiveSoupWorkspaceFixture(
        fixture,
        objects,
        recipient.stdout.toString().trim(),
      );
      await chmod(database, 0o400);
      const frozen = await fileDigest(Bun.file(database).stream());
      const baseline = join(dir, "baseline.json");
      const result = await audit(database);
      expect(result.code, result.output).toBe(0);
      expect(JSON.parse(result.output).savedViews).toMatchObject({
        taskViews: 4,
        mirrors: 4,
        hiddenTaskViewsWithoutItemKey: 1,
      });
      await Bun.write(baseline, result.output);
      await chmod(baseline, 0o400);
      const restore = async (name: string) => {
        const path = join(dir, name);
        const manifest = await restoreSnapshot(
          join(fixture, "archive"),
          identity,
          path,
        );
        expect(manifest.objects.FILE_UPLOADS).toHaveLength(9);
        const copy = join(path, "database.sqlite");
        expect(await audit(copy, baseline)).toMatchObject({
          code: 0,
          output: expect.stringContaining('"matches": true'),
        });
        return copy;
      };
      const restored = await restore("restored");
      const checkOtherViews = async (sqlite: Database) => {
        const d1 = testD1Database(sqlite);
        for (const view of otherViews)
          expect(
            await listSavedViews(d1, f.owner, view.definition.source),
          ).toEqual([view]);
        expect(
          await readItemPage(d1, f.teammate, 0, catalogItemsFormat),
        ).toEqual(untouchedAccount);
      };
      let deletedCursor: number;
      {
        using db = new Database(restored);
        const current = await connect(db, cookie);
        const old = legacyTaskViews(current.env.DB);
        expect(await current.page(cursor)).toMatchObject({
          version: cursor,
          changes: [],
        });
        expect(await current.views()).toEqual([
          expect.objectContaining({ id, name: original.name }),
        ]);
        await old.save(id, JSON.stringify(emptyFilters), "priority");
        const oldEdit = await current.page(cursor);
        expect(oldEdit.changes).toMatchObject([
          { id, value: { view: { definition: { sort: "priority" } } } },
        ]);
        const edit = {
          _tag: "Update",
          id,
          name: "New writer",
          definition: taskDefinition,
          revision: original.revision,
        };
        expect((await current.write(edit)).status).toBe(409);
        const [latest] = await listSavedViews(current.env.DB, f.owner, "tasks");
        const updated = await readView(
          await current.write({ ...edit, revision: latest!.revision }),
        );
        expect(await old.list()).toEqual([
          expect.objectContaining({ id, name: "New writer", sort: "due" }),
        ]);
        expect(
          (await current.write(edit, savedViewsApi, f.teammate)).status,
        ).toBe(403);
        expect(
          await listItemRelations(
            current.env.DB,
            f.owner,
            id,
            catalogItemsFormat,
          ),
        ).toEqual([expect.objectContaining({ id: f.file })]);
        const beforeDelete = (await current.page(oldEdit.version)).version;
        const hide = await current.taskWrite({
          _tag: "Delete",
          id,
          revision: updated.revision,
          receipt,
        });
        expect(hide.status).toBe(200);
        expect(await old.list()).toEqual([]);
        expect(await old.rename(id, "Stale legacy rename")).toBeNull();
        const deleted = await current.page(beforeDelete);
        expect(deleted.changes).toHaveLength(2);
        expect(deleted.changes).toEqual(
          expect.arrayContaining([tombstone, { ...related, linked: false }]),
        );
        deletedCursor = deleted.version;
        await current.finishWork();
      }

      {
        using db = new Database(restored);
        const current = await connect(db, cookie);
        const old = legacyTaskViews(current.env.DB);
        expect(await current.views()).toEqual([]);
        expect(await current.page(deletedCursor)).toMatchObject({
          version: deletedCursor,
          changes: [],
        });
        expect(await old.restore(id, crypto.randomUUID())).toBeNull();
        // Switch back to the direct-SQL writer on the same restored database.
        expect(await old.restore(id, receipt)).toMatchObject({
          name: "New writer",
          sort: "due",
        });
        expect(await old.rename(id, "Rollback writer")).toMatchObject({ id });
        const resumed = await current.page(deletedCursor);
        expect(resumed.version).toBeGreaterThan(deletedCursor);
        expect(resumed.changes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id,
              value: expect.objectContaining({ title: "Rollback writer" }),
            }),
            { ...related, linked: true },
          ]),
        );
        const neverPublishedReceipt = db
          .query<{ deleted_receipt: string }, [string]>(
            "SELECT deleted_receipt FROM task_views WHERE account_id = 'owner' AND id = ?",
          )
          .get(f.hiddenView)!.deleted_receipt;
        const undo = await current.taskWrite({
          _tag: "Restore",
          id: f.hiddenView,
          receipt: neverPublishedReceipt,
        });
        expect(undo.status).toBe(200);
        expect((await current.page(resumed.version)).changes).toContainEqual(
          expect.objectContaining({
            id: f.hiddenView,
            value: expect.objectContaining({ kind: "view" }),
          }),
        );
        await checkOtherViews(db);
      }
      expect((await audit(restored)).code).toBe(0);
      expect((await audit(restored, baseline)).code).toBe(1);

      const absent = await restore("absent-mirror");
      const baselineKey = await Bun.file(key).bytes();
      const { canonical, beforeSoup, beforeWorkspace, schema } = (() => {
        using before = new Database(absent, { readonly: true });
        return {
          canonical: canonicalRows(before),
          beforeSoup: auditSoup(before),
          beforeWorkspace: auditWorkspaceSnapshot(before, baselineKey),
          schema: appSchema(before),
        };
      })();

      const d1Path = await migrateRestoredD1(join(dir, "workerd"), absent);
      await retireRestoredFixture(join(dir, "absent-mirror"));

      {
        using db = new Database(absent);
        const retiredSchema = appSchema(db);
        const removed = schema.filter(
          ({ tbl_name, sql }) =>
            tbl_name === "task_views" || sql?.includes("task_views"),
        );
        expect(removed.filter(({ type }) => type === "trigger")).toHaveLength(
          8,
        );
        expect(
          removed
            .filter(({ type }) => type === "table")
            .map(({ name }) => name),
        ).toEqual(["task_views"]);
        expect(
          removed.filter(({ type }) => type === "index").length,
        ).toBeGreaterThan(0);
        expect(retiredSchema).toEqual(
          schema.filter((row) => !removed.includes(row)),
        );
        expect(
          db
            .query(
              "SELECT name FROM sqlite_schema WHERE instr(sql, 'task_views') > 0",
            )
            .all(),
        ).toEqual([]);
        expect(db.query("PRAGMA integrity_check").all()).toEqual([
          { integrity_check: "ok" },
        ]);
        expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(canonicalRows(db)).toEqual(canonical);
        {
          using d1 = new Database(d1Path, { readonly: true });
          expect(appSchema(d1)).toEqual(retiredSchema);
          expect(canonicalRows(d1)).toEqual(canonical);
          expect(d1.query("PRAGMA integrity_check").all()).toEqual([
            { integrity_check: "ok" },
          ]);
          expect(d1.query("PRAGMA foreign_key_check").all()).toEqual([]);
          expect(auditSoup(d1)).toEqual(auditSoup(db));
          expect(auditWorkspaceSnapshot(d1, baselineKey).issues).toEqual(
            beforeWorkspace.issues,
          );
        }
        expect(auditSoup(db)).toEqual({
          ...beforeSoup,
          views: { ...beforeSoup.views, mirrors: 0, mirrorPresent: 0 },
        });
        const afterWorkspace = auditWorkspaceSnapshot(db, baselineKey);
        expect(afterWorkspace.issues).toEqual(beforeWorkspace.issues);
        expect(afterWorkspace.savedViews).toMatchObject({
          mirrorPresent: 0,
          hiddenTaskViewsWithoutItemKey: 1,
        });
        expect((await audit(absent)).code).toBe(0);

        const current = await connect(db, cookie);
        expect(await current.views()).toEqual([
          expect.objectContaining({ id, name: original.name }),
        ]);
        expect(await current.views(revisionedTaskViewsApi)).toEqual([original]);
        for (const [path, route] of [
          [taskViewPath(id), { id: null, list: null, viewId: id }],
          [
            taskViewPath(id, f.sharedTask),
            { id: f.sharedTask, list: null, viewId: id },
          ],
        ] as const) {
          expect(taskRouteFor(path)).toEqual(route);
          const response = await current.call(path, undefined, cookie);
          expect(response.status).toBe(200);
          expect(await response.text()).toBe("/workspace");
        }

        expect(await current.page(cursor)).toMatchObject({
          version: cursor,
          changes: [],
        });
        expect(
          await current.page(workspaceCursor, initialSource),
        ).toMatchObject({ version: workspaceCursor, changes: [] });
        const hide = {
          _tag: "Delete",
          id,
          revision: original.revision,
          receipt,
        };
        expect(
          (await current.taskWrite({ ...hide, revision: crypto.randomUUID() }))
            .status,
        ).toBe(409);
        expect((await current.taskWrite(hide)).status).toBe(200);
        const afterDelete = await current.page(cursor);
        const workspaceDelete = await current.page(
          workspaceCursor,
          initialSource,
        );
        for (const page of [afterDelete, workspaceDelete])
          expect(page.changes).toEqual(
            expect.arrayContaining([tombstone, { ...related, linked: false }]),
          );
        expect(await current.views()).toEqual([]);

        const undo = { _tag: "Restore", id, receipt };
        expect(
          (await current.taskWrite({ ...undo, receipt: crypto.randomUUID() }))
            .status,
        ).toBe(404);
        const restoredView = await readView(await current.taskWrite(undo));
        expect(restoredView).toMatchObject({
          id,
          name: original.name,
          definition: original.definition,
        });
        expect(restoredView.revision).not.toBe(original.revision);
        expect((await current.taskWrite(undo)).status).toBe(409);
        for (const page of [
          await current.page(afterDelete.version),
          await current.page(workspaceDelete.version, initialSource),
        ]) {
          expect(page.changes).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                id,
                value: expect.objectContaining({ kind: "view" }),
              }),
              { ...related, linked: true },
            ]),
          );
        }

        const neverPublished = db
          .query<{ deleted_receipt: string }, [string, string]>(
            "SELECT deleted_receipt FROM saved_views WHERE account_id = ? AND item_id = ?",
          )
          .get(f.owner, f.hiddenView)!;
        const beforeHiddenUndo = (await current.page()).version;
        await readView(
          await current.taskWrite({
            _tag: "Restore",
            id: f.hiddenView,
            receipt: neverPublished.deleted_receipt,
          }),
        );
        expect((await current.page(beforeHiddenUndo)).changes).toContainEqual(
          expect.objectContaining({
            id: f.hiddenView,
            value: expect.objectContaining({ kind: "view" }),
          }),
        );
        await checkOtherViews(db);

        const renamed = await current.write(
          { _tag: "Rename", id, name: "Compatibility rename" },
          taskViewsApi,
        );
        expect(renamed.status).toBe(200);
        expect(await renamed.json()).toMatchObject({
          id,
          name: "Compatibility rename",
        });
        const update = {
          ...restoredView,
          _tag: "Update",
          name: "Current writer",
        };
        expect((await current.write(update)).status).toBe(409);
        expect(
          (await current.write(update, savedViewsApi, f.teammate)).status,
        ).toBe(403);
        for (const view of otherViews) {
          const definition = {
            ...view.definition,
            grouped: !view.definition.grouped,
          };
          const edited = await readView(
            await current.write({
              ...view,
              _tag: "Update",
              name: "Edited " + definition.source,
              definition,
            }),
          );
          expect(edited.definition).toEqual(definition);
          expect(
            await listSavedViews(current.env.DB, f.owner, definition.source),
          ).toEqual([edited]);
        }
        const accepted = await readView(
          await current.write({
            _tag: "Create",
            id: crypto.randomUUID(),
            name: "After retirement",
            definition: taskDefinition,
          }),
        );
        await current.finishWork();

        const otherWorkspace = (account: string) =>
          db
            .query<{ workspace_id: string }, [string]>(
              "SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?",
            )
            .get(account)!.workspace_id;
        const scopedRows = (workspace: string) => ({
          items: db
            .query(
              "SELECT * FROM workspace_items WHERE workspace_id = ? ORDER BY id",
            )
            .all(workspace),
          keys: db
            .query(
              "SELECT * FROM workspace_item_changes WHERE workspace_id = ? ORDER BY version",
            )
            .all(workspace),
        });
        const memberWorkspace = otherWorkspace(f.teammate);
        const removedWorkspace = otherWorkspace(f.invitee);
        const memberRows = scopedRows(memberWorkspace);
        const ownerRows = scopedRows(initialSource.workspaceId);
        expect(memberRows.items).toContainEqual(
          expect.objectContaining({ id, title: "Other account" }),
        );
        expect(scopedRows(removedWorkspace).items).toContainEqual(
          expect.objectContaining({ id }),
        );
        Object.assign(current.env, closeoutBindings());
        expect(
          (
            await current.call(
              deleteAccountPath,
              { accountId: f.invitee },
              cookie,
            )
          ).status,
        ).toBe(204);
        expect(scopedRows(removedWorkspace)).toEqual({ items: [], keys: [] });
        expect(
          await listSavedViews(current.env.DB, f.invitee, "tasks"),
        ).toEqual([]);
        expect(scopedRows(memberWorkspace)).toEqual(memberRows);
        expect(scopedRows(initialSource.workspaceId)).toEqual(ownerRows);
        expect(
          await readItemPage(current.env.DB, f.teammate, 0, catalogItemsFormat),
        ).toEqual(untouchedAccount);
        expect(
          (await current.views()).map((view: SavedView) => view.id),
        ).toEqual(expect.arrayContaining([id, accepted.id]));
        expect((await audit(absent)).code).toBe(0);
        expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      }
      expect(await fileDigest(Bun.file(database).stream())).toEqual(frozen);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);
