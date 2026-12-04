import { Client } from "@yielded/sync/client";
import { Effect, Schema } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import { replicaStream } from "./replica-stream.ts";
import { tasksCache } from "./tasks-cache.ts";
import {
  TaskSnapshot,
  tasksAccountHeader,
  tasksApi,
} from "./tasks-contract.ts";
import {
  TaskSnapshotSource,
  applyTaskSnapshotChange,
} from "./tasks-sync-contract.ts";

const client = Client.make(
  Client.definition(TaskSnapshotSource, {
    applyEvent: applyTaskSnapshotChange,
  }),
  { persistence: { mode: "volatile" }, snapshotRecovery: "on-gap" },
);
const decodeSnapshot = Schema.decodeUnknownSync(TaskSnapshot);

const readCurrent = (accountId: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(tasksApi, {
      signal,
      cache: "no-store",
      headers: { [tasksAccountHeader]: accountId },
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error("Could not load tasks");
    return decodeSnapshot(await response.json());
  });

export const tasksReplica = (accountId: string) => {
  const session = readSessionChange();
  const isCurrent = () => readSessionChange() === session;
  return replicaStream(accountId, {
    source: TaskSnapshotSource,
    client,
    readCached: async (id) => {
      const snapshot = await tasksCache.read(id);
      return isCurrent() ? snapshot : null;
    },
    cacheConfirmed: (id, snapshot, signal) =>
      tasksCache.write(id, snapshot, signal, isCurrent),
    readCurrent,
    versionOf: (snapshot) => snapshot.version,
  });
};
