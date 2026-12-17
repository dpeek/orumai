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
import { type Tag, tagNameKey } from "../items-contract.ts";
import { markdownImageIds } from "../markdown-images.ts";
import { accountSoup, workspaceSoup, type SoupTables } from "./soup-scope.ts";
import {
  readableWorkspaceIndexes,
  workspaceContentAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";
import { putWorkspaceFileObject } from "./account-object-writes.ts";
import {
  contentCreationGuard,
  contentWriteGuard,
  resolveContentScope,
  type ContentScope,
  type ResolvedContentScope,
} from "./content-scope.ts";
import {
  claimedIn,
  incrementItemVersion,
  itemVersionStatement,
  tagsAreAvailable,
  validItemId,
} from "./items-store.ts";

type FileRow = Omit<StoredFile, "tagIds" | "authored"> & {
  tagIds: string;
  documentKey: string | null;
  bodyKey: string | null;
  uploadKey: string | null;
};
type FileWithTagsRow = Omit<FileRow, "tagIds"> & { tags: string };

const objectForFile = `o.workspace_id = f.workspace_id AND o.item_id = f.item_id`;
const readableUpload = `(
  f.upload_key = (
    SELECT account_id || '/' || f.item_id FROM account_initial_workspaces
    WHERE workspace_id = f.workspace_id
  ) OR EXISTS (
    SELECT 1 FROM workspace_file_objects o WHERE ${objectForFile}
      AND o.key = f.upload_key AND o.kind = 'upload' AND o.state = 'live'
  )
)`;
const fileColumns = `i.id, i.title AS name, i.revision, i.created_at AS createdAt,
  i.updated_at AS updatedAt, f.media_type AS mediaType, f.size,
  f.preview_type AS previewType, f.document_key AS documentKey,
  CASE WHEN ${readableUpload} THEN f.upload_key END AS uploadKey,
  (SELECT o.key FROM workspace_file_objects o WHERE ${objectForFile}
    AND o.key = f.document_key AND o.kind = 'body' AND o.state = 'live') AS bodyKey`;
const fileSource = `
  FROM workspace_items i JOIN workspace_files f
    ON f.workspace_id = i.workspace_id AND f.item_id = i.id
  WHERE i.workspace_id = ?1 AND i.kind = 'file' AND ${workspaceContentAccess("?1", "?2")}`;
const fileTags = `FROM workspace_item_tags it JOIN workspace_tags t
  ON t.workspace_id = it.workspace_id AND t.id = it.tag_id
  WHERE it.workspace_id = i.workspace_id AND it.item_id = i.id`;
const fileProjection = `SELECT ${fileColumns}, (
  SELECT json_group_array(it.tag_id) ${fileTags} AND ${validItemId("it.tag_id")}
) AS tagIds ${fileSource}`;
const fileWithTagsProjection = `SELECT ${fileColumns}, (
  SELECT json_group_array(json_object('id', t.id, 'name', t.name) ORDER BY t.name_key) ${fileTags}
) AS tags ${fileSource}`;
const fileOrder = "ORDER BY i.created_at DESC, i.id DESC";

export const recentDocuments = async (
  db: D1Database,
  account: string,
  since: number,
  now: number,
  limit: number,
) => {
  const scope = await resolveContentScope(db, account);
  const { results } = await db
    .prepare(
      `SELECT i.id, i.title, i.updated_at AS updatedAt ${fileSource}
       AND f.document_key IS NOT NULL AND i.updated_at BETWEEN ?3 AND ?4
       ORDER BY i.updated_at DESC, i.id DESC LIMIT ?5`,
    )
    .bind(scope.workspaceId, scope.accountId, since, now, limit)
    .all<{ id: string; title: string; updatedAt: number }>();
  return results;
};

const fileStatement = (
  db: D1Database,
  scope: ResolvedContentScope,
  id: string,
) => {
  const guard = contentCreationGuard(scope);
  return db
    .prepare(`${fileProjection} AND i.id = ?3 AND ${guard.sql}`)
    .bind(scope.workspaceId, scope.accountId, id, ...guard.bindings);
};

export const scopedFileDownload = async (
  db: D1Database,
  actor: WorkspaceActor,
  workspaceId: string,
  id: string,
  accessRevision?: string,
) => {
  const scope = readableWorkspaceIndexes(actor, accessRevision);
  return db
    .prepare(
      `WITH readable AS (${scope.sql})
     SELECT ${fileColumns}, w.accessRevision
     FROM readable w JOIN workspace_items i ON i.workspace_id = w.id
     JOIN workspace_files f ON f.workspace_id = w.id AND f.item_id = i.id
     WHERE w.id = ? AND i.id = ? AND i.kind = 'file'`,
    )
    .bind(...scope.bindings, workspaceId, id)
    .first<
      Pick<FileRow, "name" | "uploadKey" | "bodyKey"> & {
        accessRevision: string;
      }
    >();
};

const decodeFile = ({
  tagIds,
  documentKey,
  uploadKey: _,
  bodyKey: _body,
  ...file
}: FileRow): StoredFile => ({
  ...file,
  authored: documentKey !== null,
  tagIds: JSON.parse(tagIds) as readonly string[],
});
const decodeFileWithTags = ({ tags, ...file }: FileWithTagsRow) => ({
  ...file,
  tags: JSON.parse(tags) as readonly Tag[],
});

export const getFile = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const row = await fileStatement(db, scope, id).first<FileRow>();
  return row ? decodeFile(row) : null;
};

