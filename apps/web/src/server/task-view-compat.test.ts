import type { D1Database } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { SavedView, taskViewDefinition } from "../saved-views-contract.ts";
import { defaultTaskSort, type TaskView } from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { readItemPage } from "./item-sync.ts";
import { listSavedViews, writeSavedView } from "./saved-views-store.ts";
import { listTaskViews, writeTaskView } from "./task-views-store.ts";
import { setupWorker } from "./worker-test-fixture.ts";

// The previous worker talks to task_views directly. Keep its actual SQL,
// including the conflict target and the columns expected from RETURNING.
type Row = Omit<TaskView, "filters"> & { filters: string };
const columns = "id, name, created_at AS createdAt, filters, sort";
const active = "AND deleted_receipt IS NULL";
const legacy = (db: D1Database, account = "owner") => {
  const update = (
    id: string,
    set: string,
    where: string,
    ...values: string[]
  ) =>
    db
      .prepare(
        `UPDATE task_views SET ${set} WHERE account_id = ?1 AND id = ?2 ${where} RETURNING ${columns}`,
      )
      .bind(account, id, ...values)
      .first<Row>();
  return {
    list: async () =>
      (
        await db
          .prepare(
            `SELECT ${columns} FROM task_views WHERE account_id = ?1 ${active}
             ORDER BY created_at, id`,
          )
          .bind(account)
          .all<Row>()
      ).results,
    create: (id: string) =>
      db
        .prepare(
          `INSERT INTO task_views (account_id, id, name, created_at, filters, sort)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (account_id, id) DO NOTHING RETURNING ${columns}`,
        )
        .bind(
          account,
          id,
          "Untitled View",
          1,
          JSON.stringify(emptyFilters),
          defaultTaskSort,
        )
        .first<Row>(),
    rename: (id: string, name: string) => update(id, "name = ?3", active, name),
    save: (id: string, filters: string, sort: string) =>
      update(id, "filters = ?3, sort = ?4", active, filters, sort),
    hide: (id: string, receipt: string) =>
      update(
        id,
        "deleted_receipt = ?3",
        "AND (deleted_receipt IS NULL OR deleted_receipt = ?3)",
        receipt,
      ),
    restore: (id: string, receipt: string) =>
      update(id, "deleted_receipt = NULL", "AND deleted_receipt = ?3", receipt),
  };
};

const published = async (db: D1Database, after = 0) => {
  const { changes, version } = await readItemPage(db, "owner", after);
  expect(changes).toHaveLength(1);
  const change = changes[0]!;
  return {
    version,
    view: Schema.decodeUnknownSync(SavedView)(
      change.kind === "item" && change.value?.view,
    ),
  };
};

it("publishes legacy edits and rejects stale revisions across both workers", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  // Synchronizing in either direction must terminate even when SQLite
  // permits a trigger to run again within the same write.
  sqlite.exec("PRAGMA recursive_triggers = ON");
  const old = legacy(db);
  const id = crypto.randomUUID();
  const created = await writeTaskView(db, "owner", { _tag: "Create", id }, 10);
  expect(created).not.toBeNull();
  const row = { ...created, filters: JSON.stringify(emptyFilters) };
  expect(await old.list()).toEqual([row]);
  const first = await published(db);
  const renamed = { ...row, name: "Ready" };
  expect(await old.rename(id, "Ready")).toEqual(renamed);
  const second = await published(db, first.version);
  expect(second.view.name).toBe("Ready");
  expect(second.view.revision).not.toBe(first.view.revision);
  expect(
    await writeSavedView(
      db,
      "owner",
      { ...first.view, _tag: "Update", name: "Stale" },
      11,
    ),
  ).toBe("conflict");

  const filters = { ...emptyFilters, statuses: ["completed"] } as const;
  const saved = { ...renamed, filters: JSON.stringify(filters), sort: "due" };
  expect(await old.save(id, saved.filters, saved.sort)).toEqual(saved);
  const third = await published(db, second.version);
  expect(third.view.revision).not.toBe(second.view.revision);
  expect(third.view.definition).toEqual(
    taskViewDefinition({ filters, sort: "due" }),
  );
  const blocked = { ...filters, dependencyState: "blocked" } as const;
  const definition = taskViewDefinition({ filters: blocked, sort: "priority" });
  const current = Schema.decodeUnknownSync(SavedView)(
    await writeSavedView(
      db,
      "owner",
      {
        _tag: "Update",
        id,
        name: "Blocked",
        definition,
        revision: third.view.revision,
      },
      12,
    ),
  );
  expect((await published(db, third.version)).view).toEqual(current);
  expect(await old.list()).toEqual([
    {
      ...saved,
      name: "Blocked",
      filters: JSON.stringify(blocked),
      sort: "priority",
    },
  ]);
  expect(
    await writeSavedView(
      db,
      "owner",
      { _tag: "Delete", id, revision: current.revision },
      13,
    ),
  ).toBe("deleted");
  expect(await old.list()).toEqual([]);
  expect(await old.rename(id, "Gone")).toBeNull();
  expect(sqlite.query("SELECT id FROM task_views").all()).toEqual([]);
});

