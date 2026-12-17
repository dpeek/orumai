import { workspaceContentAccess } from "./workspace-access.ts";
import {
  putImmutableFileObject,
  withAccountObjectWrite,
} from "./account-object-writes.ts";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import {
  type TaskAttachment,
  taskAttachmentObjectKey,
} from "../task-attachment-contract.ts";
import type { WorkspaceActor } from "../tasks-contract.ts";
import { claimed, claimedIn } from "./items-store.ts";
import {
  contentCreationGuard,
  resolveContentScope,
  type ContentScope,
  type ResolvedContentScope,
} from "./content-scope.ts";
import type { CreationScope } from "./creation-destination.ts";
import { initialWorkspace, type SoupTables } from "./soup-scope.ts";

const columns =
  "id, name, media_type AS mediaType, size, created_at AS createdAt";
const visible = "state = 'ready' AND inline_delete_after IS NULL";
const pendingLifetime = 60 * 60_000;
const imageUndoWindow = 60 * 60_000;

// Re-evaluate the editor grant in the statement that uses it. The reservation
// and the final publish can be separated by a long object upload.
const attachmentGuard = (scope: ResolvedContentScope) => {
  const guard = contentCreationGuard(scope);
  return {
    sql: `${workspaceContentAccess("?", "?")} AND (${guard.sql})`,
    bindings: [scope.workspaceId, scope.accountId, ...guard.bindings],
  };
};

export const listTaskAttachments = async (
  db: D1Database,
  collection: ContentScope,
  taskId: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const guard = attachmentGuard(scope);
  const { results } = await db
    .prepare(
      `SELECT ${columns} FROM workspace_task_attachments
       WHERE workspace_id = ? AND task_id = ? AND ${visible} AND ${guard.sql}
       ORDER BY created_at, id`,
    )
    .bind(scope.workspaceId, taskId, ...guard.bindings)
    .all<TaskAttachment>();
  return results;
};

export const taskAttachmentsByIdsStatement = (
  db: D1Database,
  account: string,
  taskIds: readonly string[],
) =>
  db
    .prepare(
      `SELECT task_id AS taskId, ${columns} FROM workspace_task_attachments
       WHERE workspace_id = (${initialWorkspace}) AND ${visible}
       AND task_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id`,
    )
    .bind(account, JSON.stringify(taskIds));

const getAttachment = (
  db: D1Database,
  scope: ResolvedContentScope,
  taskId: string,
  id: string,
) => {
  const guard = attachmentGuard(scope);
  return db
    .prepare(
      `SELECT ${columns}, object_id AS objectId, object_key AS objectKey
       FROM workspace_task_attachments
       WHERE workspace_id = ? AND task_id = ? AND id = ? AND ${guard.sql}
         AND ((state = 'staged' AND object_id IS NULL) OR (${visible}))`,
    )
    .bind(scope.workspaceId, taskId, id, ...guard.bindings)
    .first<TaskAttachment & { objectId: string | null; objectKey: string }>();
};

export const readTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  taskId: string,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const stored = await getAttachment(db, scope, taskId, id);
  if (!stored) return null;
  const { objectId: _, objectKey, ...attachment } = stored;
  const object = await bucket.get(objectKey);
  if (!object) return null;
  if (
    scope.prefix &&
    (await getAttachment(db, scope, taskId, id))?.objectKey !== objectKey
  ) {
    await object.body?.cancel();
    return null;
  }
  return { attachment, object };
};

