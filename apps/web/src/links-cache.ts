import { LinksSnapshot } from "./links-sync-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";
import { replicaFormats } from "./replica-formats.ts";

export const {
  read: readCachedLinks,
  write: cacheConfirmedLinks,
  clear: clearCachedLinks,
} = createReplicaCache({
  databaseName: "orumai-saved-links-v1",
  cacheVersion: replicaFormats.links.cacheVersion,
  legacyCacheVersion: 1,
  schema: LinksSnapshot,
  versionOf: (snapshot) => snapshot.sequence,
});
