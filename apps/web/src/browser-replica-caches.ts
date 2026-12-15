import { clearCalendarCache } from "./calendar-cache.ts";
import { Effect } from "effect";
import {
  clearCachedDocuments,
  dropCachedDocuments,
} from "./file-document-cache.ts";
import {
  clearCachedImagePreviews,
  dropCachedImagePreviews,
} from "./file-image-preview-cache.ts";
import { dropScopedItemCache, itemCache } from "./item-cache.ts";
import {
  itemsAccessChangedStatus,
  type ItemSource,
} from "./item-sync-contract.ts";
import { replicaScope, revokeScope } from "./replica-scope.ts";
import { browserCacheStore, requestResult } from "./replica-cache.ts";

// Older tabs can still use these indexes. Clear by account key without
// reading their contents or creating them on a fresh installation.
const clearLegacyIndex = async (database: string, keep?: string) => {
  const databases = await indexedDB.databases?.().catch(() => undefined);
  if (databases && !databases.some(({ name }) => name === database)) return;
  await browserCacheStore(database)("readwrite", async (store) => {
    if (keep === undefined) return requestResult(store.clear());
    const keys = await requestResult(store.getAllKeys());
    await Promise.all(
      keys
        .filter(
          (key) =>
            key !== keep &&
            // The retired Tasks cache kept screenshots at [accountId].
            (database !== "orumai-tasks" || indexedDB.cmp(key, [keep]) !== 0),
        )
        .map((key) => requestResult(store.delete(key))),
    );
  });
};

export const clearReplicaCaches = (keep?: string) =>
  Effect.promise(() =>
    Promise.allSettled([
      clearCalendarCache(keep),
      clearLegacyIndex("orumai-saved-links-v1", keep),
      clearLegacyIndex("orumai-files-index", keep),
      itemCache.clear(keep),
      clearLegacyIndex("orumai-tasks", keep),
      clearCachedDocuments(keep),
      clearCachedImagePreviews(keep),
    ]),
  ).pipe(Effect.asVoid);

export const invalidateReplicaScope = (
  accountId: string,
  source: ItemSource,
) => {
  const scope = replicaScope(accountId, source);
  revokeScope(scope);
  return Promise.allSettled([
    dropScopedItemCache(accountId, source),
    dropCachedDocuments(scope),
    dropCachedImagePreviews(scope),
  ]);
};

export const checkReplicaAccess = (
  response: Response,
  accountId: string,
  source?: ItemSource,
) => {
  if (response.status === itemsAccessChangedStatus && source) {
    void invalidateReplicaScope(accountId, source);
    throw new Error("Workspace access changed");
  }
};
