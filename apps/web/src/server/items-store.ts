import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import type { ContentScope } from "./content-scope.ts";
import {
  itemCatalog,
  type ItemKind,
  itemKinds,
  itemTagLimit,
  normalizeTagName,
  tagNameKey,
  TagName,
  type Tag,
} from "../items-contract.ts";
import { readableItemKinds } from "../item-sync-contract.ts";
import {
  accountSoup,
  initialSoup,
  soupWriteScope,
  type SoupScope,
  type SoupTables,
} from "./soup-scope.ts";
import {
  activeWorkspaceActor,
  workspaceContentAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

// Scope items i to the reader's account before applying this predicate.
// Mail requires mailbox grants, and deleted task views can still be undone.
const kindList = (kinds: readonly ItemKind[]) =>
  kinds.map((kind) => `'${kind}'`).join(", ");
const visibleKinds = kindList(itemKinds);
const taggableKinds = kindList(
  itemKinds.filter((kind) => itemCatalog[kind].taggable),
);
export const ownedLink = `EXISTS (
  SELECT 1 FROM links l WHERE l.id = i.id AND l.owner_id = i.account_id
)`;
export const accountItemWorkspace =
  "(SELECT workspace_id FROM account_initial_workspaces WHERE account_id = i.account_id)";
export const privateContactWorkspace = (workspace: string) => `EXISTS (
  SELECT 1 FROM private_contact_workspaces WHERE workspace_id = ${workspace}
)`;
const contactVisible = (workspace: string) => `(i.kind <> 'contact' OR EXISTS (
  SELECT 1 FROM workspace_contact_sources s WHERE s.workspace_id = ${workspace}
    AND s.id = i.id AND s.revision = i.revision AND s.title = i.title
))`;
const accountItemKinds = (workspace: string) =>
  `(i.kind IN (${visibleKinds}) AND (i.kind <> 'link' OR ${ownedLink})
  AND ${contactVisible(workspace)})`;
export const visibleItem = (workspace = accountItemWorkspace) =>
  `(${accountItemKinds(workspace)} AND (i.kind <> 'view' OR EXISTS (
  SELECT 1 FROM saved_views v WHERE v.account_id = i.account_id AND v.item_id = i.id
    AND v.deleted_receipt IS NULL
)))`;
const workspaceViews = `(
  SELECT workspace_id, item_id, definition FROM workspace_saved_views
  UNION ALL
  SELECT w.workspace_id, v.item_id, v.definition FROM account_initial_workspaces w
  JOIN saved_views v ON v.account_id = w.account_id WHERE v.deleted_receipt IS NULL
)`;
const workspaceItemKinds = `(i.kind IN (${visibleKinds})
  AND ${contactVisible("i.workspace_id")}
  AND (i.kind <> 'link' OR EXISTS (
    SELECT 1 FROM workspace_links l WHERE l.workspace_id = i.workspace_id AND l.id = i.id
  )))`;
export const workspaceVisibleItem = `(${workspaceItemKinds}
  AND (i.kind <> 'view' OR EXISTS (
    SELECT 1 FROM ${workspaceViews} v
    WHERE v.workspace_id = i.workspace_id AND v.item_id = i.id
  )))`;

export const readableKindsSql = (format?: string | null) =>
  kindList(readableItemKinds(format));

// The type in a saved search is decoded along with the enclosing view.
export const readableViewDefinition = (
  column: string,
  format: string | null | undefined,
  initial: string,
  readableWorkspaces?: string,
) => {
  const definition = `(CASE WHEN json_valid(${column}) THEN ${column} END)`;
  const types = readableItemKinds(format)
    .map((kind) => `'${itemCatalog[kind].search}'`)
    .join(", ");
  const reference = (workspace: string, id: string) => `NOT EXISTS (
    SELECT 1 FROM main.workspace_items ref
    WHERE ref.workspace_id = ${workspace} AND ref.id = ${id}
      AND ref.kind NOT IN (${readableKindsSql(format)})
  ) AND NOT EXISTS (
    SELECT 1 FROM main.workspace_item_changes ref
    WHERE ref.workspace_id = ${workspace} AND ref.id = ${id}
      AND ref.resource = 'kind' AND (
        ref.second_id NOT IN (${readableKindsSql(format)})
        OR (ref.second_id = 'contact' AND NOT ${privateContactWorkspace(workspace)})
      )
  )`;
  const scoped = `CASE WHEN json_extract(${definition}, '$.source') = 'search'
    THEN json_extract(${definition}, '$.query.workspaceRelated.workspaceId') END`;
  const readableScope = readableWorkspaces
    ? `${scoped} IN (${readableWorkspaces})`
    : `${scoped} = ${initial}`;
  return `coalesce(((json_extract(${definition}, '$.source') <> 'search'
    OR (json_extract(${definition}, '$.query.type') IN ('all', 'mail', ${types})
      AND NOT EXISTS (
        SELECT 1 FROM json_each(${definition}, '$.query.types') selected
        WHERE selected.value NOT IN ('mail', ${types})
      )))
    AND ${reference(
      initial,
      `coalesce(
      json_extract(${definition}, '$.query.relatedTo'),
      CASE WHEN json_extract(${definition}, '$.query.filters.relatedWorkspaceId') IS NULL
        THEN json_extract(${definition}, '$.query.filters.relatedTo') END
    )`,
    )}
    AND (${scoped} IS NULL OR (
      ${readableScope}
      AND ${reference(scoped, `json_extract(${definition}, '$.query.workspaceRelated.id')`)}
    ))), 0)`;
};

export const readableItem = (
  format?: string | null,
  workspace = false,
  viewWorkspace?: string,
) => {
  const views = workspace
    ? `${workspaceViews} v WHERE v.workspace_id = i.workspace_id`
    : "saved_views v WHERE v.account_id = i.account_id AND v.deleted_receipt IS NULL";
  const initial =
    viewWorkspace ?? (workspace ? "i.workspace_id" : accountItemWorkspace);
  return `(${workspace ? workspaceItemKinds : accountItemKinds(initial)}
    AND i.kind IN (${readableKindsSql(format)})
    AND (i.kind <> 'view' OR EXISTS (
      SELECT 1 FROM ${views} AND v.item_id = i.id
        AND ${readableViewDefinition("v.definition", format, initial)}
    )))`;
};

// Legacy IDs remain in their source tables. Mirror the ItemId UUID v4
// constraint when reading older rows and their membership references.
export const validItemId = (column: string) => `(
  length(CAST(${column} AS BLOB)) = 36
  AND ${column} GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(${column}, '-', '')) = 32
  AND replace(${column}, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
)`;

// Related, dependency and picker readers use this before projecting endpoints.
export const readableItemReference = (
  format?: string | null,
  workspace = false,
) => `(${validItemId("i.id")} AND ${readableItem(format, workspace)})`;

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
const tagItemVersion = ({ prefix, column }: SoupTables, id: string) => `(
  SELECT version FROM ${prefix}item_changes
  WHERE ${column} = ?1 AND resource = 'item' AND id = ${id} AND second_id = ''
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
  collection: SoupScope,
  query: string,
  limit: number,
  offset: number,
) => {
  const { prefix, column, id } = await soupWriteScope(db, collection);
  const withSoup = column === "account_id" ? `WITH ${initialSoup("tags")}` : "";
  const { results } = await db
    .prepare(
      `${withSoup} SELECT id, name FROM ${prefix}tags
       WHERE ${column} = ?1 AND instr(name_key, ?2) > 0 ORDER BY name_key LIMIT ?3 OFFSET ?4`,
    )
    .bind(id, tagNameKey(query), limit, offset)
    .all<Tag>();
  return results;
};

export const tagsAreAvailable = (
  idsParameter: string,
  { prefix, column }: SoupTables = accountSoup,
) => `NOT EXISTS (
  SELECT 1 FROM json_each(${idsParameter}) AS requested
  WHERE NOT EXISTS (SELECT 1 FROM ${prefix}tags WHERE ${column} = ?1 AND id = requested.value)
)`;
// Subsequent statements can write only if this batch claimed the item's revision.
export const claimedIn = ({ prefix, column }: SoupTables) => `EXISTS (
  SELECT 1 FROM ${prefix}items WHERE ${column} = ?1 AND id = ?2 AND revision = ?3
)`;
export const claimed = claimedIn(accountSoup);
export const insertTags = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
  tagIds: string,
  tables: SoupTables = accountSoup,
) =>
  db
    .prepare(
      `INSERT INTO ${tables.prefix}item_tags (${tables.column}, item_id, tag_id)
      SELECT ?1, ?2, value FROM json_each(?4) WHERE ${claimedIn(tables)}`,
    )
    .bind(account, id, revision, tagIds);

export const deleteTags = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
  tables: SoupTables = accountSoup,
) =>
  db
    .prepare(
      `DELETE FROM ${tables.prefix}item_tags
       WHERE ${tables.column} = ?1 AND item_id = ?2 AND ${claimedIn(tables)}`,
    )
    .bind(account, id, revision);

// Replace memberships as a set. Validate every target in the same batch as
// the writes and keep the cursor steady when an identical request is retried.
export const setWorkspaceItemTags = async (
  db: D1Database,
  workspaceId: string,
  id: string,
  revision: string,
  tagIds: readonly string[],
) => {
  const scope = await soupWriteScope(db, { workspaceId });
  const { prefix, column } = scope;
  const guard = `${claimedIn(scope)} AND ${tagsAreAvailable("?4", scope)}`;
  const tagsJson = JSON.stringify(tagIds);
  const bind = (sql: string) =>
    db.prepare(sql).bind(scope.id, id, revision, tagsJson);
  const [valid] = await db.batch([
    bind(`SELECT 1 WHERE ${guard}`),
    ...(column === "account_id"
      ? [
          incrementItemVersion(
            db,
            "task",
            `${guard} AND (
        EXISTS (SELECT tag_id FROM item_tags WHERE account_id = ?1 AND item_id = ?2
          EXCEPT SELECT value FROM json_each(?4))
        OR EXISTS (SELECT value FROM json_each(?4)
          EXCEPT SELECT tag_id FROM item_tags WHERE account_id = ?1 AND item_id = ?2)
      )`,
          ).bind(scope.id, id, revision, tagsJson),
          incrementItemVersion(db, "file", "changes() = 1").bind(scope.id),
        ]
      : []),
    bind(`DELETE FROM ${prefix}item_tags WHERE ${column} = ?1 AND item_id = ?2
      AND tag_id NOT IN (SELECT value FROM json_each(?4)) AND ${guard}`),
    bind(`INSERT INTO ${prefix}item_tags (${column}, item_id, tag_id)
      SELECT ?1, ?2, value FROM json_each(?4) WHERE ${guard}
      ON CONFLICT DO NOTHING`),
  ]);
  return Boolean(valid!.results.length);
};

// Change one membership at a time so independent edits cannot overwrite
// each other. Recheck the exact source grant inside the write transaction.
export const changeWorkspaceItemTag = async (
  db: D1Database,
  actor: WorkspaceActor,
  workspaceId: string,
  id: string,
  tagId: string,
  accessRevision: string,
  add: boolean,
) => {
  const active = activeWorkspaceActor(actor);
  let parameter = 3;
  const activeSql = active.sql.replace(/\?/gu, () => `?${++parameter}`);
  const accessParameter = `?${++parameter}`;
  const guard = `EXISTS (
    SELECT 1 FROM (${activeSql}) a
      JOIN teams w ON w.id = ?1 AND ${workspaceContentAccess("w.id", "a.id")}
      JOIN workspace_item_readers r ON r.workspace_id = w.id AND r.account_id = a.id
      JOIN workspace_items i ON i.workspace_id = w.id AND i.id = ?2
      JOIN workspace_tags t ON t.workspace_id = w.id AND t.id = ?3
    WHERE r.revision = ${accessParameter} AND i.kind IN (${taggableKinds})
      AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = w.id)
  )`;
  const parameters = [
    workspaceId,
    id,
    tagId,
    ...active.bindings,
    accessRevision,
  ];
  const member = "workspace_id = ?1 AND item_id = ?2 AND tag_id = ?3";
  const available = add
    ? `AND ((SELECT count(*) FROM workspace_item_tags WHERE workspace_id = ?1 AND item_id = ?2) < ${itemTagLimit}
      OR EXISTS (SELECT 1 FROM workspace_item_tags WHERE ${member}))`
    : "";
  const write = add
    ? `INSERT INTO workspace_item_tags (workspace_id, item_id, tag_id)
       SELECT ?1, ?2, ?3 WHERE ${guard} ${available} ON CONFLICT DO NOTHING`
    : `DELETE FROM workspace_item_tags WHERE ${member} AND ${guard}`;
  const [valid, changed] = await db.batch([
    db.prepare(`SELECT 1 WHERE ${guard} ${available}`).bind(...parameters),
    db.prepare(write).bind(...parameters),
  ]);
  return valid!.results.length ? changed!.meta.changes > 0 : null;
};

export const createTag = async (
  db: D1Database,
  collection: SoupScope | ContentScope,
  input: string,
) => {
  const name = normalizeTagName(input);
  if (!Schema.is(TagName)(name)) return null;
  const scope = await soupWriteScope(db, collection);
  const { id, prefix, column } = scope;
  const guard =
    typeof collection !== "string" && "guard" in collection
      ? collection.guard?.()
      : undefined;
  const nameKey = tagNameKey(name);
  const accountCounters = column === "account_id";
  const insert = db
    .prepare(
      `INSERT INTO ${prefix}tags (${column}, id, name, name_key) SELECT ?, ?, ?, ? WHERE ${guard?.sql ?? "1"}
     ON CONFLICT (${column}, name_key) DO NOTHING`,
    )
    .bind(id, crypto.randomUUID(), name, nameKey, ...(guard?.bindings ?? []));
  const read = db
    .prepare(
      `SELECT id, name, ${tagItemVersion(scope, `${prefix}tags.id`)},
      ${accountCounters ? `coalesce((SELECT version FROM file_changes WHERE account_id = ?1), 0)` : "0"} AS filesVersion,
      ${accountCounters ? `coalesce((SELECT version FROM task_changes WHERE account_id = ?1), 0)` : "0"} AS version
     FROM ${prefix}tags WHERE ${column} = ?1 AND name_key = ?2 AND ${guard?.sql ?? "1"}`,
    )
    .bind(id, nameKey, ...(guard?.bindings ?? []));
  const results = await db.batch<
    Tag & TagReceipt & { version: number; filesVersion: number }
  >([insert, ...(accountCounters ? recordTagChange(db, id) : []), read]);
  const row = results.at(-1)!.results[0];
  if (!row) return null;
  const { version, itemVersion, filesVersion, ...tag } = row;
  return {
    tag,
    changed: results[0]!.meta.changes > 0,
    version: accountCounters ? version : (itemVersion ?? 0),
    itemVersion,
    filesVersion: accountCounters ? filesVersion : (itemVersion ?? 0),
  };
};

export const renameTag = async (
  db: D1Database,
  collection: SoupScope,
  id: string,
  input: string,
) => {
  const name = normalizeTagName(input);
  if (!Schema.is(TagName)(name)) return "invalid";
  const scope = await soupWriteScope(db, collection);
  const { prefix, column } = scope;
  const results = await db.batch<Tag & TagReceipt>([
    db
      .prepare(
        `UPDATE ${prefix}tags SET name = ?3, name_key = ?4
         WHERE ${column} = ?1 AND id = ?2
           AND NOT EXISTS (
             SELECT 1 FROM ${prefix}tags WHERE ${column} = ?1 AND name_key = ?4 AND id <> ?2
           )
         RETURNING id, name`,
      )
      .bind(scope.id, id, name, tagNameKey(name)),
    ...(column === "account_id" ? recordTagChange(db, scope.id) : []),
    db
      .prepare(
        `SELECT id, name, ${tagItemVersion(scope, "?2")}
         FROM ${prefix}tags WHERE ${column} = ?1 AND id = ?2`,
      )
      .bind(scope.id, id),
  ]);
  const current = results.at(-1)!.results[0];
  if (!current) return null;
  if (!results[0]!.results.length) return "conflict";
  const { itemVersion, ...tag } = current;
  return { tag, itemVersion };
};

export const removeTag = async (
  db: D1Database,
  collection: SoupScope,
  id: string,
) => {
  const scope = await soupWriteScope(db, collection);
  const { prefix, column } = scope;
  const results = await db.batch<TagReceipt>([
    db
      .prepare(
        `DELETE FROM ${prefix}tags WHERE ${column} = ? AND id = ? RETURNING id`,
      )
      .bind(scope.id, id),
    ...(column === "account_id" ? recordTagChange(db, scope.id) : []),
    db.prepare(`SELECT ${tagItemVersion(scope, "?2")}`).bind(scope.id, id),
  ]);
  return results[0]!.results.length ? results.at(-1)!.results[0] : undefined;
};