export const getUploadedFile = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const row = await fileStatement(db, scope, id).first<FileRow>();
  return row && row.documentKey === null && row.uploadKey
    ? { file: decodeFile(row), key: row.uploadKey }
    : null;
};

export const getFileWithTags = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const row = await db
    .prepare(`${fileWithTagsProjection} AND i.id = ?3`)
    .bind(scope.workspaceId, scope.accountId, id)
    .first<FileWithTagsRow>();
  return row ? decodeFileWithTags(row) : null;
};

export const searchFiles = async (
  db: D1Database,
  collection: ContentScope,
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
  const scope = await resolveContentScope(db, collection);
  const { results } = await db
    .prepare(
      `${fileWithTagsProjection}
      AND instr(lower(i.title), lower(?3)) > 0
      AND (?4 IS NULL OR EXISTS (SELECT 1 ${fileTags} AND t.name_key = ?4))
      ${fileOrder} LIMIT ?5 OFFSET ?6`,
    )
    .bind(
      scope.workspaceId,
      scope.accountId,
      query,
      tag === undefined ? null : tagNameKey(tag),
      limit,
      offset,
    )
    .all<FileWithTagsRow>();
  return results.map(decodeFileWithTags);
};

const versionStatement = (db: D1Database, scope: ResolvedContentScope) =>
  scope.column === "account_id"
    ? itemVersionStatement(db, "file", scope.id)
    : db
        .prepare(
          `SELECT coalesce(max(version), 0) AS version FROM workspace_item_changes
       WHERE workspace_id = ?1 AND ${workspaceContentAccess("?1", "?2")}`,
        )
        .bind(scope.workspaceId, scope.accountId);

export const fileVersion = async (db: D1Database, collection: ContentScope) =>
  (await versionStatement(
    db,
    await resolveContentScope(db, collection),
  ).first<number>("version")) ?? 0;

export const fileIndex = async (db: D1Database, collection: ContentScope) => {
  const scope = await resolveContentScope(db, collection);
  const [fileRows, tagRows, versionRows] = await db.batch<
    FileRow | Tag | { version: number }
  >([
    db
      .prepare(`${fileProjection} ${fileOrder}`)
      .bind(scope.workspaceId, scope.accountId),
    db
      .prepare(
        `SELECT id, name FROM workspace_tags WHERE workspace_id = ?1
       AND ${workspaceContentAccess("?1", "?2")} AND ${validItemId("id")} ORDER BY name_key`,
      )
      .bind(scope.workspaceId, scope.accountId),
    versionStatement(db, scope),
  ]);
  return {
    files: (fileRows!.results as FileRow[]).map(decodeFile),
    tags: tagRows!.results as Tag[],
    version:
      (versionRows!.results[0] as { version: number } | undefined)?.version ??
      0,
  };
};

