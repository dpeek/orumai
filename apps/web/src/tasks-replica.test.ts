import { afterEach, expect, it, vi } from "@effect/vitest";
import { IDBFactory } from "fake-indexeddb";
import { createReplicaCache } from "./replica-cache.ts";
import { TaskSnapshot, type Task } from "./tasks-contract.ts";
import { clearCachedTasks } from "./tasks-replica.ts";
import {
  applyTaskSnapshotChange,
  taskSnapshotChange,
} from "./tasks-sync-contract.ts";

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

it("replays task and tag changes by ID and detects runner updates at the same edit revision", () => {
  const tag = { id: crypto.randomUUID(), name: "Alpha" };
  const obsoleteTag = { id: crypto.randomUUID(), name: "Beta" };
  const removed = makeTask({ status: "canceled", updatedAt: 5 });
  const complete = makeTask({
    status: "completed",
    updatedAt: 4,
    assignee: null,
  });
  const running = makeTask({
    status: "in-progress",
    assignee: "oru",
    tagIds: [tag.id],
    latestRun: {
      id: crypto.randomUUID(),
      phase: "setup",
      startedAt: 1,
      updatedAt: 1,
      expiresAt: 50,
      finishedAt: null,
      outcome: null,
      summary: null,
      reason: null,
      deploymentUrl: null,
    },
  });
  const advanced = {
    ...running,
    latestRun: {
      ...running.latestRun!,
      phase: "checks" as const,
      updatedAt: 2,
    },
  };
  const review = makeTask({ status: "in-review", updatedAt: 8 });
  const renamed = { ...tag, name: "Final" };
  const before = {
    version: 5,
    tasks: [removed, complete, running],
    tags: [tag, obsoleteTag],
  };
  const after = {
    version: 11,
    tasks: [review, complete, advanced],
    tags: [renamed],
  };
  const change = taskSnapshotChange(before, after);
  expect(change).toEqual({
    version: 11,
    tasks: [review, advanced],
    removedTasks: [removed.id],
    tags: [renamed],
    removedTags: [obsoleteTag.id],
  });
  const applied = applyTaskSnapshotChange(before, change);
  expect(applied).toEqual(after);
  expect(applyTaskSnapshotChange(applied, change)).toBe(applied);
  expect(applyTaskSnapshotChange(applied, { ...change, version: 8 })).toBe(
    applied,
  );
});

afterEach(() => vi.unstubAllGlobals());

it("keeps a confirmed empty account and protects account cleanup from late snapshots", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const cache = createReplicaCache({
    databaseName: "orumai-tasks",
    cacheVersion: 1,
    schema: TaskSnapshot,
    versionOf: (snapshot) => snapshot.version,
  });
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
  await clearCachedTasks("pilot");
  await late;
  expect(await cache.read("pilot")).toEqual(empty);
  expect(await cache.read("owner")).toBeNull();

  await clearCachedTasks();
  await cache.write("owner", owner, signal.signal, () => current);
  expect(await cache.read("owner")).toBeNull();
  expect(await cache.read("pilot")).toBeNull();
});
