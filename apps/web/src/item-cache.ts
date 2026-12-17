import {
  ItemIndex,
  mergeItemCoverage,
  sameItemSource,
  type ItemSource,
} from "./item-sync-contract.ts";
import { createReplicaCache, requestResult } from "./replica-cache.ts";
import {
  cacheViewer,
  parseReplicaScope,
  replicaScope,
  scopeRevoked,
} from "./replica-scope.ts";
import { moveCachedDocuments } from "./file-document-cache.ts";
import { moveCachedImagePreviews } from "./file-image-preview-cache.ts";
import { taskImageSidecar, taskImagesKey } from "./task-image-sidecar.ts";

export const itemCache = createReplicaCache({
  databaseName: "orumai-item-index",
  // Keep the previous confirmed snapshot until the new feed replay succeeds.
  cacheVersion: 6,
  previousCacheVersion: 5,
  schema: ItemIndex,
  mergeEqualVersion: mergeItemCoverage,
  sameVersionDomain: (cached, incoming) =>
    cached.format === incoming.format &&
    (incoming.source
      ? sameItemSource(cached.source, incoming.source)
      : !cached.source),
  versionOf: (index) => index.version,
  sidecar: taskImageSidecar,
  viewerOfKey: (key) => cacheViewer(Array.isArray(key) ? key[0] : key),
});

// A replay can finish at a lower cursor after a Worker rollback. Replace
// only the snapshot that the replay started from if another tab has synced.
export const replaceReplayedItemCache = (
  previous: ItemIndex | null,
  next: ItemIndex,
  rewind = false,
) =>
  previous && (rewind || previous.format !== next.format)
    ? (cached: ItemIndex) =>
        cached.version === previous.version &&
        cached.format === previous.format &&
        (previous.source
          ? sameItemSource(cached.source, previous.source)
          : !cached.source)
    : undefined;

const initialKey = (accountId: string) => [accountId, "initial"];

export const readInitialItemCache = (accountId: string) =>
  itemCache.withStore("readonly", async (store) => {
    const bound: unknown = await requestResult(
      store.get(initialKey(accountId)),
    );
    if (typeof bound === "string") {
      if (parseReplicaScope(bound)?.[0] !== accountId || scopeRevoked(bound))
        return null;
      const snapshot = await itemCache.readInStore(store, bound);
      return snapshot?.source?.initial &&
        replicaScope(accountId, snapshot.source) === bound &&
        !scopeRevoked(bound)
        ? snapshot
        : null;
    }
    const legacy = await itemCache.readInStore(store, accountId);
    return legacy?.source &&
      (!legacy.source.initial ||
        scopeRevoked(replicaScope(accountId, legacy.source)))
      ? null
      : legacy;
  });

export const readScopedItemCache = async (
  accountId: string,
  source: ItemSource,
) => {
  const scope = replicaScope(accountId, source);
  if (scopeRevoked(scope)) return null;
  const snapshot = await itemCache.read(scope);
  return !scopeRevoked(scope) && sameItemSource(snapshot?.source, source)
    ? snapshot
    : null;
};

export const writeScopedItemCache = async (
  accountId: string,
  source: ItemSource,
  snapshot: ItemIndex,
  signal: AbortSignal,
  current: () => boolean,
  migrate: boolean,
  replace?: (cached: ItemIndex) => boolean,
) => {
  if (!sameItemSource(snapshot.source, source))
    throw new Error("Snapshot belongs to a different workspace grant");
  const scope = replicaScope(accountId, source);
  const live = () => current() && !signal.aborted && !scopeRevoked(scope);
  await itemCache.write(
    scope,
    snapshot,
    signal,
    live,
    source.initial ? [accountId] : [],
    source.initial ? initialKey(accountId) : undefined,
    replace,
  );
  if (source.initial && migrate && live()) {
    await Promise.allSettled([
      moveCachedDocuments(accountId, scope, live),
      moveCachedImagePreviews(accountId, scope, live),
      itemCache.withStore("readwrite", async (store) => {
        const [legacy, existing] = await Promise.all([
          requestResult(store.get(taskImagesKey(accountId))),
          requestResult(store.get(taskImagesKey(scope))),
        ]);
        if (!live() || legacy === undefined) return;
        if (existing === undefined) store.put(legacy, taskImagesKey(scope));
        store.delete(taskImagesKey(accountId));
      }),
    ]);
  }
};

export const dropScopedItemCache = (accountId: string, source: ItemSource) => {
  const scope = replicaScope(accountId, source);
  return itemCache.withStore("readwrite", async (store) => {
    const bound = source.initial
      ? await requestResult(store.get(initialKey(accountId)))
      : null;
    const legacy =
      source.initial && bound === undefined
        ? await itemCache.readInStore(store, accountId)
        : null;
    if (source.initial && bound === undefined)
      store.put(scope, initialKey(accountId));
    await Promise.all([
      requestResult(store.delete(scope)),
      requestResult(store.delete(taskImagesKey(scope))),
      ...(source.initial &&
      bound === undefined &&
      (!legacy?.source || sameItemSource(legacy.source, source))
        ? [
            requestResult(store.delete(accountId)),
            requestResult(store.delete(taskImagesKey(accountId))),
          ]
        : []),
    ]);
  });
};

export const cachedItemScopes = (accountId: string) =>
  itemCache.withStore("readonly", async (store) => {
    const [keys, initial] = await Promise.all([
      requestResult(store.getAllKeys()),
      requestResult(store.get(initialKey(accountId))),
    ]);
    return keys.flatMap((key) => {
      const scope = parseReplicaScope(key);
      return scope?.[0] === accountId
        ? [
            {
              workspaceId: scope[1],
              accessRevision: scope[2],
              initial: key === initial,
            },
          ]
        : [];
    });
  });