const advanceVersion = (
  db: D1Database,
  scope: ResolvedContentScope,
  condition: string,
  ...bindings: string[]
) =>
  scope.column === "account_id"
    ? [incrementItemVersion(db, "file", condition).bind(scope.id, ...bindings)]
    : [];

const fileBatch = async (
  db: D1Database,
  scope: ResolvedContentScope,
  id: string,
  writes: D1PreparedStatement[] = [],
) => {
  const results = await db.batch<FileRow | { version: number }>([
    ...writes,
    fileStatement(db, scope, id),
    versionStatement(db, scope),
  ]);
  const row = results[writes.length]!.results[0] as FileRow | undefined;
  const clock = results[writes.length + 1]!.results[0] as
    { version: number } | undefined;
  return { results, row, version: clock?.version ?? 0 };
};

const objectLifetime = 60 * 60_000;
const markdownType = "text/markdown";
const objectPrefix = (scope: ResolvedContentScope) =>
  scope.prefix ? `workspace-content/${scope.workspaceId}` : scope.id;
const documentKey = (
  scope: ResolvedContentScope,
  id: string,
  revision: string,
) => `documents/${objectPrefix(scope)}/${id}/${revision}.md`;

const reserveObject = async (
  db: D1Database,
  bucket: R2Bucket,
  scope: ResolvedContentScope,
  id: string,
  object: {
    key: string;
    kind: "body" | "image" | "upload";
    imageId?: string;
    mediaType?: string;
    bytes: Uint8Array | ArrayBuffer;
    fingerprint?: string;
  },
  now: number,
) => {
  const { prefix, column } = scope;
  const imageColumn = prefix ? ", image_id" : "";
  const imageValue = prefix ? ", ?7" : "";
  const guard = contentCreationGuard(scope);
  const reserved = await db
    .prepare(
      `INSERT INTO ${prefix}file_objects (${column}, item_id, key, kind, state, expires_at${imageColumn})
     SELECT ?1, ?2, ?3, ?4, 'pending', ?5${imageValue}
     WHERE ${contentWriteGuard(scope, "?6")} AND (?4 <> 'image' OR EXISTS (
       SELECT 1 FROM workspace_files f JOIN workspace_items i
         ON i.workspace_id = f.workspace_id AND i.id = f.item_id AND i.kind = 'file'
       WHERE f.workspace_id = ${prefix ? "?1" : "(SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?1)"}
         AND f.item_id = ?2 AND f.document_key IS NOT NULL
     )) AND ${guard.sql}
     ON CONFLICT DO NOTHING`,
    )
    .bind(
      scope.id,
      id,
      object.key,
      object.kind,
      now + objectLifetime,
      scope.accountId,
      ...(prefix ? [object.imageId ?? null] : []),
      ...guard.bindings,
    )
    .run();
  if (!reserved.meta.changes) {
    if (
      !object.fingerprint ||
      !(await db
        .prepare(
          `SELECT 1 FROM ${prefix}file_objects
       WHERE ${column} = ?1 AND item_id = ?2 AND key = ?3 AND state = 'pending'
       AND ${contentWriteGuard(scope, "?4")} AND ${guard.sql}`,
        )
        .bind(scope.id, id, object.key, scope.accountId, ...guard.bindings)
        .first())
    )
      return false;
  }
  const stored = await putWorkspaceFileObject(db, bucket, scope, id, object);
  if (
    !stored &&
    (!object.fingerprint ||
      (await bucket.head(object.key))?.customMetadata?.fingerprint !==
        object.fingerprint)
  )
    throw new Error("Could not store the reserved file object.");
  return true;
};

