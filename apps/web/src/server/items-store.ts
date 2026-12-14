import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import {
  itemKinds,
  normalizeTagName,
  tagNameKey,
  TagName,
  type Tag,
} from "../items-contract.ts";

// Scope items i to the reader's account before applying this predicate.
// Mail requires mailbox grants, and deleted task views can still be undone.
const visibleKinds = itemKinds.map((kind) => `'${kind}'`).join(", ");
export const ownedLink = `EXISTS (
  SELECT 1 FROM links l WHERE l.id = i.id AND l.owner_id = i.account_id
)`;
export const visibleItem = `(i.kind IN (${visibleKinds}) AND (i.kind <> 'link' OR ${ownedLink}) AND (i.kind <> 'view' OR EXISTS (
  SELECT 1 FROM saved_views v WHERE v.account_id = i.account_id AND v.item_id = i.id
    AND v.deleted_receipt IS NULL
)))`;

// Legacy IDs remain in their source tables. Mirror the ItemId UUID v4
// constraint when reading older rows and their membership references.
export const validItemId = (column: string) => `(
  length(CAST(${column} AS BLOB)) = 36
  AND ${column} GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(${column}, '-', '')) = 32
  AND replace(${column}, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
)`;

export const itemTagIdsColumn = `(
  SELECT json_group_array(tag_id)
  FROM item_tags WHERE account_id = i.account_id AND item_id = i.id
    AND ${validItemId("tag_id")}
) AS tagIds`;

const tagSource = "FROM tags WHERE account_id = ?1";
const tagProjection = `SELECT id, name ${tagSource}`;
export const tagCatalog = (db: D1Database, account: string) =>
  db
    .prepare(`${tagProjection} AND ${validItemId("id")} ORDER BY name_key`)
    .bind(account);

// Read the tag's own key after its triggers, in the same batch as the
// write. A concurrent rename must not advance another client's receipt.
const tagItemVersion = (id: "tags.id" | "?2") => `(
  SELECT version FROM item_changes
  WHERE account_id = ?1 AND resource = 'item' AND id = ${id} AND second_id = ''
) AS itemVersion`;
type TagReceipt = { itemVersion: number | null };

export const tagsByIdsStatement = (
  db: D1Database,
  account: string,
  ids: readonly string[],
) =>
  db
    .prepare(`${tagProjection} AND id IN (SELECT value FROM json_each(?2))`)
    .bind(account, JSON.stringify(ids));

export const tagPageStatement = (
  db: D1Database,
  account: string,
  after: string | null,
  limit: number,
) =>
  db
    .prepare(
      `SELECT id, name, name_key AS nameKey ${tagSource}
       ${after === null ? "" : "AND name_key > ?3"}
       ORDER BY name_key LIMIT ?2`,
    )
    .bind(...(after === null ? [account, limit] : [account, limit, after]));

type ContentReplicaKind = "task" | "file";

export const itemVersionStatement = (
  db: D1Database,
  kind: ContentReplicaKind,
  account: string,
) =>
  db
    .prepare(`SELECT version FROM ${kind}_changes WHERE account_id = ?`)
    .bind(account);

export const incrementItemVersion = (
  db: D1Database,
  kind: ContentReplicaKind,
  condition: string,
) =>
  db.prepare(
    `INSERT INTO ${kind}_changes (account_id, version)
       SELECT ?1, 1 WHERE ${condition}
       ON CONFLICT (account_id) DO UPDATE SET version = version + 1`,
  );

const recordTagChange = (db: D1Database, account: string) => [
  // changes() reflects the preceding write. The task counter advances exactly
  // when the tag changed, so it also gates the file counter in the same batch.
  incrementItemVersion(db, "task", "changes() = 1").bind(account),
  incrementItemVersion(db, "file", "changes() = 1").bind(account),
];

export const listTags = async (
  db: D1Database,
  account: string,
  query: string,
  limit: number,
  offset: number,
) => {
  const { results } = await db
    .prepare(
      `${tagProjection} AND instr(name_key, ?2) > 0 ORDER BY name_key LIMIT ?3 OFFSET ?4`,
    )
    .bind(account, tagNameKey(query), limit, offset)
    .all<Tag>();
  return results;
};

