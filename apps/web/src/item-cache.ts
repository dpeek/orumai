import { ItemIndex, mergeItemCoverage } from "./item-sync-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";
import { taskImageSidecar } from "./task-image-sidecar.ts";

export const itemCache = createReplicaCache({
  databaseName: "orumai-item-index",
  // Project fields are optional on old caches. Keep confirmed data available
  // offline until the first format 5 replay can replace it atomically.
  cacheVersion: 5,
  schema: ItemIndex,
  mergeEqualVersion: mergeItemCoverage,
  versionOf: (index) => index.version,
  sidecar: taskImageSidecar,
});