it("honours receipt-guarded undo in either direction and isolates account cleanup", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, 'r')",
  );
  const id = crypto.randomUUID();
  const old = legacy(db);
  const row = await old.create(id);
  await writeTaskView(db, "other", { _tag: "Create", id }, 2);
  const other = legacy(db, "other");
  const first = await published(db);
  const receipt = crypto.randomUUID();
  expect(await old.hide(id, receipt)).toEqual(row);
  expect(await old.hide(id, receipt)).toEqual(row);
  expect(await old.rename(id, "Hidden")).toBeNull();
  expect(await old.restore(id, crypto.randomUUID())).toBeNull();
  expect(await listTaskViews(db, "owner")).toEqual([]);
  expect(await other.list()).toEqual([{ ...row, createdAt: 2 }]);
  const removed = await readItemPage(db, "owner", first.version);
  expect(removed.changes).toEqual([{ kind: "item", id, value: null }]);
  await writeTaskView(db, "owner", { _tag: "Restore", id, receipt }, 3);
  expect(await old.list()).toEqual([row]);
  const restored = await published(db, removed.version);
  expect(restored.view.revision).not.toBe(first.view.revision);
  const next = crypto.randomUUID();
  await writeTaskView(db, "owner", { _tag: "Delete", id, receipt: next }, 4);
  expect(await old.restore(id, receipt)).toBeNull();
  expect(await old.restore(id, next)).toEqual(row);
  expect((await published(db, restored.version)).view.revision).not.toBe(
    restored.view.revision,
  );
  await db.batch([
    db.prepare("DELETE FROM task_views WHERE account_id = ?1").bind("other"),
    db.prepare("DELETE FROM teams WHERE owner_id = ?1").bind("other"),
    db.prepare("DELETE FROM accounts WHERE id = ?1").bind("other"),
  ]);
  expect(await other.list()).toEqual([]);
  expect(await listSavedViews(db, "other", "tasks")).toEqual([]);
  expect(await old.list()).toEqual([row]);
  // The current worker relies on the account cascade alone. It must remove
  // both active rows and rows that are hidden from the previous worker.
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, 'r')",
  );
  await other.create(id);
  await other.hide(id, receipt);
  await writeTaskView(
    db,
    "other",
    { _tag: "Create", id: crypto.randomUUID() },
    5,
  );
  const rows = sqlite.query(
    "SELECT id FROM task_views WHERE account_id = 'other'",
  );
  expect(rows.all()).toHaveLength(2);
  await db.batch([
    db.prepare("DELETE FROM teams WHERE owner_id = ?1").bind("other"),
    db.prepare("DELETE FROM accounts WHERE id = ?1").bind("other"),
  ]);
  expect(rows.all()).toEqual([]);
  expect(await old.list()).toEqual([row]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("returns a legacy insert only once and rolls back collisions with other sources", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  const old = legacy(db);
  const id = crypto.randomUUID();
  const row = {
    id,
    name: "Untitled View",
    createdAt: 1,
    filters: JSON.stringify(emptyFilters),
    sort: defaultTaskSort,
  };
  expect(await old.create(id)).toEqual(row);
  const first = await published(db);
  expect(await old.create(id)).toBeNull();
  expect((await readItemPage(db, "owner", first.version)).changes).toEqual([]);
  const file = crypto.randomUUID();
  sqlite.run("INSERT INTO items VALUES ('owner', ?, 'file', 'Keep', ?, 1, 1)", [
    file,
    crypto.randomUUID(),
  ]);
  sqlite.run(
    "INSERT INTO files VALUES ('owner', ?, 'text/plain', 1, NULL, NULL)",
    [file],
  );
  await expect(old.create(file)).rejects.toThrow();
  expect(
    sqlite.query("SELECT kind, title FROM items WHERE id = ?").get(file),
  ).toEqual({
    kind: "file",
    title: "Keep",
  });
  for (const definition of [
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
  ] as const) {
    const taken = crypto.randomUUID();
    const original = await writeSavedView(
      db,
      "owner",
      {
        _tag: "Create",
        id: taken,
        name: "Keep",
        definition,
      },
      2,
    );
    const { version } = await readItemPage(db, "owner", 0);
    await expect(old.create(taken)).rejects.toThrow();
    expect(await old.rename(taken, "Wrong")).toBeNull();
    expect(await listSavedViews(db, "owner", definition.source)).toEqual([
      original,
    ]);
    expect((await readItemPage(db, "owner", version)).changes).toEqual([]);
  }
  expect(await old.list()).toEqual([row]);
});
