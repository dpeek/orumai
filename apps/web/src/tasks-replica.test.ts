import { afterEach, expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import {
  beginTaskImageRead,
  resolveTaskImage,
  taskImageCacheLimit,
  tasksCache,
} from "./tasks-cache.ts";
import { taskScreenshotMarkdown } from "./task-image-markdown.ts";
import { createTag } from "./server/items-store.ts";
import { createTaskProject } from "./server/task-projects-store.ts";
import { claimTaskRun, updateTaskRun } from "./server/task-runs-store.ts";
import {
  createTask,
  deleteTask,
  taskIndex,
  updateTask,
} from "./server/tasks-store.ts";
import { password, setupWorker } from "./server/worker-test-fixture.ts";
import { tasksAccountHeader, type Task } from "./tasks-contract.ts";
import { readTaskSnapshot } from "./tasks-replica.ts";
import {
  latestTaskDeploymentPath,
  taskRunLeasesPath,
} from "./task-run-contract.ts";
import { taskPageByteLimit, tasksPageApi } from "./tasks-sync-contract.ts";
import { changes } from "./workspace-changes.ts";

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
  const runner = { accountId: account, kind: "oru" } as const;
  const projectId = crypto.randomUUID();
  await createTaskProject(
    env.DB,
    account,
    {
      id: projectId,
      name: "Fixture project",
      repositoryUrl: "https://github.com/example/fixture",
      baseBranch: "main",
    },
    0,
  );
  const ready = await createTag(env.DB, account, "ready");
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
        tagIds:
          index === 190 ? [ready!.tag.id] : [tagIds[index % tagIds.length]!],
        projectId: index === 190 ? projectId : null,
      },
      Math.floor(index / 2),
    );
    seeded.push(task!);
  }
  const running = seeded.at(-1)!;
  const runId = crypto.randomUUID();
  expect(
    await claimTaskRun(
      env.DB,
      runner,
      {
        taskId: running.id,
        revision: running.revision,
        runId,
        projectId,
      },
      95,
    ),
  ).toBeTruthy();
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
  expect(first.tasks[0]).toEqual(cached.tasks[0]);
  expect(first.next._tag).toBe("Tasks");
  // The run uses fixture timestamps, so its lease is already expired.
  expect(await (await page(taskRunLeasesPath)).json()).toEqual([]);
  expect(
    (
      await page(taskRunLeasesPath, {
        headers: { [tasksAccountHeader]: "another-account" },
      })
    ).status,
  ).toBe(403);

  const interrupted = new AbortController();
  const read = (signal = new AbortController().signal) =>
    readTaskSnapshot(account, signal);
  let mutation = false;
  let renew = true;
  let versionConflicts = 0;
  const addedId = crypto.randomUUID();
  const edited = seeded[0]!;
  const removed = cached.tasks[0]!;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const response = await page(path, init);
    if (response.ok)
      expect(
        (await response.clone().arrayBuffer()).byteLength,
      ).toBeLessThanOrEqual(taskPageByteLimit);
    if (response.status === 409) versionConflicts++;
    if (path === tasksPageApi && renew) {
      renew = false;
      expect(
        await updateTaskRun(
          env.DB,
          runner,
          running.id,
          runId,
          {
            phase: "heartbeat",
            activePhase: "setup",
          },
          115,
        ),
      ).toMatchObject({ status: "updated", lease: { runId } });
    }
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

  expect(await read()).toEqual(cached);
  expect(versionConflicts).toBe(0);
  mutation = true;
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

it("reads active leases on initial workspace connection and reconnect without reloading the collection on renewals", async () => {
  const sockets: TestSocket[] = [];
  class TestSocket {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    constructor() {
      sockets.push(this);
    }
    close() {}
  }
  const location = new URL("https://example.com/app/tasks");
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    }),
  );
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("WebSocket", TestSocket);
  const lease = {
    taskId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    expiresAt: 100,
  };
  const paths: string[] = [];
  let persisted = lease;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    paths.push(path);
    if (path !== taskRunLeasesPath) return new Response(null, { status: 503 });
    expect(new Headers(init.headers).get(tasksAccountHeader)).toBe("owner");
    return Response.json([persisted]);
  });
  const received: number[] = [];
  const lifetime = new AbortController();
  const updates = Effect.runPromise(
    changes("owner", true).pipe(
      Stream.runForEach((change) =>
        Effect.sync(() => {
          if (typeof change !== "string" && "taskRunLeases" in change)
            received.push(
              ...change.taskRunLeases.map(({ expiresAt }) => expiresAt),
            );
        }),
      ),
    ),
    { signal: lifetime.signal },
  ).catch(() => {});
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.onopen!();
    await vi.waitFor(() => expect(received).toEqual([100]));
    paths.length = 0;
    sockets[0]!.onmessage!({
      data: JSON.stringify({
        kind: "task-run-lease",
        lease: { ...lease, expiresAt: 200 },
      }),
    });
    await vi.waitFor(() => expect(received).toEqual([100, 200]));
    expect(paths).not.toContain(tasksPageApi);
    expect(paths).not.toContain(latestTaskDeploymentPath);
    expect(paths).not.toContain(taskRunLeasesPath);

    sockets[0]!.onclose!({ code: 1006 });
    persisted = { ...lease, expiresAt: 300 };
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2_000 });
    sockets[1]!.onopen!();
    await vi.waitFor(() => expect(received).toEqual([100, 200, 300]));
    expect(paths.filter((path) => path === taskRunLeasesPath)).toHaveLength(1);
  } finally {
    lifetime.abort();
    await updates;
  }
});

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

