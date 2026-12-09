import { Client } from "@yielded/sync/client";
import { Effect, Schema } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import type { Tag } from "./items-contract.ts";
import { replicaStream } from "./replica-stream.ts";
import { tasksCache } from "./tasks-cache.ts";
import { TaskRunLeases, taskRunLeasesPath } from "./task-run-contract.ts";
import {
  type Task,
  type TaskSnapshot,
  tasksAccountHeader,
} from "./tasks-contract.ts";
import {
  TaskPage,
  TaskVersionSource,
  tasksPageApi,
} from "./tasks-sync-contract.ts";

const client = Client.make(
  Client.definition(TaskVersionSource, {
    applyEvent: (current, update) =>
      update.version > current.version ? update : current,
  }),
  { persistence: { mode: "volatile" }, snapshotRecovery: "on-gap" },
);
const decodePage = Schema.decodeUnknownSync(TaskPage);
const decodeLeases = Schema.decodeUnknownSync(TaskRunLeases);

export const readTaskRunLeases = async (
  accountId: string,
  signal: AbortSignal,
) => {
  const response = await fetch(taskRunLeasesPath, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    cache: "no-store",
    headers: { [tasksAccountHeader]: accountId },
  });
  return response.ok ? decodeLeases(await response.json()) : [];
};

export const readTaskSnapshot = async (
  accountId: string,
  signal: AbortSignal,
): Promise<typeof TaskSnapshot.Type | null> => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const tasks: Task[] = [];
    const tags: Tag[] = [];
    let page: TaskPage | undefined;
    while (true) {
      const query = page
        ? "?" +
          new URLSearchParams({
            version: String(page.version),
            after: JSON.stringify(page.next),
          })
        : "";
      const response = await fetch(tasksPageApi + query, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        cache: "no-store",
        headers: { [tasksAccountHeader]: accountId },
      });
      if (response.status === 401 || response.status === 403) return null;
      if (response.status === 409) break;
      if (!response.ok) throw new Error("Could not load tasks");
      const next = decodePage(await response.json());
      if (page && next.version !== page.version)
        throw new Error("Task collection changed between pages");
      tasks.push(...next.tasks);
      tags.push(...next.tags);
      page = next;
      // A partial load never reaches the UI or the account's offline cache.
      if (!page.next) {
        signal.throwIfAborted();
        return { version: page.version, tasks, tags };
      }
    }
  }
  throw new Error("Task collection kept changing while loading");
};

export const tasksReplica = (accountId: string) => {
  const session = readSessionChange();
  const isCurrent = () => readSessionChange() === session;
  return replicaStream(accountId, {
    source: TaskVersionSource,
    client,
    readCached: async (id) => {
      const snapshot = await tasksCache.read(id);
      return isCurrent() ? snapshot : null;
    },
    cacheConfirmed: (id, snapshot, signal) =>
      tasksCache.write(id, snapshot, signal, isCurrent),
    readCurrent: (id) =>
      Effect.tryPromise(async (signal) => {
        const snapshot = await readTaskSnapshot(id, signal);
        if (!isCurrent()) throw new Error("Task session changed while loading");
        return snapshot;
      }),
    authoritativeUpdate: ({ version }) => ({ kind: "version", version }),
    versionOf: (snapshot) => snapshot.version,
  });
};
