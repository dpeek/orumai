import { workspaceContentAccess } from "./workspace-access.ts";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import {
  contentCreationGuard,
  type ResolvedContentScope,
} from "./content-scope.ts";

export type AccountObjectBucket = "vault" | "photo" | "file";

// Reserve a key before crossing from D1 to R2. Deletion removes the account
// atomically and waits for outstanding puts before sweeping its objects.
export const withAccountObjectWrite = async <A>(
  db: D1Database,
  account: string,
  bucket: AccountObjectBucket,
  key: string,
  write: () => Promise<A>,
): Promise<A> => {
  const id = crypto.randomUUID();
  const lease = await db
    .prepare(
      `INSERT INTO account_object_writes (id, account_id, bucket, key, expires_at)
     SELECT ?1, id, ?3, ?4, ?5 FROM accounts WHERE id = ?2 AND active = 1
     RETURNING id`,
    )
    .bind(id, account, bucket, key, Date.now() + 5 * 60_000)
    .first();
  if (!lease) throw new Error("Account unavailable");
  try {
    return await write();
  } finally {
    await db
      .prepare("DELETE FROM account_object_writes WHERE id = ?")
      .bind(id)
      .run();
  }
};

export const putImmutableFileObject = (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  key: string,
  bytes: Uint8Array | ArrayBuffer,
  mediaType: string,
) =>
  withAccountObjectWrite(db, account, "file", key, () =>
    bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: mediaType },
    }),
  );

// File reservations are workspace-owned. Initial workspaces also lease the
// put through the account table for the previous Worker's deletion sweep.
export const putWorkspaceFileObject = async (
  db: D1Database,
  bucket: R2Bucket,
  scope: ResolvedContentScope,
  itemId: string,
  {
    key,
    bytes,
    mediaType,
    fingerprint,
  }: {
    key: string;
    bytes: Uint8Array | ArrayBuffer;
    mediaType?: string;
    fingerprint?: string;
  },
) => {
  const guard = contentCreationGuard(scope);
  const reservation = await db
    .prepare(
      `SELECT 1 FROM workspace_file_objects WHERE workspace_id = ?1 AND item_id = ?2
       AND key = ?3 AND state = 'pending' AND ${workspaceContentAccess("?1", "?4")}
       AND (${guard.sql})`,
    )
    .bind(scope.workspaceId, itemId, key, scope.accountId, ...guard.bindings)
    .first();
  if (!reservation) throw new Error("Workspace file reservation unavailable");
  const put = () =>
    bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      ...(fingerprint === undefined ? {} : { customMetadata: { fingerprint } }),
      ...(mediaType === undefined
        ? {}
        : { httpMetadata: { contentType: mediaType } }),
    });
  return scope.column === "account_id"
    ? withAccountObjectWrite(db, scope.id, "file", key, put)
    : put();
};
