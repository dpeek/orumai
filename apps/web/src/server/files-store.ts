import {
  putImmutableFileObject,
  withAccountObjectWrite,
} from "./account-object-writes.ts";
import type {
  D1Database,
  D1PreparedStatement,
  R2Bucket,
} from "@cloudflare/workers-types";
import {
  fileImageKey,
  fileImagesApi,
  type FileDocument,
  type FileDocumentCreate,
  type FileDocumentUpdate,
  type FileRename,
  type FileTagUpdate,
  type StoredFile,
} from "../files-contract.ts";
import { markdownImageIds } from "../markdown-images.ts";
import { type Tag, tagNameKey } from "../items-contract.ts";
import {
  claimed,
  deleteTags,
  incrementItemVersion,
  insertTags,
  itemTagIdsColumn,
  itemVersionStatement,
  tagCatalog,
  tagsAreAvailable,
} from "./items-store.ts";

type FileRow = Omit<StoredFile, "tagIds" | "authored"> & {
  tagIds: string;
  documentKey: string | null;
};
type FileWithTagsRow = Omit<FileRow, "tagIds"> & { tags: string };

const fileColumns = `i.id, i.title AS name, i.revision, i.created_at AS createdAt,
  i.updated_at AS updatedAt,
  f.media_type AS mediaType, f.size, f.preview_type AS previewType, f.document_key AS documentKey`;
const fileSource = `
  FROM items i JOIN files f ON f.account_id = i.account_id AND f.item_id = i.id
  WHERE i.account_id = ?1 AND i.kind = 'file'`;
const fileProjection = `SELECT ${fileColumns}, ${itemTagIdsColumn} ${fileSource}`;
const fileWithTagsProjection = `
  SELECT ${fileColumns}, (
    SELECT json_group_array(json_object('id', t.id, 'name', t.name) ORDER BY t.name_key)
    FROM item_tags it JOIN tags t ON t.account_id = it.account_id AND t.id = it.tag_id
    WHERE it.account_id = i.account_id AND it.item_id = i.id
  ) AS tags ${fileSource}`;
const fileOrder = "ORDER BY i.created_at DESC, i.id DESC";

