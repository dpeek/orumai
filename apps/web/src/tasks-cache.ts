import { createReplicaCache } from "./replica-cache.ts";
import { TaskSnapshot } from "./tasks-contract.ts";

export const tasksCache = createReplicaCache({
  databaseName: "orumai-tasks",
  cacheVersion: 1,
  schema: TaskSnapshot,
  versionOf: (snapshot) => snapshot.version,
});
