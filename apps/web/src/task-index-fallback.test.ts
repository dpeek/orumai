import { afterEach, expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect, Stream } from "effect";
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
import {
  readTaskSnapshot,
  needsTaskFallback,
  taskIndexFallback,
} from "./task-index-fallback.ts";
import { refreshItems } from "./item-replica.ts";
import { itemsFallbackHeader } from "./item-sync-contract.ts";
import {
  latestTaskDeploymentPath,
  taskRunLeasesPath,
} from "./task-run-contract.ts";
import { taskPageByteLimit, tasksPageApi } from "./task-page-contract.ts";
import { changes } from "./workspace-changes.ts";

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
    expect(new Headers(init.headers).get(itemsFallbackHeader)).toBe("1");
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
  if (current === "session-expired")
    throw new Error("Unexpected session expiry");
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
  vi.stubGlobal("fetch", page);
  expect(await read()).toEqual(current);
  expect(
    await readTaskSnapshot("another-account", new AbortController().signal),
  ).toBe("session-expired");
});

afterEach(() => vi.unstubAllGlobals());

it("waits for a cold start and falls back only for incomplete or unavailable task data", () => {
  const empty = { version: 4, tasksVersion: 0, items: [], relations: [] };
  expect(needsTaskFallback(null, false)).toBe(false);
  expect(needsTaskFallback(empty, false)).toBe(false);
  expect(needsTaskFallback(empty, true)).toBe(true);
  expect(needsTaskFallback({ ...empty, tasksVersion: null }, false)).toBe(true);
  expect(needsTaskFallback({ ...empty, tagsComplete: false }, false)).toBe(
    true,
  );
  expect(
    needsTaskFallback({ version: 4, items: [], relations: [] }, false),
  ).toBe(true);
});

it("checks the paged fallback on the same invalidations and stops when access expires", async () => {
  vi.stubGlobal("window", { setInterval: vi.fn(), clearInterval: vi.fn() });
  const first = { version: 5, tags: [], tasks: [] };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...first, next: null }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const changes = await Effect.runPromise(
    taskIndexFallback("owner").pipe(
      Stream.tap(() => Effect.sync(() => refreshItems("owner"))),
      Stream.runCollect,
    ),
  );
  expect(changes).toEqual([first, "session-expired"]);
  expect(request).toHaveBeenCalledTimes(2);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe(tasksPageApi);
    expect(new Headers(init.headers).get(tasksAccountHeader)).toBe("owner");
    expect(new Headers(init.headers).get(itemsFallbackHeader)).toBe("1");
    expect(init.cache).toBe("no-store");
  }
  expect(window.clearInterval).toHaveBeenCalledOnce();
});

it("skips later pages of an unchanged fallback snapshot", async () => {
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      version: 5,
      tags: [],
      tasks: [],
      next: { _tag: "Tags", nameKey: null },
    }),
  );
  vi.stubGlobal("fetch", request);
  expect(
    await readTaskSnapshot("owner", new AbortController().signal, 5),
  ).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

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
    expect(new Headers(init.headers).has(itemsFallbackHeader)).toBe(false);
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