export const createTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  taskId: string,
  metadata: Pick<TaskAttachment, "name" | "mediaType">,
  bytes: ArrayBuffer,
  now: number,
  id: string = crypto.randomUUID(),
  inline = false,
  destination?: CreationScope,
) => {
  // Only the private creation flow supplies a separate destination. A
  // shared editor is already pinned to the existing task's workspace.
  if (
    destination &&
    (!destination.initial || destination.accountId !== collection)
  )
    return null;
  const scope = await resolveContentScope(db, destination ?? collection);
  const { column, prefix } = scope;
  const guard = attachmentGuard(scope);
  const size = bytes.byteLength;
  // The workspace owns the key even if its owner changes. A new reservation
  // gets a distinct key so late cleanup cannot delete a replacement.
  let key = prefix
    ? `workspace-content/${scope.workspaceId}/task-attachments/${taskId}/${crypto.randomUUID()}`
    : taskAttachmentObjectKey(scope.id, taskId, id);
  const reserved = await db
    .prepare(
      `INSERT INTO ${prefix}task_attachments
        (${column}, task_id, id, name, media_type, size, created_at, state,
          inline_delete_after${prefix ? ", object_key" : ""})
       SELECT ${column}, item_id, ?, ?, ?, ?, ?, 'pending', ?${prefix ? ", ?" : ""}
       FROM ${prefix}tasks WHERE ${column} = ? AND item_id = ? AND ${guard.sql}
       ON CONFLICT DO NOTHING
       RETURNING id`,
    )
    .bind(
      id,
      metadata.name,
      metadata.mediaType,
      size,
      now,
      inline ? now + pendingLifetime : null,
      ...(prefix ? [key] : []),
      scope.id,
      taskId,
      ...guard.bindings,
    )
    .first<{ id: string }>();
  if (!reserved) {
    const existing = await db
      .prepare(
        `SELECT ${columns}, state, object_id AS objectId, object_key AS objectKey
         FROM workspace_task_attachments
         WHERE workspace_id = ? AND task_id = ? AND id = ? AND ${guard.sql}`,
      )
      .bind(scope.workspaceId, taskId, id, ...guard.bindings)
      .first<
        TaskAttachment & {
          state: string;
          objectId: string | null;
          objectKey: string;
        }
      >();
    if (!existing || existing.state === "removed") return null;
    if (
      existing.objectId !== null ||
      existing.name !== metadata.name ||
      existing.mediaType !== metadata.mediaType ||
      existing.size !== size
    )
      throw new Error("Screenshot ID already in use.");
    if (existing.state === "ready" || existing.state === "staged")
      return readWebAttachmentMetadata(db, scope, taskId, id);
    key = existing.objectKey;
  }

  // Abandoned reservations give the collector an object key even when a put
  // succeeds but its response is lost. The conditional put lets a retry
  // finalize the existing object without overwriting it.
  await putImmutableFileObject(
    db,
    bucket,
    scope.accountId,
    key,
    bytes,
    metadata.mediaType,
  );
  try {
    const publish = attachmentGuard(scope);
    const saved = await db
      .prepare(
        `UPDATE ${prefix}task_attachments
         SET state = CASE WHEN inline_delete_after IS NULL THEN 'ready' ELSE 'staged' END
         WHERE ${column} = ? AND task_id = ? AND id = ? AND state = 'pending'
           ${prefix ? "AND object_key = ?" : ""}
           AND object_id IS NULL AND ${publish.sql}
         RETURNING ${columns}`,
      )
      .bind(scope.id, taskId, id, ...(prefix ? [key] : []), ...publish.bindings)
      .first<TaskAttachment>();
    if (saved) return saved;
  } catch (error) {
    const saved = await readWebAttachmentMetadata(db, scope, taskId, id);
    if (saved) return saved;
    throw error;
  }
  return readWebAttachmentMetadata(db, scope, taskId, id);
};

const readWebAttachmentMetadata = async (
  db: D1Database,
  scope: ResolvedContentScope,
  taskId: string,
  id: string,
) => {
  const stored = await getAttachment(db, scope, taskId, id);
  if (!stored || stored.objectId !== null) return null;
  const { objectId: _, objectKey: _key, ...attachment } = stored;
  return attachment;
};

export type ScreenshotTarget =
  { mode: "existing"; taskId: string } | { mode: "new"; requestId: string };

type ScreenshotReservation = TaskAttachment & {
  state: "pending" | "staged" | "ready" | "removed";
  objectId: string | null;
  sha256: string | null;
};
const screenshotColumns = `${columns}, state, object_id AS objectId, sha256`;

