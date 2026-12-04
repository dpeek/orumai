import { Client } from "@yielded/sync/client";
import { Effect, Schema } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import { removeCachedDocuments } from "./file-document-cache.ts";
import {
  cacheImagePreview,
  reconcileCachedImagePreviews,
  type ImagePreview,
} from "./file-image-preview-cache.ts";
import { FileIndex, filesApi, removedAuthoredFiles } from "./files-contract.ts";
import { filesIndexCache } from "./files-index-cache.ts";
import {
  FilesIndexSource,
  applyFileIndexChange,
  filesAccountHeader,
} from "./files-sync-contract.ts";
import { replicaStream } from "./replica-stream.ts";

export const cacheConfirmedImagePreview = async (
  accountId: string,
  file: ImagePreview,
  body: Blob,
  version: number,
  generation: string,
  isCurrent: () => boolean,
) => {
  // A local upload or rename can open the detail before its index event arrives.
  const latest = await filesIndexCache.read(accountId).catch(() => null);
  if (latest && latest.version > version) {
    if (
      !latest.files.some(
        (entry) =>
          entry.id === file.id &&
          entry.revision === file.revision &&
          !entry.authored &&
          entry.previewType === file.previewType &&
          entry.size === file.size,
      )
    )
      return;
    version = latest.version;
  }
  await cacheImagePreview(
    accountId,
    file,
    body,
    version,
    generation,
    isCurrent,
  );
};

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

export const filesReplica = (accountId: string) => {
  const sessionChange = readSessionChange();
  const isSameSession = () => readSessionChange() === sessionChange;
  return replicaStream(accountId, {
    source: FilesIndexSource,
    client,
    readCached: async (accountId) => {
      const index = await filesIndexCache.read(accountId);
      if (!isSameSession()) return null;
      if (index)
        void reconcileCachedImagePreviews(
          accountId,
          index,
          isSameSession,
        ).catch(() => {});
      return index;
    },
    cacheConfirmed: async (accountId, index, signal) => {
      const before = await filesIndexCache
        .write(accountId, index, signal, isSameSession)
        .catch(() => undefined);
      const isCurrent = () => !signal.aborted && isSameSession();
      await Promise.allSettled([
        reconcileCachedImagePreviews(accountId, index, isCurrent),
        ...(before
          ? [
              removeCachedDocuments(
                accountId,
                removedAuthoredFiles(before, index),
                index.version,
                isCurrent,
              ),
            ]
          : []),
      ]);
    },
    readCurrent: (id) => readFiles(id).pipe(Effect.timeout("5 seconds")),
    authoritativeUpdate: (snapshot) => ({ kind: "snapshot", snapshot }),
    versionOf: (index) => index.version,
  });
};
