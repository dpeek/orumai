import { afterEach, expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { IDBFactory } from "fake-indexeddb";
import { tasksCache } from "./tasks-cache.ts";
import { createTag } from "./server/items-store.ts";
import {
  createTask,
  deleteTask,
  taskIndex,
  updateTask,
} from "./server/tasks-store.ts";
import { password, setupWorker } from "./server/worker-test-fixture.ts";
import { tasksAccountHeader, type Task } from "./tasks-contract.ts";
import { readTaskSnapshot } from "./tasks-replica.ts";
import { taskPageByteLimit, tasksPageApi } from "./tasks-sync-contract.ts";

const makeTask = (fields: Partial<Task> = {}): Task => ({
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title: "Replica fixture",
  description: "## Fixture\n\nFull **Markdown**",
  status: "not-started",
  assignee: "owner",
  author: "owner",
  createdAt: 1,
  updatedAt: 1,
  priority: null,
  dueOn: null,
  tagIds: [],
  latestRun: null,
  ...fields,
});

it("loads bounded pages and restarts across concurrent writes and interrupted loads", async () => {
  using sqlite = new Database(":memory:");
  const { env, request, signIn, cookies } = await setupWorker(sqlite);
  const account = "owner";
  const actor = { accountId: account, kind: "owner" } as const;
  const tagIds = [];
  for (let index = 0; index < 35; index++) {
    const tag = await createTag(env.DB, account, `Tag ${index}`);
    tagIds.push(tag!.tag.id);
  }
  const seeded: Task[] = [];
  for (let index = 0; index < 191; index++) {
    const { task } = await createTask(
      env.DB,
      actor,
      {
        id: crypto.randomUUID(),
        title: `Task ${index}`,
        description:
          index === 190 ? "\u0001".repeat(20_000) : '漢🚀\n"'.repeat(650),
        tagIds: [tagIds[index % tagIds.length]!],
      },
      Math.floor(index / 2),
    );
    seeded.push(task!);
  }
  const cached = await taskIndex(env.DB, account);
  expect(JSON.stringify(cached).length).toBeGreaterThan(361_372);
  vi.stubGlobal("indexedDB", new IDBFactory());
  await tasksCache.write(account, cached, new AbortController().signal);

  const session = cookies(await signIn(password));
  const page = (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", session);
    return request(path, { ...init, headers });
  };
  expect(
    (
      await page(tasksPageApi, {
        headers: { [tasksAccountHeader]: "another-account" },
      })
    ).status,
  ).toBe(403);
  const initial = await page(tasksPageApi);
  const first = await initial.json();
  expect(first.tasks.length).toBeLessThan(32);
  expect(first.tasks[0]).toEqual(seeded[190]);
  expect(first.next._tag).toBe("Tasks");

  const interrupted = new AbortController();
  const read = (signal = new AbortController().signal) =>
    readTaskSnapshot(account, signal);
  let mutation = true;
  let versionConflicts = 0;
  const addedId = crypto.randomUUID();
  const edited = seeded[0]!;
  const removed = seeded[190]!;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const response = await page(path, init);
    if (response.ok)
      expect(
        (await response.clone().arrayBuffer()).byteLength,
      ).toBeLessThanOrEqual(taskPageByteLimit);
    if (response.status === 409) versionConflicts++;
    if (path === tasksPageApi && mutation) {
      mutation = false;
      await createTask(env.DB, actor, { id: addedId, title: "Added" }, 1000);
      await updateTask(
        env.DB,
        account,
        edited.id,
        {
          ...edited,
          title: "Moved to the first page",
          description: "Full edited Markdown",
        },
        1001,
      );
      await deleteTask(env.DB, account, removed.id, removed.revision);
    }
    return response;
  });

  const current = await read();
  expect(versionConflicts).toBe(1);
  expect(current).toEqual(await taskIndex(env.DB, account));
  expect(current?.tasks.map((task) => task.id).slice(0, 2)).toEqual([
    edited.id,
    addedId,
  ]);
  expect(current?.tasks).toHaveLength(191);
  expect(current?.tasks.some((task) => task.id === removed.id)).toBe(false);

  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path !== tasksPageApi) {
      interrupted.abort();
      init.signal!.throwIfAborted();
    }
    return page(path, init);
  });
  await expect(read(interrupted.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await tasksCache.read(account)).toEqual(cached);
  expect(await tasksCache.read("another-account")).toBeNull();
  vi.stubGlobal("fetch", page);
  expect(await read()).toEqual(current);
  expect(
    await readTaskSnapshot("another-account", new AbortController().signal),
  ).toBeNull();
});

afterEach(() => vi.unstubAllGlobals());

it("keeps a confirmed empty account and protects account cleanup from late snapshots", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const cache = tasksCache;
  const signal = new AbortController();
  const owner = { version: 3, tasks: [makeTask()], tags: [] };
  const empty = { version: 0, tasks: [], tags: [] };
  await cache.write("owner", owner, signal.signal);
  await cache.write(
    "owner",
    { ...owner, version: 2, tasks: [] },
    signal.signal,
  );
  expect(await cache.read("owner")).toEqual(owner);
  expect(await cache.read("pilot")).toBeNull();
  await cache.write("pilot", empty, signal.signal);
  let current = true;
  const late = cache.write(
    "owner",
    { ...owner, version: 4 },
    signal.signal,
    () => current,
  );
  current = false;
  await cache.clear("pilot");
  await late;
  expect(await cache.read("pilot")).toEqual(empty);
  expect(await cache.read("owner")).toBeNull();

  await cache.clear();
  await cache.write("owner", owner, signal.signal, () => current);
  expect(await cache.read("owner")).toBeNull();
  expect(await cache.read("pilot")).toBeNull();
});
