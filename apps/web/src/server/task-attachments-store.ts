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
import { claimed } from "./items-store.ts";
import type { CreationScope } from "./creation-destination.ts";
import { initialWorkspace } from "./soup-scope.ts";

const columns =
  "id, name, media_type AS mediaType, size, created_at AS createdAt";
const visibleAttachmentSource = `FROM workspace_task_attachments
  WHERE workspace_id = (${initialWorkspace}) AND state = 'ready' AND inline_delete_after IS NULL`;
const pendingLifetime = 60 * 60_000;
const imageUndoWindow = 60 * 60_000;

export const listTaskAttachments = async (
  db: D1Database,
  account: string,
  taskId: string,
) => {
  const { results } = await db
    .prepare(
      `SELECT ${columns} ${visibleAttachmentSource} AND task_id = ?
       ORDER BY created_at, id`,
    )
    .bind(account, taskId)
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
      `SELECT task_id AS taskId, ${columns} ${visibleAttachmentSource}
       AND task_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id`,
    )
    .bind(account, JSON.stringify(taskIds));

const getAttachment = (
  db: D1Database,
  account: string,
  taskId: string,
  id: string,
) =>
  db
    .prepare(
      `SELECT ${columns}, object_id AS objectId, object_key AS objectKey
       FROM workspace_task_attachments WHERE workspace_id = (${initialWorkspace}) AND task_id = ? AND id = ?
         AND ((state = 'staged' AND object_id IS NULL)
           OR (state = 'ready' AND inline_delete_after IS NULL))`,
    )
    .bind(account, taskId, id)
    .first<TaskAttachment & { objectId: string | null; objectKey: string }>();

export const readTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  taskId: string,
  id: string,
) => {
  const stored = await getAttachment(db, account, taskId, id);
  if (!stored) return null;
  const { objectId: _, objectKey, ...attachment } = stored;
  const object = await bucket.get(objectKey);
  if (!object) return null;
  return { attachment, object };
};

