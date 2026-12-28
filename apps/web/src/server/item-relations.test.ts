import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { FileDocument, fileDocumentsApi } from "../files-contract.ts";
import {
  itemDependencyApi,
  itemRelationApi,
  ItemRelations,
  itemRelationsApi,
  itemRelationsChanged,
  taskDependenciesChanged,
} from "../item-relations-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import {
  Task,
  taskApi,
  tasksAccountHeader,
  tasksApi,
} from "../tasks-contract.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("links from either side once, preserves edits and removes links with their items", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { call, cookies, origin, request, signIn } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({ publish }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
    FILE_UPLOADS: {
      put: async () => ({}),
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [tasksAccountHeader]: "owner",
  };
  const create = async (title: string) => {
    const response = await call(
      tasksApi,
      { id: crypto.randomUUID(), title },
      cookie,
    );
    return Schema.decodeUnknownSync(Task)(await response.json());
  };
  const task = await create("Check the plan");
  const other = await create("Write the plan");
  const { file } = Schema.decodeUnknownSync(FileDocument)(
    await (await call(fileDocumentsApi, { title: "Plan" }, cookie)).json(),
  );
  publish.mockClear();
  const read = async (id: string) => {
    const response = await request(itemRelationsApi(id), { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return Schema.decodeUnknownSync(ItemRelations)(await response.json());
  };
  const write = async (
    method: "PUT" | "DELETE",
    id: string,
    target: string,
  ) => {
    const response = await request(itemRelationApi(id, target), {
      method,
      headers,
    });
    expect(response.status).toBe(204);
  };
  const items = () => sqlite.query("SELECT * FROM items ORDER BY id").all();
  const before = items();
  expect(await read(task.id)).toEqual([]);
  await write("PUT", task.id, file.id);
  await write("PUT", file.id, task.id);
  expect(publish).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith(itemRelationsChanged, "owner");
  expect(await read(task.id)).toEqual([
    { id: file.id, kind: "file", title: file.name },
  ]);
  expect(await read(file.id)).toEqual([
    { id: task.id, kind: "task", title: task.title },
  ]);
  await write("DELETE", file.id, task.id);
  await write("DELETE", task.id, file.id);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(await read(task.id)).toEqual([]);
  expect(await read(file.id)).toEqual([]);
  await write("PUT", task.id, other.id);
  await write("PUT", task.id, file.id);
  expect(items()).toEqual(before);
  expect(await read(task.id)).toEqual([
    { id: file.id, kind: "file", title: file.name },
    { id: other.id, kind: "task", title: other.title },
  ]);

  const edit = await request(taskApi(task.id), {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ ...task, title: "Review the plan" }),
  });
  const updated = Schema.decodeUnknownSync(Task)(await edit.json());
  expect(await read(file.id)).toEqual([
    { id: task.id, kind: "task", title: updated.title },
  ]);
  expect(await read(other.id)).toEqual([
    { id: task.id, kind: "task", title: updated.title },
  ]);
  const deleted = await request(taskApi(task.id), {
    method: "DELETE",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ revision: updated.revision }),
  });
  expect(deleted.status).toBe(204);
  expect(await read(file.id)).toEqual([]);
  expect(await read(other.id)).toEqual([]);
  expect(sqlite.query("SELECT * FROM item_relations").all()).toEqual([]);
});

it("keeps directed task dependencies acyclic and independent of Related and runner state", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { call, cookies, origin, request, signIn } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({ publish }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [itemsAccountHeader]: "owner",
  };
  const task = async (title: string) =>
    Schema.decodeUnknownSync(Task)(
      await (
        await call(tasksApi, { id: crypto.randomUUID(), title }, cookie)
      ).json(),
    );
  const a = await task("Deploy");
  const b = await task("Test");
  const c = await task("Build");
  sqlite.run(
    "INSERT INTO task_runs (account_id, task_id, id, claim_revision, phase, started_at, updated_at) VALUES ('owner', ?, 'run', ?, 'implementation', 1, 1)",
    [a.id, a.revision],
  );
  const taskState = () => [
    sqlite
      .query("SELECT account_id, version FROM task_changes ORDER BY account_id")
      .all(),
    ...["items", "tasks", "task_runs"].map((table) =>
      sqlite.query(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ),
  ];
  const before = taskState();
  const write = async (
    source: Task,
    target: Task,
    method: "PUT" | "DELETE" = "PUT",
  ) =>
    (
      await request(itemDependencyApi(source.id, target.id), {
        method,
        headers,
      })
    ).status;
  const related = async () =>
    (await request(itemRelationsApi(a.id), { headers })).json();
  const version = (source: Task, target: Task) =>
    sqlite
      .query<{ version: number }, [string, string]>(
        "SELECT version FROM item_changes WHERE account_id = 'owner' AND resource = 'dependency' AND id = ? AND second_id = ?",
      )
      .get(source.id, target.id)?.version ?? 0;
  publish.mockClear();
  expect(await write(a, b)).toBe(204);
  const linked = version(a, b);
  expect(linked).toBeGreaterThan(0);
  expect(await write(a, b)).toBe(204);
  expect(await write(b, a, "DELETE")).toBe(204);
  expect(version(a, b)).toBe(linked);
  expect(await related()).toEqual([]);
  expect(await write(b, c)).toBe(204);
  expect(await write(b, a)).toBe(409);
  expect(await write(c, a)).toBe(409);
  expect(version(c, a)).toBe(0);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledWith(taskDependenciesChanged, "owner");
  expect(await write(a, c)).toBe(204);
  expect(
    (await request(itemRelationApi(b.id, a.id), { method: "PUT", headers }))
      .status,
  ).toBe(204);
  expect(await related()).toEqual([{ id: b.id, title: b.title, kind: "task" }]);
  expect(await write(a, b, "DELETE")).toBe(204);
  const unlinked = version(a, b);
  expect(unlinked).toBeGreaterThan(linked);
  expect(await write(a, b, "DELETE")).toBe(204);
  expect(version(a, b)).toBe(unlinked);
  expect(publish.mock.calls).toEqual([
    [taskDependenciesChanged, "owner"],
    [taskDependenciesChanged, "owner"],
    [taskDependenciesChanged, "owner"],
    [itemRelationsChanged, "owner"],
    [taskDependenciesChanged, "owner"],
  ]);
  expect(await related()).toEqual([{ id: b.id, title: b.title, kind: "task" }]);
  expect(await write(a, b)).toBe(204);
  const restored = version(a, b);
  expect(restored).toBeGreaterThan(unlinked);
  expect(taskState()).toEqual(before);
  expect(
    (
      await request(taskApi(b.id), {
        method: "DELETE",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ revision: b.revision }),
      })
    ).status,
  ).toBe(204);
  expect(version(a, b)).toBeGreaterThan(restored);
  expect(version(b, c)).toBeGreaterThan(restored);
  expect(sqlite.query("SELECT * FROM item_edges").all()).toEqual([
    {
      account_id: "owner",
      kind: "dependency",
      source_id: a.id,
      target_id: c.id,
    },
  ]);
  expect(await related()).toEqual([]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(await write(a, c, "DELETE")).toBe(204);
  const competing = await Promise.all([write(a, c), write(c, a)]);
  expect(competing.sort()).toEqual([204, 409]);
  expect(sqlite.query("SELECT * FROM item_edges").all()).toHaveLength(1);
});