const imageFixture = () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const accountId = "owner";
  const taskId = crypto.randomUUID();
  const image = (imageId = crypto.randomUUID()) => ({
    accountId,
    taskId,
    version: 1,
    imageId,
  });
  const snapshot = async (version: number, ids: string[] | null) =>
    tasksCache.write(
      accountId,
      {
        version,
        tasks: ids
          ? [
              makeTask({
                id: taskId,
                description: ids
                  .map((id) => taskScreenshotMarkdown(taskId, id, "Fixture"))
                  .join("\n\n"),
              }),
            ]
          : [],
        tags: [],
      },
      new AbortController().signal,
    );
  const current = () => true;
  type Image = ReturnType<typeof image>;
  const begin = async (target: Image) => {
    const lease = await beginTaskImageRead(target, current);
    expect(lease).not.toBeNull();
    return lease!;
  };
  const body = new Blob(["fixture"], { type: "image/png" });
  const read = async (target: Image) =>
    resolveTaskImage(
      target,
      await begin(target),
      { kind: "unavailable" },
      current,
    );
  const save = async (
    target: Image,
    data = body,
    lease?: Awaited<ReturnType<typeof begin>>,
  ) =>
    resolveTaskImage(
      target,
      lease ?? (await begin(target)),
      { kind: "loaded", body: data },
      current,
    );
  return { image, snapshot, body, begin, current, read, save };
};

it("keeps a warm screenshot through transient failures and invalidates only the confirmed 404", async () => {
  const { image, snapshot, body, begin, current, read, save } = imageFixture();
  const linked = image();
  const other = image();
  await snapshot(1, [linked.imageId, other.imageId]);
  expect(await read(linked)).toBeNull();
  await save(linked);
  expect(await (await read(linked))?.text()).toBe("fixture");
  const pending = await begin(linked);
  const unrelated = await begin(other);
  await resolveTaskImage(
    linked,
    await begin(linked),
    { kind: "missing" },
    current,
  );
  expect(await save(linked, body, pending)).toBeNull();
  expect(await read(linked)).toBeNull();
  expect(await save(other, body, unrelated)).toBe(body);
});

it("prunes unlinked and deleted task images and prevents late responses after cleanup", async () => {
  const { image, snapshot, body, begin, current, read, save } = imageFixture();
  const unlinked = image();
  const deleted = image();
  await snapshot(1, [unlinked.imageId, deleted.imageId]);
  await save(unlinked);
  await save(deleted);
  const first = await begin(unlinked);
  const second = await begin(deleted);
  await snapshot(2, [deleted.imageId]);
  expect(await save(unlinked, body, first)).toBeNull();
  expect(await beginTaskImageRead(unlinked, current)).toBeNull();
  expect(await (await read(deleted))?.text()).toBe("fixture");
  await snapshot(3, null);
  expect(await save(deleted, body, second)).toBeNull();
  await snapshot(4, [unlinked.imageId, deleted.imageId]);
  expect(await read(unlinked)).toBeNull();
  expect(await read(deleted)).toBeNull();
  const pending = await begin(unlinked);
  await tasksCache.clear("another-account");
  await snapshot(1, [unlinked.imageId]);
  await begin(unlinked);
  expect(await save(unlinked, body, pending)).toBeNull();
  const lease = await begin(unlinked);
  expect(
    await resolveTaskImage(
      unlinked,
      lease,
      { kind: "loaded", body },
      () => false,
    ),
  ).toBeNull();
  expect(await read(unlinked)).toBeNull();
});

it("renders an oversized response without saving it and evicts least recently used bytes", async () => {
  const { image, snapshot, read, save } = imageFixture();
  const images = Array.from({ length: 18 }, () => image());
  await snapshot(
    1,
    images.map(({ imageId }) => imageId),
  );
  const oversize = new Blob([new Uint8Array(taskImageCacheLimit + 1)], {
    type: "image/png",
  });
  expect(await save(images[17]!, oversize)).toBe(oversize);
  expect(await read(images[17]!)).toBeNull();
  const full = new Blob([new Uint8Array(taskImageCacheLimit)], {
    type: "image/jpeg",
  });
  for (const item of images.slice(0, 16)) await save(item, full);
  expect((await read(images[0]!))?.size).toBe(full.size);
  await save(images[16]!, full);
  expect(await read(images[1]!)).toBeNull();
  expect((await read(images[0]!))?.size).toBe(full.size);
});
