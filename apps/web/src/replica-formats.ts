// Each of these stores is a projection of D1. A storage version bump starts
// a new Durable Object under the same binding and seeds it from D1.
export const replicaFormats = {
  tasks: { storageVersion: 1, cacheVersion: 2, namespace: "tasks-version" },
  files: { storageVersion: 1, cacheVersion: 3, namespace: "files-index-v2" },
  links: { storageVersion: 0, cacheVersion: 1, namespace: "saved-links-v1" },
} as const;

export type ReplicaKind = keyof typeof replicaFormats;

export const replicaObjectName = (
  kind: ReplicaKind,
  accountId: string,
  version: number = replicaFormats[kind].storageVersion,
) => (version === 0 ? accountId : `${accountId}:${version}`);

export const replicaAccountId = (name: string | undefined) =>
  name?.split(":")[0];
