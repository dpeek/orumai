import { FileIndex } from "./files-contract.ts";
import { createReplicaCache } from "./replica-cache.ts";
import { replicaFormats } from "./replica-formats.ts";

export const filesIndexCache = createReplicaCache({
  databaseName: "orumai-files-index",
  cacheVersion: replicaFormats.files.cacheVersion,
  schema: FileIndex,
  versionOf: (index) => index.version,
});
