import { expect, it, vi } from "@effect/vitest";
import { planningQueued } from "../../apps/web/src/decisions-contract.ts";
import { filesChanged } from "../../apps/web/src/files-contract.ts";
import {
  itemRelationsChanged,
  taskDependenciesChanged,
} from "../../apps/web/src/item-relations-contract.ts";
import { tagsChanged } from "../../apps/web/src/items-contract.ts";
import { tasksChanged } from "../../apps/web/src/tasks-contract.ts";
import { taskRunnerEventsPath } from "../../apps/web/src/workspace-change-contract.ts";
import { watchTaskQueue } from "./watch-queue.ts";

it("wakes every project for dependencies and task changes, coalesces active work, and checks on reconnect", async () => {
  const token = "runner-fixture";
  let peer: Bun.ServerWebSocket<undefined> | undefined;
  const upgrades = vi.fn();
  using listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (
        new URL(request.url).pathname !== taskRunnerEventsPath ||
        request.headers.get("authorization") !== `Bearer ${token}`
      )
        return new Response(null, { status: 403 });
      upgrades();
      if (!server.upgrade(request)) return new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) {
        peer = socket;
      },
      message() {},
    },
  });
  const shutdown = new AbortController();
  const release = Promise.withResolvers<void>();
  const check = vi.fn(async () => undefined);
  const otherProject = vi.fn(async () => undefined);
  const watcher = watchTaskQueue({
    origin: listener.url.origin,
    token,
    signal: shutdown.signal,
    workers: [
      { start: check, failed: vi.fn() },
      { start: otherProject, failed: vi.fn() },
    ],
  });
  const waitForCheck = (count: number) =>
    vi.waitFor(() => expect(check).toHaveBeenCalledTimes(count), {
      timeout: 2_500,
      interval: 10,
    });
  try {
    await waitForCheck(2);

    // Editing a dependency or completing its prerequisite can release work
    // in a different project, including one that's currently idle.
    peer!.send(taskDependenciesChanged);
    await waitForCheck(3);
    expect(otherProject).toHaveBeenCalledTimes(3);
    check.mockImplementationOnce(async () => {
      await release.promise;
    });

    peer!.send(tasksChanged);
    await waitForCheck(4);
    expect(otherProject).toHaveBeenCalledTimes(4);
    peer!.send(tasksChanged);
    peer!.send(tagsChanged);
    peer!.send(tasksChanged);
    await Bun.sleep(25);
    expect(check).toHaveBeenCalledTimes(4);
    release.resolve();
    await waitForCheck(5);

    peer!.send(filesChanged);
    peer!.send(itemRelationsChanged);
    await Bun.sleep(25);
    expect(check).toHaveBeenCalledTimes(5);
    peer!.send(tagsChanged);
    await waitForCheck(6);
    peer!.send(planningQueued);
    await waitForCheck(7);

    peer!.close();
    await waitForCheck(8);
    expect(upgrades).toHaveBeenCalledTimes(2);
  } finally {
    shutdown.abort();
    release.resolve();
    await watcher;
  }
});

it("checks immediately at startup and falls back when no notification arrives", async () => {
  using listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 503 }),
  });
  const shutdown = new AbortController();
  const check = vi.fn(async () => undefined);
  const watcher = watchTaskQueue({
    origin: listener.url.origin,
    token: "runner-fixture",
    signal: shutdown.signal,
    workers: [{ start: check, failed: vi.fn() }],
    fallbackMs: 200,
  });
  try {
    await Promise.resolve();
    expect(check).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  } finally {
    shutdown.abort();
    await watcher;
  }
});

it("keeps four sessions per project and refills capacity independently", async () => {
  using listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 503 }),
  });
  const shutdown = new AbortController();
  const project = () => {
    const jobs = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
    const pending = jobs.slice();
    const start = vi.fn(async () => {
      const job = pending.shift();
      if (job) return { done: job.promise };
    });
    return { jobs, pending, start, failed: vi.fn() };
  };
  const first = project();
  const second = project();
  const watcher = watchTaskQueue({
    origin: listener.url.origin,
    token: "runner-fixture",
    signal: shutdown.signal,
    workers: [first, second],
  });
  try {
    await vi.waitFor(() => {
      expect(first.start).toHaveBeenCalledTimes(4);
      expect(second.start).toHaveBeenCalledTimes(4);
    });
    expect(first.pending).toEqual([first.jobs[4]]);
    expect(second.pending).toEqual([second.jobs[4]]);
    second.jobs[1]!.resolve();
    await vi.waitFor(() => expect(second.start).toHaveBeenCalledTimes(5));
    expect(first.start).toHaveBeenCalledTimes(4);
    shutdown.abort();
    const finished = vi.fn();
    void watcher.then(finished);
    first.jobs[0]!.resolve();
    await Bun.sleep(0);
    expect(first.start).toHaveBeenCalledTimes(4);
    expect(finished).not.toHaveBeenCalled();
  } finally {
    shutdown.abort();
    [...first.jobs, ...second.jobs].forEach(({ resolve }) => resolve());
    await watcher;
  }
});