it("checks the session, request origin and both endpoint kinds and accounts", async () => {
  using sqlite = new Database(":memory:");
  const { cookies, origin, request, signIn } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const headers = { cookie, origin, "x-effect-auth-csrf": "1" };
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1')",
  );
  const item = (kind: string, account = "owner") => {
    const id = crypto.randomUUID();
    sqlite
      .query(
        "INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at) VALUES (?, ?, ?, 'Private', ?, 1, 1)",
      )
      .run(account, id, kind, crypto.randomUUID());
    return id;
  };
  const task = item("task");
  const prerequisite = item("task");
  const file = item("file");
  // The same two IDs can belong to a different account with its own links.
  sqlite.exec(`INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
    SELECT 'other', id, kind, 'Hidden', revision, 1, 1 FROM items WHERE account_id = 'owner'`);
  sqlite
    .query(
      "INSERT INTO item_relations (account_id, first_id, second_id) VALUES ('other', ?, ?)",
    )
    .run(...[task, file].sort());
  expect(
    await (await request(itemRelationsApi(task), { headers })).json(),
  ).toEqual([]);
  expect((await request(itemRelationsApi(task), {})).status).toBe(401);
  const wrong = { ...headers, [itemsAccountHeader]: "other" };
  expect(
    (await request(itemRelationsApi(task), { headers: wrong })).status,
  ).toBe(403);
  const unavailable = [
    item("task", "other"),
    item("mail-conversation"),
    crypto.randomUUID(),
    "invalid",
  ];
  const dependency = itemDependencyApi(task, prerequisite);
  const nonTasks = [...unavailable, file, item("project"), item("view")];
  for (const id of unavailable)
    expect((await request(itemRelationsApi(id), { headers })).status).toBe(404);
  for (const method of ["PUT", "DELETE"]) {
    const status = async (url: string, sent: HeadersInit = headers) =>
      (await request(url, { method, headers: sent })).status;
    for (const path of [itemRelationApi(task, file), dependency]) {
      expect(await status(path, { origin, "x-effect-auth-csrf": "1" })).toBe(
        401,
      );
      expect(await status(path, wrong)).toBe(403);
      expect(await status(path, { cookie, origin })).toBe(403);
      expect(
        await status(path, { ...headers, origin: "https://other.example" }),
      ).toBe(403);
    }
    expect(await status(itemRelationApi(task, task))).toBe(400);
    expect(await status(itemDependencyApi(task, task))).toBe(400);
    for (const id of unavailable) {
      expect(await status(itemRelationApi(task, id))).toBe(404);
      expect(await status(itemRelationApi(id, file))).toBe(404);
    }
    for (const id of nonTasks) {
      expect(await status(itemDependencyApi(task, id))).toBe(404);
      expect(await status(itemDependencyApi(id, task))).toBe(404);
    }
  }
  const insert = sqlite.query(
    "INSERT INTO item_edges VALUES ('owner', 'dependency', ?, ?)",
  );
  expect(() => insert.run(task, file)).toThrow(
    "Dependencies require two tasks",
  );
  expect(() => insert.run(task, task)).toThrow();
  expect(sqlite.query("SELECT * FROM item_edges").all()).toEqual([]);
  // A different account can have the opposite edge between the same IDs.
  sqlite.run("INSERT INTO item_edges VALUES ('other', 'dependency', ?, ?)", [
    prerequisite,
    task,
  ]);
  expect((await request(dependency, { method: "PUT", headers })).status).toBe(
    204,
  );
  expect(sqlite.query("SELECT * FROM item_edges").all()).toHaveLength(2);
  expect(() =>
    sqlite.run("UPDATE item_edges SET target_id = ?", [file]),
  ).toThrow();
});