export const stageTaskScreenshot = async (
  db: D1Database,
  bucket: R2Bucket,
  { accountId: account, kind: author }: WorkspaceActor,
  target: ScreenshotTarget,
  { id, name, mediaType }: Pick<TaskAttachment, "id" | "name" | "mediaType">,
  bytes: Uint8Array<ArrayBuffer>,
  now: number,
  destination?: CreationScope,
) => {
  const guard = destination?.guard() ?? { sql: "1", bindings: [] };
  const draft = target.mode === "new";
  const table = draft ? "task_attachment_drafts" : "task_attachments";
  const scopedTable = draft
    ? "workspace_task_attachment_drafts"
    : "workspace_task_attachments";
  const taskId = target.mode === "new" ? target.requestId : target.taskId;
  const size = bytes.byteLength;
  const sha256 = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toHex();
  const objectId = crypto.randomUUID();
  const reserve = draft
    ? `SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9, ?10
       WHERE NOT EXISTS (SELECT 1 FROM items WHERE account_id = ?1 AND id = ?2)`
    : `SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9, ?10
       FROM workspace_tasks WHERE workspace_id = (${initialWorkspace}) AND item_id = ?2
         AND status IN ('not-started', 'in-review')`;
  const readReservation = () =>
    db
      .prepare(
        `SELECT ${screenshotColumns} FROM ${scopedTable}
         WHERE workspace_id = (${initialWorkspace}) AND task_id = ?2 AND id = ?3
           ${draft ? "AND author_account_id = ?1 AND author = ?4" : ""}`,
      )
      .bind(...(draft ? [account, taskId, id, author] : [account, taskId, id]))
      .first<ScreenshotReservation>();
  const readCommittedDraft = () =>
    db
      .prepare(
        `SELECT ${screenshotColumns} FROM workspace_task_attachments
         WHERE workspace_id = (${initialWorkspace}) AND task_id = ?2 AND id = ?3
           AND state = 'ready' AND object_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM workspace_tasks WHERE workspace_id = (${initialWorkspace})
             AND item_id = ?2 AND author_account_id = ?1 AND author = ?4)`,
      )
      .bind(account, taskId, id, author)
      .first<ScreenshotReservation>();
  const reservation =
    (await db
      .prepare(
        `INSERT INTO ${table}
           (account_id, task_id, id, name, media_type, size, created_at, state,
            object_id, sha256, ${draft ? "author" : "inline_delete_after"})
         ${reserve} AND ${guard.sql}
         ON CONFLICT DO NOTHING
         RETURNING ${screenshotColumns}`,
      )
      .bind(
        account,
        taskId,
        id,
        name,
        mediaType,
        size,
        now,
        objectId,
        sha256,
        draft ? author : now + pendingLifetime,
        ...guard.bindings,
      )
      .first<ScreenshotReservation>()) ??
    (await readReservation()) ??
    (draft ? await readCommittedDraft() : null);
  if (
    !reservation ||
    !(await db
      .prepare(`SELECT 1 WHERE ${guard.sql}`)
      .bind(...guard.bindings)
      .first())
  )
    return { status: "unavailable" } as const;
  const reservedObjectId = reservation.objectId;
  if (
    !reservedObjectId ||
    reservation.sha256 !== sha256 ||
    reservation.name !== name
  )
    return { status: "conflict" } as const;
  const expiresAt = reservation.createdAt + pendingLifetime;
  if (
    reservation.state === "removed" ||
    (reservation.state !== "ready" && expiresAt <= now)
  )
    return { status: "expired" } as const;

  if (reservation.state === "pending") {
    // A conditional put recovers a lost response without replacing the blob.
    // A separate object ID keeps a delayed collector away from a new upload.
    const key = taskAttachmentObjectKey(account, taskId, reservedObjectId);
    await withAccountObjectWrite(db, account, "file", key, () =>
      bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: mediaType },
        sha256,
      }),
    );
    const finalized = await db
      .prepare(
        `UPDATE ${table} SET state = CASE WHEN state = 'pending' THEN 'staged' ELSE state END
         WHERE account_id = ? AND task_id = ? AND id = ? AND object_id = ?
           AND state IN ('pending', 'staged', 'ready') AND ${guard.sql}
         RETURNING id`,
      )
      .bind(account, taskId, id, reservedObjectId, ...guard.bindings)
      .first<{ id: string }>();
    if (!finalized) {
      if (
        !draft ||
        (await readCommittedDraft())?.objectId !== reservedObjectId
      ) {
        // A collector may have retired the reservation while the put was in
        // flight. Queue the unique key again so a late object is collected.
        await db
          .prepare(
            `INSERT INTO deleted_task_attachments (account_id, task_id, id, delete_after)
           SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?1)
           ON CONFLICT DO NOTHING`,
          )
          .bind(account, taskId, reservedObjectId, expiresAt)
          .run();
        return { status: "unavailable" } as const;
      }
    }
  }
  const attachment = {
    id,
    name,
    mediaType,
    size,
    createdAt: reservation.createdAt,
  };
  return { status: "staged", attachment, expiresAt } as const;
};

