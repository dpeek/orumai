import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import type { ImageMediaType } from "../image-upload.ts";
import { putImmutableFileObject } from "./account-object-writes.ts";

type MediaType = typeof ImageMediaType.Type;
const stagingLifetime = 60 * 60_000;
// Composer drafts use UUIDs. A separate key for each runner lease keeps
// incomplete attempts eligible for collection after a turn is retried.
export const replyImageRequest = "reply:";

export const stageProjectChatImage = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  projectId: string,
  requestId: string,
  imageId: string,
  name: string,
  { bytes, mediaType }: { bytes: ArrayBuffer; mediaType: MediaType },
  lease?: { sequence: number; tokenId: string },
) => {
  // Give each reservation its own R2 key so a delayed collector cannot
  // delete a retry that reuses the same request and image IDs.
  const key = `project-chat/${account}/${projectId}/${crypto.randomUUID()}`;
  const expiresAt = Date.now() + stagingLifetime;
  const identity = "i.project_id = ?1 AND i.request_id = ?2 AND i.id = ?3";
  const leaseParams = lease ? [lease.sequence, lease.tokenId, Date.now()] : [];
  const allowed = (index: number) =>
    lease
      ? `AND EXISTS (SELECT 1 FROM project_chat_turns t WHERE t.project_id = ?1
          AND t.sequence = ?${index} AND '${replyImageRequest}' || t.lease_id = ?2
          AND t.lease_token_id = ?${index + 1}
          AND t.lease_until > ?${index + 2} AND t.status = 'active')`
      : "";
  const [, , , selected] = await db.batch<{
    key: string;
    state: string;
    name: string;
    mediaType: MediaType;
    size: number;
  }>([
    db
      .prepare(
        `INSERT INTO file_objects (key, account_id, item_id, kind, state, expires_at)
        SELECT ?4, ?5, ?1, 'project-chat-image', 'pending', ?6
        WHERE EXISTS (SELECT 1 FROM task_projects WHERE id = ?1 AND account_id = ?5)
          ${allowed(7)}
          AND NOT EXISTS (
            SELECT 1 FROM project_chat_images i JOIN file_objects f ON f.key = i.object_key
            WHERE ${identity} AND f.state <> 'removed'
          )`,
      )
      .bind(
        projectId,
        requestId,
        imageId,
        key,
        account,
        expiresAt,
        ...leaseParams,
      ),
    db
      .prepare(
        `INSERT INTO project_chat_images (project_id, request_id, id, object_key, name, media_type, size)
        SELECT ?1, ?2, ?3, key, ?5, ?6, ?7 FROM file_objects WHERE key = ?4
        ON CONFLICT (project_id, request_id, id) DO UPDATE SET
          object_key = excluded.object_key, name = excluded.name,
          media_type = excluded.media_type, size = excluded.size`,
      )
      .bind(
        projectId,
        requestId,
        imageId,
        key,
        name,
        mediaType,
        bytes.byteLength,
      ),
    db
      .prepare(
        `UPDATE file_objects SET expires_at = ?4
        WHERE key = (SELECT i.object_key FROM project_chat_images i WHERE ${identity}
          AND i.name = ?5 AND i.media_type = ?6 AND i.size = ?7)
          AND state IN ('pending', 'staged') ${allowed(8)}`,
      )
      .bind(
        projectId,
        requestId,
        imageId,
        expiresAt,
        name,
        mediaType,
        bytes.byteLength,
        ...leaseParams,
      ),
    db
      .prepare(
        `SELECT f.key, f.state, i.name, i.media_type AS mediaType, i.size
        FROM project_chat_images i JOIN file_objects f ON f.key = i.object_key
        WHERE ${identity} AND f.account_id = ?4 ${allowed(5)}`,
      )
      .bind(projectId, requestId, imageId, account, ...leaseParams),
  ]);
  const image = selected!.results[0];
  if (!image) return "missing";
  if (
    image.name !== name ||
    image.mediaType !== mediaType ||
    image.size !== bytes.byteLength
  )
    return "conflict";
  if (image.state === "staged" || image.state === "live") return "saved";

  await putImmutableFileObject(
    db,
    bucket,
    account,
    image.key,
    bytes,
    mediaType,
  );
  const staged = await db
    .prepare(
      `UPDATE file_objects SET state = CASE WHEN state = 'pending' THEN 'staged' ELSE state END
      WHERE key = ? AND state IN ('pending', 'staged', 'live') RETURNING key`,
    )
    .bind(image.key)
    .first();
  return staged ? "saved" : "missing";
};

export const readProjectChatImage = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  projectId: string,
  sequence: number,
  imageId: string,
  lease?: { leaseId: string; tokenId: string },
) => {
  const query = db.prepare(
    `SELECT f.key, i.media_type AS mediaType
    FROM project_chat_turns t
    JOIN task_projects p ON p.id = t.project_id
    JOIN project_chat_images i ON i.project_id = t.project_id
    JOIN file_objects f ON f.key = i.object_key
    WHERE t.project_id = ?1 AND p.account_id = ?2 AND i.id = ?4
      AND ((t.sequence = ?3 AND i.request_id = t.request_id)
        ${lease ? "" : `OR (t.sequence = ?3 - 1 AND t.status = 'completed' AND i.request_id = '${replyImageRequest}' || t.lease_id)`})
      AND i.position IS NOT NULL AND f.state = 'live'
      ${lease ? "AND t.status = 'active' AND t.lease_id = ?5 AND t.lease_token_id = ?6 AND t.lease_until > ?7" : ""}`,
  );
  const image = await (
    lease
      ? query.bind(
          projectId,
          account,
          sequence,
          imageId,
          lease.leaseId,
          lease.tokenId,
          Date.now(),
        )
      : query.bind(projectId, account, sequence, imageId)
  ).first<{ key: string; mediaType: MediaType }>();
  if (!image) return null;
  const object = await bucket.get(image.key);
  return object ? { object, mediaType: image.mediaType } : null;
};