export const tagsAreAvailable = (idsParameter: string) => `NOT EXISTS (
  SELECT 1 FROM json_each(${idsParameter}) AS requested
  WHERE NOT EXISTS (SELECT 1 FROM tags WHERE account_id = ?1 AND id = requested.value)
)`;
// Subsequent statements can write only if this batch claimed the item's revision.
export const claimed = `EXISTS (
  SELECT 1 FROM items WHERE account_id = ?1 AND id = ?2 AND revision = ?3
)`;
export const insertTags = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
  tagIds: string,
) =>
  db
    .prepare(
      `INSERT INTO item_tags (account_id, item_id, tag_id)
      SELECT ?1, ?2, value FROM json_each(?4) WHERE ${claimed}`,
    )
    .bind(account, id, revision, tagIds);

export const deleteTags = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
) =>
  db
    .prepare(
      `DELETE FROM item_tags WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
    )
    .bind(account, id, revision);

export const createTag = async (
  db: D1Database,
  account: string,
  input: string,
) => {
  const name = normalizeTagName(input);
  if (!Schema.is(TagName)(name)) return null;
  const nameKey = tagNameKey(name);
  const [inserted, , , result] = await db.batch<
    Tag & TagReceipt & { version: number; filesVersion: number }
  >([
    db
      .prepare(
        `INSERT INTO tags (account_id, id, name, name_key) VALUES (?, ?, ?, ?)
         ON CONFLICT (account_id, name_key) DO NOTHING`,
      )
      .bind(account, crypto.randomUUID(), name, nameKey),
    ...recordTagChange(db, account),
    db
      .prepare(
        `SELECT id, name, ${tagItemVersion("tags.id")},
          coalesce((SELECT version FROM file_changes WHERE account_id = ?1), 0) AS filesVersion,
          coalesce((SELECT version FROM task_changes WHERE account_id = ?1), 0) AS version
         FROM tags WHERE account_id = ?1 AND name_key = ?2`,
      )
      .bind(account, nameKey),
  ]);
  const { version, itemVersion, filesVersion, ...tag } = result!.results[0]!;
  return {
    tag,
    changed: inserted!.meta.changes > 0,
    version,
    itemVersion,
    filesVersion,
  };
};

export const renameTag = async (
  db: D1Database,
  account: string,
  id: string,
  input: string,
) => {
  const name = normalizeTagName(input);
  if (!Schema.is(TagName)(name)) return "invalid";
  const [updated, , , existing] = await db.batch<Tag & TagReceipt>([
    db
      .prepare(
        `UPDATE tags SET name = ?3, name_key = ?4
         WHERE account_id = ?1 AND id = ?2
           AND NOT EXISTS (
             SELECT 1 FROM tags WHERE account_id = ?1 AND name_key = ?4 AND id <> ?2
           )
         RETURNING id, name`,
      )
      .bind(account, id, name, tagNameKey(name)),
    ...recordTagChange(db, account),
    db
      .prepare(
        `SELECT id, name, ${tagItemVersion("tags.id")} ${tagSource} AND id = ?2`,
      )
      .bind(account, id),
  ]);
  const current = existing!.results[0];
  if (!current) return null;
  if (!updated!.results.length) return "conflict";
  const { itemVersion, ...tag } = current;
  return { tag, itemVersion };
};

export const removeTag = async (
  db: D1Database,
  account: string,
  id: string,
) => {
  const [removed, , , receipt] = await db.batch<TagReceipt>([
    db
      .prepare("DELETE FROM tags WHERE account_id = ? AND id = ? RETURNING id")
      .bind(account, id),
    ...recordTagChange(db, account),
    db.prepare(`SELECT ${tagItemVersion("?2")}`).bind(account, id),
  ]);
  return removed!.results.length ? receipt!.results[0] : undefined;
};