const pendingObject = (
  scope: ResolvedContentScope,
  key: string,
  kind: "body" | "upload",
) =>
  `EXISTS (SELECT 1 FROM ${scope.prefix}file_objects WHERE ${scope.column} = ?1
    AND item_id = ?2 AND key = ${key} AND kind = '${kind}' AND state = 'pending')`;

const publishObject = (
  db: D1Database,
  scope: ResolvedContentScope,
  id: string,
  revision: string,
  key: string,
) =>
  db
    .prepare(
      `UPDATE ${scope.prefix}file_objects SET state = 'live', expires_at = NULL
     WHERE ${scope.column} = ?1 AND item_id = ?2 AND key = ?4 AND state = 'pending'
       AND ${claimedIn(scope)}`,
    )
    .bind(scope.id, id, revision, key);

export const createFileWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  metadata: Pick<StoredFile, "name" | "mediaType" | "previewType">,
  bytes: ArrayBuffer,
  now: number,
  requestId?: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const id = requestId ?? crypto.randomUUID();
  const revision = crypto.randomUUID();
  const key = `${objectPrefix(scope)}/${id}`;
  const fingerprint = requestId
    ? JSON.stringify([
        metadata.name,
        metadata.mediaType,
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex(),
      ])
    : undefined;
  const guard = contentCreationGuard(scope);
  const recover = async () => {
    if (
      !fingerprint ||
      !(await db
        .prepare(`SELECT 1 WHERE ${guard.sql}`)
        .bind(...guard.bindings)
        .first())
    )
      return null;
    const { row, version } = await fileBatch(db, scope, id);
    if (
      !row ||
      row.uploadKey !== key ||
      (await bucket.head(key))?.customMetadata?.fingerprint !== fingerprint
    )
      return null;
    return { value: decodeFile(row), version };
  };
  try {
    if (
      !(await reserveObject(
        db,
        bucket,
        scope,
        id,
        {
          key,
          kind: "upload",
          bytes,
          ...(fingerprint ? { fingerprint } : {}),
        },
        now,
      ))
    )
      throw new Error("Could not reserve an upload key.");
  } catch (error) {
    const recovered = await recover();
    if (recovered) return recovered;
    throw error;
  }

  const writes = [
    db
      .prepare(
        `INSERT INTO ${prefix}items (${column}, id, kind, title, revision, created_at, updated_at)
       SELECT ?1, ?2, 'file', ?3, ?4, ?5, ?5
       WHERE ${contentWriteGuard(scope, "?7")} AND ${guard.sql} AND ${pendingObject(scope, "?6", "upload")}
       ON CONFLICT DO NOTHING`,
      )
      .bind(
        scope.id,
        id,
        metadata.name,
        revision,
        now,
        key,
        scope.accountId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `INSERT INTO ${prefix}files (${column}, item_id, media_type, size, preview_type${prefix ? ", upload_key" : ""})
       SELECT ?1, ?2, ?4, ?5, ?6${prefix ? ", ?7" : ""} WHERE ${claimedIn(scope)}`,
      )
      .bind(
        scope.id,
        id,
        revision,
        metadata.mediaType,
        bytes.byteLength,
        metadata.previewType,
        ...(prefix ? [key] : []),
      ),
    publishObject(db, scope, id, revision, key),
    ...advanceVersion(db, scope, claimedIn(scope), id, revision),
  ];
  const { row, version } = await fileBatch(db, scope, id, writes).catch(
    async (error) => {
      // A lost response can leave a committed batch. The reservation stays
      // collectible if the transaction did not publish the object.
      if (requestId && !(await recover())) throw error;
      const snapshot = await fileBatch(db, scope, id);
      if (!snapshot.row) throw error;
      return snapshot;
    },
  );
  if (!row) throw new Error("The uploaded file is unavailable.");
  if (requestId && row.revision !== revision) {
    const recovered = await recover();
    if (!recovered) throw new Error("The uploaded file is unavailable.");
    return recovered;
  }
  return { value: decodeFile(row), version };
};