export const recentDocuments = async (
  db: D1Database,
  account: string,
  since: number,
  now: number,
  limit: number,
) => {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.title, i.updated_at AS updatedAt ${fileSource}
       AND f.document_key IS NOT NULL AND i.updated_at BETWEEN ?2 AND ?3
       ORDER BY i.updated_at DESC, i.id DESC LIMIT ?4`,
    )
    .bind(account, since, now, limit)
    .all<{ id: string; title: string; updatedAt: number }>();
  return results;
};

const fileStatement = (db: D1Database, account: string, id: string) =>
  db.prepare(`${fileProjection} AND i.id = ?2`).bind(account, id);
const decodeFile = ({ tagIds, documentKey, ...file }: FileRow): StoredFile => ({
  ...file,
  authored: documentKey !== null,
  tagIds: JSON.parse(tagIds) as readonly string[],
});
const decodeFileWithTags = ({ tags, ...file }: FileWithTagsRow) => ({
  ...file,
  tags: JSON.parse(tags) as readonly Tag[],
});

export const fileObjectKey = (account: string, id: string) =>
  `${account}/${id}`;

export const getFile = async (db: D1Database, account: string, id: string) => {
  const row = await fileStatement(db, account, id).first<FileRow>();
  return row ? decodeFile(row) : null;
};

export const getFileWithTags = async (
  db: D1Database,
  account: string,
  id: string,
) => {
  const row = await db
    .prepare(`${fileWithTagsProjection} AND i.id = ?2`)
    .bind(account, id)
    .first<FileWithTagsRow>();
  return row ? decodeFileWithTags(row) : null;
};

export const searchFiles = async (
  db: D1Database,
  account: string,
  {
    query,
    tag,
    limit,
    offset,
  }: {
    query: string;
    tag?: string | undefined;
    limit: number;
    offset: number;
  },
) => {
  const { results } = await db
    .prepare(
      `${fileWithTagsProjection}
      AND instr(lower(i.title), lower(?2)) > 0
      AND (?3 IS NULL OR EXISTS (
        SELECT 1 FROM tags t JOIN item_tags it
          ON it.account_id = t.account_id AND it.tag_id = t.id
        WHERE t.account_id = i.account_id AND it.item_id = i.id AND t.name_key = ?3
      ))
      ${fileOrder} LIMIT ?4 OFFSET ?5`,
    )
    .bind(
      account,
      query,
      tag === undefined ? null : tagNameKey(tag),
      limit,
      offset,
    )
    .all<FileWithTagsRow>();
  return results.map(decodeFileWithTags);
};

const versionStatement = (db: D1Database, account: string) =>
  itemVersionStatement(db, "file", account);

export const fileVersion = async (db: D1Database, account: string) =>
  (await versionStatement(db, account).first<number>("version")) ?? 0;

export const fileIndex = async (db: D1Database, account: string) => {
  const [fileRows, tagRows, versionRows] = await db.batch<
    FileRow | Tag | { version: number }
  >([
    db.prepare(`${fileProjection} ${fileOrder}`).bind(account),
    tagCatalog(db, account),
    versionStatement(db, account),
  ]);
  return {
    files: (fileRows!.results as FileRow[]).map(decodeFile),
    tags: tagRows!.results as Tag[],
    version:
      (versionRows!.results[0] as { version: number } | undefined)?.version ??
      0,
  };
};

// Read the result and its account cursor together, before any other write can
// advance the cursor. An empty batch of writes also covers idempotent retries.
const fileBatch = async (
  db: D1Database,
  account: string,
  id: string,
  writes: D1PreparedStatement[] = [],
) => {
  const results = await db.batch<FileRow | { version: number }>([
    ...writes,
    fileStatement(db, account, id),
    versionStatement(db, account),
  ]);
  const row = results[writes.length]!.results[0] as FileRow | undefined;
  const clock = results[writes.length + 1]!.results[0] as
    { version: number } | undefined;
  return { results, row, version: clock?.version ?? 0 };
};

export const createFileWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  metadata: Pick<StoredFile, "name" | "mediaType" | "previewType">,
  bytes: ArrayBuffer,
  now: number,
) => {
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const key = fileObjectKey(account, id);
  const size = bytes.byteLength;
  const stored = await withAccountObjectWrite(db, account, "file", key, () =>
    bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" } }),
  );
  if (!stored) throw new Error("Could not reserve an upload key.");
  let snapshot;
  try {
    snapshot = await fileBatch(db, account, id, [
      db
        .prepare(
          `INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
         VALUES (?, ?, 'file', ?, ?, ?, ?)`,
        )
        .bind(account, id, metadata.name, revision, now, now),
      db
        .prepare(
          `INSERT INTO files (account_id, item_id, media_type, size, preview_type)
         VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(account, id, metadata.mediaType, size, metadata.previewType),
      incrementItemVersion(db, "file", "changes() = 1").bind(account),
    ]);
  } catch (error) {
    // An interrupted response can leave a committed batch. Check before deleting its bytes.
    snapshot = await fileBatch(db, account, id);
    if (!snapshot.row) {
      await bucket.delete(key);
      throw error;
    }
  }
  if (!snapshot.row) throw new Error("The uploaded file is unavailable.");
  return { value: decodeFile(snapshot.row), version: snapshot.version };
};

export const renameFileWithVersion = async (
  db: D1Database,
  account: string,
  id: string,
  input: typeof FileRename.Type,
  now: number,
) => {
  const revision = crypto.randomUUID();
  const {
    results: [item],
    row,
    version,
  } = await fileBatch(db, account, id, [
    db
      .prepare(
        `UPDATE items SET revision = ?4, title = ?5, updated_at = ?6
       WHERE account_id = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
       AND title <> ?5 AND EXISTS (
         SELECT 1 FROM files WHERE account_id = ?1 AND item_id = ?2 AND document_key IS NULL
       )`,
      )
      .bind(account, id, input.revision, revision, input.name, now),
    incrementItemVersion(db, "file", "changes() = 1").bind(account),
  ]);
  return {
    version,
    value: {
      changed: item!.meta.changes > 0,
      file: row?.documentKey === null ? decodeFile(row) : null,
    },
  };
};

