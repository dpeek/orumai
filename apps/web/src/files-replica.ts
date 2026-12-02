import { Client } from "@yielded/sync/client";
import { Effect, Schema } from "effect";
import { FileIndex, filesApi } from "./files-contract.ts";
import {
  FilesIndexSource,
  applyFileIndexChange,
  filesAccountHeader,
} from "./files-sync-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";
import { replicaStream } from "./replica-stream.ts";

const cache = createReplicaCache({
  databaseName: "orumai-files-index",
  // Bump for incompatible changes to cached file metadata.
  cacheVersion: 1,
  schema: FileIndex,
  versionOf: (index) => index.version,
});
export const clearCachedFilesIndex = cache.clear;

const definition = Client.definition(FilesIndexSource, {
  applyEvent: applyFileIndexChange,
});
const client = Client.make(definition, {
  persistence: { mode: "volatile" },
  snapshotRecovery: "on-gap",
});
const decodeIndex = Schema.decodeUnknownSync(FileIndex);

const readFiles = (accountId: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(filesApi, {
      signal,
      cache: "no-store",
      headers: { [filesAccountHeader]: accountId },
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error("Could not load files");
    return decodeIndex(await response.json());
  });

export const filesReplica = (accountId: string) =>
  replicaStream(accountId, {
    source: FilesIndexSource,
    client,
    readCached: cache.read,
    cacheConfirmed: cache.write,
    readCurrent: readFiles,
    versionOf: (index) => index.version,
  });