export const renameFileWithVersion = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
  input: typeof FileRename.Type,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const revision = crypto.randomUUID();
  const guard = contentCreationGuard(scope);
  const {
    results: [item],
    row,
    version,
  } = await fileBatch(db, scope, id, [
    db
      .prepare(
        `UPDATE ${prefix}items SET revision = ?4, title = ?5, updated_at = ?6
       WHERE ${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
       AND ${contentWriteGuard(scope, "?7")} AND title <> ?5 AND EXISTS (
         SELECT 1 FROM ${prefix}files WHERE ${column} = ?1 AND item_id = ?2 AND document_key IS NULL
       ) AND ${guard.sql}`,
      )
      .bind(
        scope.id,
        id,
        input.revision,
        revision,
        input.name,
        now,
        scope.accountId,
        ...guard.bindings,
      ),
    ...advanceVersion(db, scope, "changes() = 1"),
  ]);
  return {
    version,
    value: {
      changed: item!.meta.changes > 0,
      file: row?.documentKey === null ? decodeFile(row) : null,
    },
  };
};

const insertFileTags = (
  db: D1Database,
  scope: ResolvedContentScope,
  id: string,
  revision: string,
  ids: string,
) =>
  db
    .prepare(
      `INSERT INTO ${scope.prefix}item_tags (${scope.column}, item_id, tag_id)
     SELECT ?1, ?2, value FROM json_each(?4) WHERE ${claimedIn(scope)}`,
    )
    .bind(scope.id, id, revision, ids);

export const updateFileTagsWithVersion = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
  input: typeof FileTagUpdate.Type,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const revision = crypto.randomUUID();
  const tagIds = JSON.stringify([...new Set(input.tagIds)]);
  const guard = contentCreationGuard(scope);
  const {
    results: [item],
    row,
    version,
  } = await fileBatch(db, scope, id, [
    db
      .prepare(
        `UPDATE ${prefix}items SET revision = ?4, updated_at = ?5
       WHERE ${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
       AND ${contentWriteGuard(scope, "?7")}
       AND EXISTS (SELECT 1 FROM ${prefix}files WHERE ${column} = ?1 AND item_id = ?2)
       AND ${tagsAreAvailable("?6", scope)} AND ${guard.sql}`,
      )
      .bind(
        scope.id,
        id,
        input.revision,
        revision,
        now,
        tagIds,
        scope.accountId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `DELETE FROM ${prefix}item_tags WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)}`,
      )
      .bind(scope.id, id, revision),
    insertFileTags(db, scope, id, revision, tagIds),
    ...advanceVersion(db, scope, claimedIn(scope), id, revision),
  ]);
  return {
    version,
    value: {
      changed: item!.meta.changes > 0,
      file: row ? decodeFile(row) : null,
    },
  };
};

const documentFromRow = async (
  db: D1Database,
  bucket: R2Bucket,
  scope: ResolvedContentScope,
  row: FileRow | undefined | null,
): Promise<FileDocument | null> => {
  if (!row?.documentKey) return null;
  const object = row.bodyKey ? await bucket.get(row.bodyKey) : null;
  if (!object) throw new Error("The document body is unavailable.");
  const markdown = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await object.arrayBuffer(),
  );
  // A workspace grant or the document itself can disappear during the R2 read.
  if (scope.guard) {
    const current = await fileStatement(db, scope, row.id).first<FileRow>();
    if (current?.bodyKey !== row.bodyKey) return null;
  }
  return { file: decodeFile(row), markdown };
};