export const updateFileTagsWithVersion = async (
  db: D1Database,
  account: string,
  id: string,
  input: typeof FileTagUpdate.Type,
  now: number,
) => {
  const revision = crypto.randomUUID();
  const tagIds = JSON.stringify([...new Set(input.tagIds)]);
  const {
    results: [item],
    row,
    version,
  } = await fileBatch(db, account, id, [
    db
      .prepare(
        `UPDATE items SET revision = ?4, updated_at = ?5
       WHERE account_id = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
       AND EXISTS (SELECT 1 FROM files WHERE account_id = ?1 AND item_id = ?2)
       AND ${tagsAreAvailable("?6")}`,
      )
      .bind(account, id, input.revision, revision, now, tagIds),
    deleteTags(db, account, id, revision),
    insertTags(db, account, id, revision, tagIds),
    incrementItemVersion(db, "file", claimed).bind(account, id, revision),
  ]);
  return {
    version,
    value: {
      changed: item!.meta.changes > 0,
      file: row ? decodeFile(row) : null,
    },
  };
};

const objectLifetime = 60 * 60_000;
const markdownType = "text/markdown";
const documentKey = (account: string, id: string, revision: string) =>
  `documents/${account}/${id}/${revision}.md`;

const reserveObject = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
  key: string,
  kind: "body" | "image",
  mediaType: string,
  bytes: Uint8Array | ArrayBuffer,
  now: number,
) => {
  const reserved = await db
    .prepare(
      `INSERT INTO file_objects (key, account_id, item_id, kind, state, expires_at)
       SELECT ?1, ?2, ?3, ?4, 'pending', ?5
       WHERE ?4 = 'body' OR EXISTS (
         SELECT 1 FROM files WHERE account_id = ?2 AND item_id = ?3 AND document_key IS NOT NULL
       )
       ON CONFLICT DO NOTHING`,
    )
    .bind(key, account, id, kind, now + objectLifetime)
    .run();
  if (!reserved.meta.changes) return false;
  const stored = await putImmutableFileObject(
    db,
    bucket,
    account,
    key,
    bytes,
    mediaType,
  );
  if (!stored) throw new Error("Could not reserve a document object.");
  return true;
};

export const createDocumentWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  {
    id = crypto.randomUUID(),
    title = "Untitled document",
    markdown = "",
    tagIds = [],
  }: typeof FileDocumentCreate.Type,
  now: number,
) => {
  const existing = await fileBatch(db, account, id);
  const document = await documentFromRow(bucket, existing.row);
  if (document)
    return { value: { document, changed: false }, version: existing.version };
  const revision = crypto.randomUUID();
  const key = documentKey(account, id, revision);
  const bytes = new TextEncoder().encode(markdown);
  const ids = JSON.stringify([...new Set(tagIds)]);
  if (
    !(await reserveObject(
      db,
      bucket,
      account,
      id,
      key,
      "body",
      markdownType,
      bytes,
      now,
    ))
  )
    throw new Error("Could not reserve the document body.");
  const { row, version } = await fileBatch(db, account, id, [
    db
      .prepare(
        `INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
       SELECT ?1, ?2, 'file', ?3, ?4, ?5, ?5
       WHERE EXISTS (SELECT 1 FROM file_objects WHERE key = ?6 AND state = 'pending')
         AND ${tagsAreAvailable("?7")}
       ON CONFLICT DO NOTHING`,
      )
      .bind(account, id, title, revision, now, key, ids),
    db
      .prepare(
        `INSERT INTO files (account_id, item_id, media_type, size, document_key)
       SELECT ?1, ?2, ?4, ?5, ?6 WHERE ${claimed}`,
      )
      .bind(account, id, revision, markdownType, bytes.byteLength, key),
    insertTags(db, account, id, revision, ids),
    db
      .prepare(
        `UPDATE file_objects SET state = 'live', expires_at = NULL
       WHERE key = ?4 AND ${claimed}`,
      )
      .bind(account, id, revision, key),
    incrementItemVersion(db, "file", claimed).bind(account, id, revision),
  ]);
  const value =
    row?.revision === revision
      ? { document: { file: decodeFile(row), markdown }, changed: true }
      : { document: await documentFromRow(bucket, row), changed: false };
  return { value, version };
};

