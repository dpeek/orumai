import { LinksSnapshot } from "./links-sync-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";

export const {
  read: readCachedLinks,
  write: cacheConfirmedLinks,
  clear: clearCachedLinks,
} = createReplicaCache({
  databaseName: "orumai-saved-links-v1",
  // Bump for incompatible cache changes, including ones that still decode.
  cacheVersion: 1,
  legacyCacheVersion: 1,
  schema: LinksSnapshot,
  versionOf: (snapshot) => snapshot.sequence,
});