export const createDocumentWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  {
    id = crypto.randomUUID(),
    title = "Untitled document",
    markdown = "",
    tagIds = [],
  }: typeof FileDocumentCreate.Type,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const existing = await fileBatch(db, scope, id);
  const document = await documentFromRow(db, bucket, scope, existing.row);
  if (document)
    return { value: { document, changed: false }, version: existing.version };

  const revision = crypto.randomUUID();
  const key = documentKey(scope, id, revision);
  const bytes = new TextEncoder().encode(markdown);
  const ids = JSON.stringify([...new Set(tagIds)]);
  if (
    !(await reserveObject(
      db,
      bucket,
      scope,
      id,
      { key, kind: "body", mediaType: markdownType, bytes },
      now,
    ))
  )
    throw new Error("Could not reserve the document body.");
  const guard = contentCreationGuard(scope);
  const { row, version } = await fileBatch(db, scope, id, [
    db
      .prepare(
        `INSERT INTO ${prefix}items (${column}, id, kind, title, revision, created_at, updated_at)
       SELECT ?1, ?2, 'file', ?3, ?4, ?5, ?5
       WHERE ${contentWriteGuard(scope, "?8")} AND ${pendingObject(scope, "?6", "body")}
         AND ${tagsAreAvailable("?7", scope)} AND ${guard.sql}
       ON CONFLICT DO NOTHING`,
      )
      .bind(
        scope.id,
        id,
        title,
        revision,
        now,
        key,
        ids,
        scope.accountId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `INSERT INTO ${prefix}files (${column}, item_id, media_type, size, document_key)
       SELECT ?1, ?2, ?4, ?5, ?6 WHERE ${claimedIn(scope)}`,
      )
      .bind(scope.id, id, revision, markdownType, bytes.byteLength, key),
    insertFileTags(db, scope, id, revision, ids),
    publishObject(db, scope, id, revision, key),
    ...advanceVersion(db, scope, claimedIn(scope), id, revision),
  ]);
  const value =
    row?.revision === revision
      ? { document: { file: decodeFile(row), markdown }, changed: true }
      : {
          document: await documentFromRow(db, bucket, scope, row),
          changed: false,
        };
  return { value, version };
};

export const readDocument = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const row = await fileStatement(db, scope, id).first<FileRow>();
  return documentFromRow(db, bucket, scope, row);
};