const documentFromRow = async (
  bucket: R2Bucket,
  row: FileRow | undefined | null,
): Promise<FileDocument | null> => {
  if (!row?.documentKey) return null;
  const object = await bucket.get(row.documentKey);
  if (!object) throw new Error("The document body is unavailable.");
  const markdown = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await object.arrayBuffer(),
  );
  return { file: decodeFile(row), markdown };
};

export const readDocument = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
) =>
  documentFromRow(
    bucket,
    await fileStatement(db, account, id).first<FileRow>(),
  );

export const updateDocumentWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
  input: typeof FileDocumentUpdate.Type,
  now: number,
) => {
  const conflict = (row: FileRow, version: number) => ({
    value: "conflict" as const,
    version,
    readCurrent: () => documentFromRow(bucket, row),
  });
  const initial = await fileBatch(db, account, id);
  if (!initial.row?.documentKey)
    return { value: "missing" as const, version: initial.version };
  if (initial.row.revision !== input.revision)
    return conflict(initial.row, initial.version);

  const revision = crypto.randomUUID();
  const key = documentKey(account, id, revision);
  const bytes = new TextEncoder().encode(input.markdown);
  const linked = JSON.stringify(
    [...markdownImageIds(input.markdown, fileImagesApi(id))].map((image) =>
      fileImageKey(account, id, image),
    ),
  );
  if (
    !(await reserveObject(
      db,
      bucket,
      account,
      id,
      key,
      "body",
      markdownType,
      bytes,
      now,
    ))
  )
    throw new Error("Could not reserve the document body.");

  const {
    results: [item],
    row: current,
    version,
  } = await fileBatch(db, account, id, [
    db
      .prepare(
        `UPDATE items SET revision = ?4, title = ?5, updated_at = ?6
       WHERE account_id = ?1 AND id = ?2 AND revision = ?3
         AND EXISTS (SELECT 1 FROM file_objects WHERE key = ?7 AND state = 'pending')
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?8) AS linked
           WHERE NOT EXISTS (
             SELECT 1 FROM file_objects WHERE key = linked.value AND state IN ('staged', 'live')
           )
         )`,
      )
      .bind(
        account,
        id,
        input.revision,
        revision,
        input.title,
        now,
        key,
        linked,
      ),
    db
      .prepare(
        `UPDATE files SET document_key = ?4, size = ?5
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
      )
      .bind(account, id, revision, key, bytes.byteLength),
    db
      .prepare(
        `UPDATE file_objects
       SET state = 'live', expires_at = NULL
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}
         AND (key = ?4 OR key IN (SELECT value FROM json_each(?5)))`,
      )
      .bind(account, id, revision, key, linked),
    db
      .prepare(
        `UPDATE file_objects SET expires_at = ?6
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}
         AND state = 'live' AND expires_at IS NULL AND key <> ?4
         AND key NOT IN (SELECT value FROM json_each(?5))`,
      )
      .bind(account, id, revision, key, linked, now + objectLifetime),
    incrementItemVersion(db, "file", claimed).bind(account, id, revision),
  ]);
  if (!current) return { value: "missing" as const, version };
  if (!item!.meta.changes)
    return current.revision === input.revision
      ? { value: "image_unavailable" as const, version }
      : conflict(current, version);
  return {
    value: { file: decodeFile(current), markdown: input.markdown },
    version,
  };
};

export const createDocumentImage = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
  image: string,
  mediaType: string,
  bytes: ArrayBuffer,
  now: number,
) => {
  const key = fileImageKey(account, id, image);
  if (
    !(await reserveObject(
      db,
      bucket,
      account,
      id,
      key,
      "image",
      mediaType,
      bytes,
      now,
    ))
  )
    return false;
  const saved = await db
    .prepare(
      `UPDATE file_objects SET state = 'staged'
     WHERE key = ?3 AND state = 'pending' AND EXISTS (
       SELECT 1 FROM files WHERE account_id = ?1 AND item_id = ?2 AND document_key IS NOT NULL
     ) RETURNING key`,
    )
    .bind(account, id, key)
    .first();
  return saved !== null;
};

export const readDocumentImage = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
  image: string,
) => {
  const key = fileImageKey(account, id, image);
  const row = await db
    .prepare(
      `SELECT 1 FROM file_objects
     WHERE key = ?3 AND (state = 'staged' OR (state = 'live' AND expires_at IS NULL))
       AND EXISTS (SELECT 1 FROM files WHERE account_id = ?1 AND item_id = ?2 AND document_key IS NOT NULL)`,
    )
    .bind(account, id, key)
    .first();
  return row ? bucket.get(key) : null;
};

const purgeFileObjects = async (
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  owner?: { account: string; id: string },
) => {
  const where = owner ? "AND account_id = ?2 AND item_id = ?3" : "";
  const query = db.prepare(
    `UPDATE file_objects SET state = 'removed'
     WHERE key IN (
       SELECT key FROM file_objects WHERE expires_at <= ?1 ${where}
       ORDER BY expires_at LIMIT 100
     ) RETURNING key`,
  );
  const { results } = await (
    owner ? query.bind(now, owner.account, owner.id) : query.bind(now)
  ).all<{ key: string }>();
  if (!results.length) return;
  await bucket.delete(results.map(({ key }) => key));
  await db.batch(
    results.map(({ key }) =>
      db
        .prepare("DELETE FROM file_objects WHERE key = ? AND state = 'removed'")
        .bind(key),
    ),
  );
};

export const collectFileObjects = (db: D1Database, bucket: R2Bucket) =>
  purgeFileObjects(db, bucket, Date.now());

export const deleteFileWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  id: string,
  revision: string,
  now: number,
) => {
  const {
    results: [, , removed],
    row,
    version,
  } = await fileBatch(db, account, id, [
    db
      .prepare(
        `INSERT INTO file_objects (key, account_id, item_id, kind, state, expires_at)
       SELECT ?4, ?1, ?2, 'upload', 'removed', ?5 FROM files
       WHERE account_id = ?1 AND item_id = ?2 AND document_key IS NULL AND ${claimed}
       ON CONFLICT DO NOTHING`,
      )
      .bind(account, id, revision, fileObjectKey(account, id), now),
    db
      .prepare(
        `UPDATE file_objects SET expires_at = ?4
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}
         AND state <> 'pending'`,
      )
      .bind(account, id, revision, now),
    db
      .prepare(
        `DELETE FROM items WHERE account_id = ? AND id = ? AND revision = ? AND kind = 'file'`,
      )
      .bind(account, id, revision),
    incrementItemVersion(db, "file", "changes() = 1").bind(account),
  ]);
  if (!removed!.meta.changes) {
    return { value: row ? decodeFile(row) : null, version };
  }
  await purgeFileObjects(db, bucket, now, { account, id }).catch(() =>
    console.warn("Could not collect deleted file objects"),
  );
  return { value: "deleted" as const, version };
};

// Keep the original result types for callers that don't need a sync receipt.
const withoutVersion =
  <Args extends unknown[], Result extends { value: unknown; version: number }>(
    write: (...args: Args) => Promise<Result>,
  ) =>
  async (...args: Args): Promise<Result["value"]> =>
    (await write(...args)).value;

export const createFile = withoutVersion(createFileWithVersion);
export const renameFile = withoutVersion(renameFileWithVersion);
export const updateFileTags = withoutVersion(updateFileTagsWithVersion);
export const createDocument = withoutVersion(createDocumentWithVersion);
export const updateDocument = withoutVersion(updateDocumentWithVersion);
export const deleteFile = withoutVersion(deleteFileWithVersion);
