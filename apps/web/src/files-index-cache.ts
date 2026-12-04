import { FileIndex } from "./files-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";

export const filesIndexCache = createReplicaCache({
  databaseName: "orumai-files-index",
  // Bump for incompatible changes to cached file metadata.
  cacheVersion: 2,
  schema: FileIndex,
  versionOf: (index) => index.version,
});