export const updateDocumentWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  id: string,
  input: typeof FileDocumentUpdate.Type,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const conflict = (row: FileRow, version: number) => ({
    value: "conflict" as const,
    version,
    readCurrent: async () => {
      await resolveContentScope(db, collection);
      return documentFromRow(db, bucket, scope, row);
    },
  });
  const initial = await fileBatch(db, scope, id);
  if (!initial.row?.documentKey)
    return { value: "missing" as const, version: initial.version };
  if (initial.row.revision !== input.revision)
    return conflict(initial.row, initial.version);

  const revision = crypto.randomUUID();
  const key = documentKey(scope, id, revision);
  const bytes = new TextEncoder().encode(input.markdown);
  const linked = JSON.stringify([
    ...markdownImageIds(input.markdown, fileImagesApi(id)),
  ]);
  if (
    !(await reserveObject(
      db,
      bucket,
      scope,
      id,
      { key, kind: "body", mediaType: markdownType, bytes },
      now,
    ))
  )
    throw new Error("Could not reserve the document body.");
  const linkedImages = `SELECT o.key FROM workspace_file_objects o
    JOIN json_each(?4) linked ON linked.value = o.image_id
    WHERE o.workspace_id = ?5 AND o.item_id = ?2 AND o.kind = 'image'
      AND o.state IN ('staged', 'live')`;
  const guard = contentCreationGuard(scope);
  const {
    results: [item],
    row: current,
    version,
  } = await fileBatch(db, scope, id, [
    db
      .prepare(
        `UPDATE ${prefix}items SET revision = ?4, title = ?5, updated_at = ?6
       WHERE ${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
         AND ${contentWriteGuard(scope, "?10")} AND ${pendingObject(scope, "?7", "body")}
         AND EXISTS (SELECT 1 FROM ${prefix}files WHERE ${column} = ?1 AND item_id = ?2 AND document_key IS NOT NULL)
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?8) linked
           WHERE NOT EXISTS (
             SELECT 1 FROM workspace_file_objects o WHERE o.workspace_id = ?9 AND o.item_id = ?2
               AND o.kind = 'image' AND o.image_id = linked.value AND o.state IN ('staged', 'live')
           )
         ) AND ${guard.sql}`,
      )
      .bind(
        scope.id,
        id,
        input.revision,
        revision,
        input.title,
        now,
        key,
        linked,
        scope.workspaceId,
        scope.accountId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `UPDATE ${prefix}files SET document_key = ?4, size = ?5
       WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)}`,
      )
      .bind(scope.id, id, revision, key, bytes.byteLength),
    publishObject(db, scope, id, revision, key),
    db
      .prepare(
        `UPDATE ${prefix}file_objects SET state = 'live', expires_at = NULL
       WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)}
         AND key IN (${linkedImages})`,
      )
      .bind(scope.id, id, revision, linked, scope.workspaceId),
    db
      .prepare(
        `UPDATE ${prefix}file_objects SET expires_at = ?6
       WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)}
         AND kind IN ('body', 'image') AND state = 'live' AND expires_at IS NULL AND key <> ?7
         AND key NOT IN (${linkedImages})`,
      )
      .bind(
        scope.id,
        id,
        revision,
        linked,
        scope.workspaceId,
        now + objectLifetime,
        key,
      ),
    ...advanceVersion(db, scope, claimedIn(scope), id, revision),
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
  collection: ContentScope,
  id: string,
  image: string,
  mediaType: string,
  bytes: ArrayBuffer,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const key = fileImageKey(objectPrefix(scope), id, image);
  if (
    !(await reserveObject(
      db,
      bucket,
      scope,
      id,
      { key, kind: "image", imageId: image, mediaType, bytes },
      now,
    ))
  )
    return false;
  const guard = contentCreationGuard(scope);
  const saved = await db
    .prepare(
      `UPDATE ${prefix}file_objects SET state = 'staged'
     WHERE ${column} = ?1 AND item_id = ?2 AND key = ?3 AND kind = 'image' AND state = 'pending'
       AND ${contentWriteGuard(scope, "?4")} AND EXISTS (
         SELECT 1 FROM workspace_files f JOIN workspace_items i
           ON i.workspace_id = f.workspace_id AND i.id = f.item_id AND i.kind = 'file'
         WHERE f.workspace_id = ?5 AND f.item_id = ?2 AND f.document_key IS NOT NULL
       ) AND ${guard.sql} RETURNING key`,
    )
    .bind(
      scope.id,
      id,
      key,
      scope.accountId,
      scope.workspaceId,
      ...guard.bindings,
    )
    .first();
  return saved !== null;
};

export const readDocumentImage = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  id: string,
  image: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const imageKey = () => {
    const guard = contentCreationGuard(scope);
    return db
      .prepare(
        `SELECT o.key FROM workspace_file_objects o
     JOIN workspace_files f ON ${objectForFile}
     JOIN workspace_items i ON i.workspace_id = f.workspace_id AND i.id = f.item_id AND i.kind = 'file'
     WHERE o.workspace_id = ?1 AND o.item_id = ?2 AND o.kind = 'image' AND o.image_id = ?3
       AND ${workspaceContentAccess("?1", "?4")} AND f.document_key IS NOT NULL
       AND (o.state = 'staged' OR (o.state = 'live' AND o.expires_at IS NULL))
       AND ${guard.sql}`,
      )
      .bind(scope.workspaceId, id, image, scope.accountId, ...guard.bindings)
      .first<string>("key");
  };
  const key = await imageKey();
  if (!key) return null;
  const object = await bucket.get(key);
  if (object && scope.guard && (await imageKey()) !== key) {
    await object.body.cancel().catch(() => {});
    return null;
  }
  return object;
};