export const draftImagesAvailable = (
  ids: string,
  author: string,
  now: string,
) =>
  `NOT EXISTS (
    SELECT 1 FROM json_each(${ids}) requested
    WHERE NOT EXISTS (
      SELECT 1 FROM workspace_task_attachment_drafts
      WHERE workspace_id = (${initialWorkspace}) AND author_account_id = ?1 AND task_id = ?2 AND id = requested.value
        AND author = ${author} AND state = 'staged' AND created_at > ${now} - ${pendingLifetime}
    )
  )`;

export const commitDraftImages = (
  db: D1Database,
  account: string,
  taskId: string,
  revision: string,
  images: readonly string[],
) => {
  if (!images.length) return [];
  const selected = `account_id = ?1 AND task_id = ?2 AND ${claimed}
    AND id IN (SELECT value FROM json_each(?4))`;
  const args = [account, taskId, revision, JSON.stringify(images)];
  return [
    db
      .prepare(
        `INSERT INTO task_attachments
         (account_id, task_id, id, name, media_type, size, created_at, state, object_id, sha256)
       SELECT account_id, task_id, id, name, media_type, size, created_at, 'ready', object_id, sha256
       FROM task_attachment_drafts WHERE ${selected}`,
      )
      .bind(...args),
    db
      .prepare(`DELETE FROM task_attachment_drafts WHERE ${selected}`)
      .bind(...args),
  ];
};

// Claim these changes in the same batch as the description write. An unsaved
// or conflicting deletion must leave the attachment available.
export const reconcileTaskImages = (
  db: D1Database,
  scope: SoupTables & { id: string },
  taskId: string,
  revision: string,
  added: readonly string[],
  unlinked: readonly string[],
  now: number,
) => {
  const update = `UPDATE ${scope.prefix}task_attachments SET`;
  const selected = `WHERE ${scope.column} = ?1 AND task_id = ?2 AND ${claimedIn(scope)}
    AND id IN (SELECT value FROM json_each(?4))`;
  const changes = [];
  if (added.length)
    changes.push(
      db
        .prepare(
          `${update} state = 'ready', inline_delete_after = NULL
           ${selected} AND state IN ('ready', 'staged') AND inline_delete_after IS NOT NULL`,
        )
        .bind(scope.id, taskId, revision, JSON.stringify(added)),
    );
  if (unlinked.length)
    changes.push(
      db
        .prepare(
          `${update} inline_delete_after = ?5 ${selected} AND state = 'ready'`,
        )
        .bind(
          scope.id,
          taskId,
          revision,
          JSON.stringify(unlinked),
          now + imageUndoWindow,
        ),
    );
  return changes;
};

export const removeTaskAttachment = async (
  db: D1Database,
  collection: ContentScope,
  taskId: string,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const guard = attachmentGuard(scope);
  return db
    .prepare(
      `UPDATE ${scope.prefix}task_attachments SET state = 'removed'
       WHERE ${scope.column} = ? AND task_id = ? AND id = ? AND ${guard.sql}
         AND state IN ('ready', 'staged', 'removed')
       RETURNING id`,
    )
    .bind(scope.id, taskId, id, ...guard.bindings)
    .first<{ id: string }>();
};

type AttachmentTable =
  "task_attachments" | "task_attachment_drafts" | "workspace_task_attachments";

const deleteRemoved = (
  db: D1Database,
  table: AttachmentTable,
  scopeId: string,
  taskId: string,
  id: string,
  object: string,
) => {
  const shared = table === "workspace_task_attachments";
  return db
    .prepare(
      `DELETE FROM ${table}
       WHERE ${shared ? "workspace_id" : "account_id"} = ? AND task_id = ? AND id = ? AND state = 'removed'
         AND ${shared ? "object_key" : "COALESCE(object_id, id)"} = ?`,
    )
    .bind(scopeId, taskId, id, object);
};

export const purgeTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  taskId: string,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const guard = attachmentGuard(scope);
  const row = await db
    .prepare(
      `SELECT COALESCE(object_id, id) AS objectId, object_key AS objectKey
       FROM workspace_task_attachments
       WHERE workspace_id = ? AND task_id = ? AND id = ? AND state = 'removed' AND ${guard.sql}`,
    )
    .bind(scope.workspaceId, taskId, id, ...guard.bindings)
    .first<{ objectId: string; objectKey: string }>();
  if (!row) return;
  await bucket.delete(row.objectKey);
  await deleteRemoved(
    db,
    `${scope.prefix}task_attachments`,
    scope.id,
    taskId,
    id,
    scope.prefix ? row.objectKey : row.objectId,
  ).run();
};

