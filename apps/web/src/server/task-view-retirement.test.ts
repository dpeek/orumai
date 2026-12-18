import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSoupAudit } from "../../../../scripts/audit-soup.ts";
import {
  fileDigest,
  restoreSnapshot,
} from "../../../../scripts/backup/snapshot.ts";
import {
  archiveSoupWorkspaceFixture,
  soupFixture as f,
  upgradeSoupWorkspaceFixture,
  writeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import {
  catalogItemsFormat,
  itemChangesApi,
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
    views: async () => {
      const response = await fixture.request(taskViewsApi, { headers });
      expect(response.status).toBe(200);
      return response.json();
    },
    page: async (after = 0) => {
      const response = await fixture.request(
        `${itemChangesApi}?after=${after}`,
        { headers },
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
  "restores a frozen Soup backup, switches writers across a restart, and probes a separate copy without the task view mirror",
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
      let untouchedAccount: ItemPage;
      {
        using db = new Database(database);
        db.exec("PRAGMA foreign_keys = ON");
        await upgradeSoupWorkspaceFixture(db);
        const current = await connect(db);
        const d1 = current.env.DB;
        cookie = current.cookie;
        await legacyTaskViews(d1).create(id);
        const other = legacyTaskViews(d1, f.teammate);
        await other.create(id);
        await other.rename(id, "Other account");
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
        taskViews: 3,
        mirrors: 3,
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
      {
        using db = new Database(absent);
        const current = await connect(db, cookie);
        db.exec("DROP TABLE task_views");
        const old = legacyTaskViews(current.env.DB);
        await expect(old.list()).rejects.toThrow("no such table");
        await expect(old.create(crypto.randomUUID())).rejects.toThrow(
          "no such table",
        );
        expect(() =>
          db.run("DELETE FROM task_views WHERE account_id = ?", [f.teammate]),
        ).toThrow("no such table");
        expect(await current.views()).toEqual([
          expect.objectContaining({ id }),
        ]);
        const create = {
          _tag: "Create",
          id: crypto.randomUUID(),
          name: "After cutover",
          definition: taskDefinition,
        };
        expect((await current.write(create)).status).toBe(503);
        const [fileView] = otherViews;
        const blockedUpdate = await current.write({
          ...fileView,
          _tag: "Update",
          name: "Blocked by dangling trigger",
        });
        expect(blockedUpdate.status).toBe(503);
        expect(await current.page(cursor)).toMatchObject({
          version: cursor,
          changes: [],
        });
        // Model removal of the dangling trigger references on this disposable copy.
        db.exec(`
          DROP TRIGGER saved_views_legacy_insert;
          DROP TRIGGER saved_views_legacy_update;
          DROP TRIGGER saved_views_legacy_delete;
          DROP TRIGGER view_items_legacy_title;
        `);
        const accepted = await readView(await current.write(create));
        await expect(old.rename(id, "Unavailable rollback")).rejects.toThrow(
          "no such table",
        );
        await checkOtherViews(db);
        expect(
          await listItemRelations(
            current.env.DB,
            f.owner,
            id,
            catalogItemsFormat,
          ),
        ).toEqual([expect.objectContaining({ id: f.file })]);
        const hide = await current.taskWrite({
          _tag: "Delete",
          id,
          revision: original.revision,
          receipt,
        });
        expect(hide.status).toBe(200);
        const after = await current.page(cursor);
        expect(after.changes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: accepted.id }),
            tombstone,
            { ...related, linked: false },
          ]),
        );
        expect((await audit(absent)).code).toBe(2);

        // Recover only the mirror on the latest copy. The backup supplies
        // schema; current canonical rows supply data, including accepted writes.
        using backup = new Database(database, { readonly: true });
        const ddl = backup
          .query<{ type: string; sql: string }, []>(
            `
          SELECT type, sql FROM sqlite_schema WHERE name = 'task_views'
            OR (type = 'trigger' AND instr(sql, 'task_views') > 0)
          ORDER BY type, name
        `,
          )
          .all();
        db.transaction(() => {
          db.exec(ddl.find(({ type }) => type === "table")!.sql);
          db.exec(`
            INSERT INTO task_views (account_id, id, name, created_at, filters, sort, deleted_receipt)
            SELECT i.account_id, i.id, i.title, i.created_at,
              json_extract(v.definition, '$.query.filters'), json_extract(v.definition, '$.sort'), v.deleted_receipt
            FROM saved_views v JOIN items i ON i.account_id = v.account_id AND i.id = v.item_id
            WHERE i.kind = 'view' AND json_extract(v.definition, '$.source') = 'tasks'
          `);
          for (const entry of ddl.filter(({ type }) => type === "trigger"))
            db.exec(entry.sql);
        })();
        expect(await old.list()).toEqual([
          expect.objectContaining({ id: accepted.id, name: accepted.name }),
        ]);
        expect(await old.restore(id, crypto.randomUUID())).toBeNull();
        expect(await current.page(cursor)).toEqual(after);
        expect(await current.page(after.version)).toMatchObject({
          version: after.version,
          changes: [],
        });
        await old.rename(accepted.id, "Recovered writer");
        expect((await current.page(after.version)).changes).toMatchObject([
          { id: accepted.id, value: { title: "Recovered writer" } },
        ]);
        expect(await old.restore(id, receipt)).toMatchObject({ id });
      }
      expect((await audit(absent)).code).toBe(0);
      expect(await fileDigest(Bun.file(database).stream())).toEqual(frozen);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