const purgeFileObjects = async (
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  { prefix, column }: SoupTables,
  owner?: { scope: ResolvedContentScope; id: string },
) => {
  const table = `${prefix}file_objects`;
  const where = owner
    ? `AND o.${column} = ?3 AND o.item_id = ?4 AND o.kind <> 'project-chat-image'`
    : "";
  // The previous Worker still collects its legacy reservations. Process a
  // mirrored reservation through that same row and let the trigger remove it.
  const unmapped = prefix
    ? "AND NOT EXISTS (SELECT 1 FROM file_objects legacy WHERE legacy.key = o.key)"
    : "";
  const retryAt = Date.now() + 5 * 60_000;
  const query = db.prepare(
    `UPDATE ${table} SET state = 'removed', expires_at = ?2
     WHERE key IN (
       SELECT o.key FROM ${table} o WHERE o.expires_at <= ?1 ${where} ${unmapped}
       AND NOT EXISTS (SELECT 1 FROM workspace_files f WHERE f.upload_key = o.key OR f.document_key = o.key)
       AND NOT EXISTS (
         SELECT 1 FROM account_object_writes w WHERE w.bucket = 'file' AND w.key = o.key AND w.expires_at > ?1
       )
       ORDER BY o.expires_at LIMIT 100
     ) RETURNING key`,
  );
  const { results } = await query
    .bind(now, retryAt, ...(owner ? [owner.scope.id, owner.id] : []))
    .all<{ key: string }>();
  if (!results.length) return;
  const keys = results.map(({ key }) => key);
  const claim =
    "state = 'removed' AND expires_at = ?1 AND key IN (SELECT value FROM json_each(?2))";
  try {
    await bucket.delete(keys);
  } catch (error) {
    await db
      .prepare(`UPDATE ${table} SET expires_at = ?3 WHERE ${claim}`)
      .bind(retryAt, JSON.stringify(keys), now)
      .run();
    throw error;
  }
  await db
    .prepare(`DELETE FROM ${table} WHERE ${claim}`)
    .bind(retryAt, JSON.stringify(keys))
    .run();
};

export const collectFileObjects = async (db: D1Database, bucket: R2Bucket) => {
  const now = Date.now();
  await purgeFileObjects(db, bucket, now, accountSoup);
  await purgeFileObjects(db, bucket, now, workspaceSoup);
};

export const deleteFileWithVersion = async (
  db: D1Database,
  bucket: R2Bucket,
  collection: ContentScope,
  id: string,
  revision: string,
  now: number,
) => {
  const scope = await resolveContentScope(db, collection);
  const { prefix, column } = scope;
  const authorized = contentWriteGuard(scope, "?5");
  const guard = contentCreationGuard(scope);
  const {
    results: [, , removed],
    row,
    version,
  } = await fileBatch(db, scope, id, [
    db
      .prepare(
        `INSERT INTO ${prefix}file_objects (key, ${column}, item_id, kind, state, expires_at)
       SELECT f.upload_key, ?1, ?2, 'upload', 'removed', ?4 FROM workspace_files f
       WHERE f.workspace_id = ?6 AND f.item_id = ?2 AND ${readableUpload}
         AND f.document_key IS NULL AND ${claimedIn(scope)} AND ${authorized} AND ${guard.sql}
       ON CONFLICT DO NOTHING`,
      )
      .bind(
        scope.id,
        id,
        revision,
        now,
        scope.accountId,
        scope.workspaceId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `UPDATE ${prefix}file_objects SET expires_at = ?4
       WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)} AND ${authorized}
         AND kind <> 'project-chat-image' AND state <> 'pending' AND ${guard.sql}`,
      )
      .bind(scope.id, id, revision, now, scope.accountId, ...guard.bindings),
    db
      .prepare(
        `DELETE FROM ${prefix}items WHERE ${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'file'
       AND ${contentWriteGuard(scope, "?4")} AND ${guard.sql}`,
      )
      .bind(scope.id, id, revision, scope.accountId, ...guard.bindings),
    ...advanceVersion(db, scope, "changes() = 1"),
  ]);
  if (!removed!.meta.changes)
    return { value: row ? decodeFile(row) : null, version };
  await purgeFileObjects(db, bucket, now, scope, { scope, id }).catch(() =>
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