// Mapped workspaces are still collected through their original tables. The
// triggers there keep workspace rows in sync, including legacy object keys.
const unmapped = `workspace_id NOT IN (SELECT workspace_id FROM account_initial_workspaces)`;

const collectRemovedAttachments = async (
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  table: AttachmentTable,
) => {
  const shared = table === "workspace_task_attachments";
  const column = shared ? "workspace_id" : "account_id";
  const due =
    table === "task_attachment_drafts"
      ? "created_at <= ?"
      : `(state = 'pending' AND created_at <= ?)
       OR (state IN ('ready', 'staged') AND inline_delete_after <= ?)`;
  const { results } = await db
    .prepare(
      `UPDATE ${table} SET state = 'removed'
       WHERE (${column}, task_id, id) IN (
         SELECT ${column}, task_id, id FROM ${table}
         WHERE ${shared ? unmapped + " AND " : ""}(state = 'removed' OR ${due})
         ORDER BY created_at, id LIMIT 100
       )
       RETURNING ${column} AS scopeId, task_id AS taskId, id,
         ${shared ? "object_key" : "COALESCE(object_id, id)"} AS object`,
    )
    .bind(
      ...(table === "task_attachment_drafts"
        ? [now - pendingLifetime]
        : [now - pendingLifetime, now]),
    )
    .all<{ scopeId: string; taskId: string; id: string; object: string }>();
  if (!results.length) return;
  await bucket.delete(
    results.map(({ scopeId, taskId, object }) =>
      shared ? object : taskAttachmentObjectKey(scopeId, taskId, object),
    ),
  );
  await db.batch(
    results.map(({ scopeId, taskId, id, object }) =>
      deleteRemoved(db, table, scopeId, taskId, id, object),
    ),
  );
};

const collectDeletedTaskAttachments = async (
  db: D1Database,
  bucket: R2Bucket,
  now: number,
) => {
  const { results } = await db
    .prepare(
      `SELECT a.account_id AS scopeId, a.task_id AS taskId, a.id, 0 AS shared,
         COALESCE(w.object_key, 'task-attachments/' || a.account_id || '/' || a.task_id || '/' || a.id) AS objectKey,
         a.delete_after AS due
       FROM deleted_task_attachments a
       LEFT JOIN account_initial_workspaces m ON m.account_id = a.account_id
       LEFT JOIN workspace_deleted_task_attachments w
         ON w.workspace_id = m.workspace_id AND w.task_id = a.task_id AND w.id = a.id
       WHERE a.delete_after <= ?1
       UNION ALL
       SELECT workspace_id, task_id, id, 1, object_key, delete_after
       FROM workspace_deleted_task_attachments
       WHERE delete_after <= ?1 AND ${unmapped}
       ORDER BY due LIMIT 100`,
    )
    .bind(now)
    .all<{
      scopeId: string;
      taskId: string;
      id: string;
      shared: number;
      objectKey: string;
    }>();
  if (!results.length) return;
  await bucket.delete(results.map(({ objectKey }) => objectKey));
  await db.batch(
    results.map(({ scopeId, taskId, id, shared, objectKey }) =>
      db
        .prepare(
          shared
            ? `DELETE FROM workspace_deleted_task_attachments
               WHERE workspace_id = ? AND task_id = ? AND id = ? AND object_key = ?`
            : `DELETE FROM deleted_task_attachments
               WHERE account_id = ? AND task_id = ? AND id = ?`,
        )
        .bind(scopeId, taskId, id, ...(shared ? [objectKey] : [])),
    ),
  );
};

export const collectTaskAttachments = (
  db: D1Database,
  bucket: R2Bucket,
  now = Date.now(),
) =>
  Promise.all([
    collectRemovedAttachments(db, bucket, now, "task_attachments"),
    collectRemovedAttachments(db, bucket, now, "workspace_task_attachments"),
    collectRemovedAttachments(db, bucket, now, "task_attachment_drafts"),
    collectDeletedTaskAttachments(db, bucket, now),
  ]);