export const createTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  taskId: string,
  metadata: Pick<TaskAttachment, "name" | "mediaType">,
  bytes: ArrayBuffer,
  now: number,
  id: string = crypto.randomUUID(),
  inline = false,
  destination?: CreationScope,
) => {
  const guard = destination?.guard() ?? { sql: "1", bindings: [] };
  const size = bytes.byteLength;
  const reserved = await db
    .prepare(
      `INSERT INTO task_attachments
        (account_id, task_id, id, name, media_type, size, created_at, state, inline_delete_after)
       SELECT account_id, item_id, ?, ?, ?, ?, ?, 'pending', ?
       FROM tasks WHERE account_id = ? AND item_id = ? AND ${guard.sql}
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
      account,
      taskId,
      ...guard.bindings,
    )
    .first<{ id: string }>();
  if (!reserved) {
    if (
      !(await db
        .prepare(`SELECT 1 WHERE ${guard.sql}`)
        .bind(...guard.bindings)
        .first())
    )
      return null;
    const existing = await db
      .prepare(
        `SELECT ${columns}, state, object_id AS objectId FROM task_attachments
         WHERE account_id = ? AND task_id = ? AND id = ?`,
      )
      .bind(account, taskId, id)
      .first<TaskAttachment & { state: string; objectId: string | null }>();
    if (!existing || existing.state === "removed") return null;
    if (
      existing.objectId !== null ||
      existing.name !== metadata.name ||
      existing.mediaType !== metadata.mediaType ||
      existing.size !== size
    )
      throw new Error("Screenshot ID already in use.");
    if (existing.state === "ready" || existing.state === "staged")
      return readWebAttachmentMetadata(db, account, taskId, id);
  }

  const key = taskAttachmentObjectKey(account, taskId, id);
  // Abandoned reservations give the collector an object key even when a put
  // succeeds but its response is lost. The conditional put lets a retry
  // finalize the existing object without overwriting it.
  await putImmutableFileObject(
    db,
    bucket,
    account,
    key,
    bytes,
    metadata.mediaType,
  );
  try {
    const saved = await db
      .prepare(
        `UPDATE task_attachments
         SET state = CASE WHEN inline_delete_after IS NULL THEN 'ready' ELSE 'staged' END
         WHERE account_id = ? AND task_id = ? AND id = ? AND state = 'pending'
           AND object_id IS NULL AND ${guard.sql}
         RETURNING ${columns}`,
      )
      .bind(account, taskId, id, ...guard.bindings)
      .first<TaskAttachment>();
    if (saved) return saved;
  } catch (error) {
    const saved = await readWebAttachmentMetadata(db, account, taskId, id);
    if (saved) return saved;
    throw error;
  }
  return readWebAttachmentMetadata(db, account, taskId, id);
};

const readWebAttachmentMetadata = async (
  db: D1Database,
  account: string,
  taskId: string,
  id: string,
) => {
  const stored = await getAttachment(db, account, taskId, id);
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
  account: string,
  taskId: string,
  revision: string,
  added: readonly string[],
  unlinked: readonly string[],
  now: number,
) => [
  ...(added.length
    ? [
        db
          .prepare(
            `UPDATE task_attachments SET state = 'ready', inline_delete_after = NULL
     WHERE account_id = ?1 AND task_id = ?2 AND ${claimed}
       AND state IN ('ready', 'staged') AND inline_delete_after IS NOT NULL
       AND id IN (SELECT value FROM json_each(?4))`,
          )
          .bind(account, taskId, revision, JSON.stringify(added)),
      ]
    : []),
  ...(unlinked.length
    ? [
        db
          .prepare(
            `UPDATE task_attachments SET inline_delete_after = ?5
     WHERE account_id = ?1 AND task_id = ?2 AND ${claimed} AND state = 'ready'
       AND id IN (SELECT value FROM json_each(?4))`,
          )
          .bind(
            account,
            taskId,
            revision,
            JSON.stringify(unlinked),
            now + imageUndoWindow,
          ),
      ]
    : []),
];

export const removeTaskAttachment = (
  db: D1Database,
  account: string,
  taskId: string,
  id: string,
) =>
  db
    .prepare(
      `UPDATE task_attachments SET state = 'removed'
       WHERE account_id = ? AND task_id = ? AND id = ? AND state IN ('ready', 'staged', 'removed')
       RETURNING id`,
    )
    .bind(account, taskId, id)
    .first<{ id: string }>();

const deleteRemoved = (
  db: D1Database,
  table: "task_attachments" | "task_attachment_drafts",
  account: string,
  taskId: string,
  id: string,
  objectId: string,
) =>
  db
    .prepare(
      `DELETE FROM ${table}
       WHERE account_id = ? AND task_id = ? AND id = ? AND state = 'removed'
         AND COALESCE(object_id, id) = ?`,
    )
    .bind(account, taskId, id, objectId);

export const purgeTaskAttachment = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  taskId: string,
  id: string,
) => {
  const row = await db
    .prepare(
      `SELECT COALESCE(object_id, id) AS objectId, object_key AS objectKey
       FROM workspace_task_attachments
       WHERE workspace_id = (${initialWorkspace}) AND task_id = ? AND id = ? AND state = 'removed'`,
    )
    .bind(account, taskId, id)
    .first<{ objectId: string; objectKey: string }>();
  if (!row) return;
  await bucket.delete(row.objectKey);
  await deleteRemoved(
    db,
    "task_attachments",
    account,
    taskId,
    id,
    row.objectId,
  ).run();
};

const collectRemovedAttachments = async (
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  table: "task_attachments" | "task_attachment_drafts",
) => {
  const due =
    table === "task_attachment_drafts"
      ? "created_at <= ?"
      : `(state = 'pending' AND created_at <= ?)
       OR (state IN ('ready', 'staged') AND inline_delete_after <= ?)`;
  const { results } = await db
    .prepare(
      `UPDATE ${table} SET state = 'removed'
       WHERE (account_id, task_id, id) IN (
         SELECT account_id, task_id, id FROM ${table}
         WHERE state = 'removed' OR ${due}
         ORDER BY created_at, id LIMIT 100
       )
       RETURNING account_id AS account, task_id AS taskId, id, COALESCE(object_id, id) AS objectId`,
    )
    .bind(
      ...(table === "task_attachment_drafts"
        ? [now - pendingLifetime]
        : [now - pendingLifetime, now]),
    )
    .all<{ account: string; taskId: string; id: string; objectId: string }>();
  if (!results.length) return;
  await bucket.delete(
    results.map(({ account, taskId, objectId }) =>
      taskAttachmentObjectKey(account, taskId, objectId),
    ),
  );
  await db.batch(
    results.map(({ account, taskId, id, objectId }) =>
      deleteRemoved(db, table, account, taskId, id, objectId),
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
      `SELECT a.account_id AS account, a.task_id AS taskId, a.id,
         COALESCE(w.object_key, 'task-attachments/' || a.account_id || '/' || a.task_id || '/' || a.id) AS objectKey
       FROM deleted_task_attachments a
       LEFT JOIN account_initial_workspaces m ON m.account_id = a.account_id
       LEFT JOIN workspace_deleted_task_attachments w
         ON w.workspace_id = m.workspace_id AND w.task_id = a.task_id AND w.id = a.id
       WHERE a.delete_after <= ?
       ORDER BY a.delete_after LIMIT 100`,
    )
    .bind(now)
    .all<{ account: string; taskId: string; id: string; objectKey: string }>();
  if (!results.length) return;
  await bucket.delete(results.map(({ objectKey }) => objectKey));
  await db.batch(
    results.map(({ account, taskId, id }) =>
      db
        .prepare(
          `DELETE FROM deleted_task_attachments
           WHERE account_id = ? AND task_id = ? AND id = ?`,
        )
        .bind(account, taskId, id),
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
    collectRemovedAttachments(db, bucket, now, "task_attachment_drafts"),
    collectDeletedTaskAttachments(db, bucket, now),
  ]);
