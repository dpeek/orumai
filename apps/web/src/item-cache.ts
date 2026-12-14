import { ItemIndex, mergeItemCoverage } from "./item-sync-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";
import { taskImageSidecar } from "./task-image-sidecar.ts";

export const itemCache = createReplicaCache({
  databaseName: "orumai-item-index",
  // Replay once to load full details for unchanged tasks.
  cacheVersion: 5,
  schema: ItemIndex,
  mergeEqualVersion: mergeItemCoverage,
  versionOf: (index) => index.version,
  sidecar: taskImageSidecar,
});
