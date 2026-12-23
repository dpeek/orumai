import type { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  isPersonalView,
  SavedViewDefinition,
  ViewName,
  workspaceViewReferences,
} from "../apps/web/src/saved-views-contract.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import { countAudit } from "./audit-counts.ts";
import {
  mirrorSchemaGaps,
  mirrorTableExists,
} from "./task-view-mirror-schema.ts";

const validVersion = (alias: string) =>
  `typeof(${alias}.version) = 'integer' AND ${alias}.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}`;
const validItemMetadata = `typeof(i.title) = 'text' AND length(trim(i.title)) > 0
  AND ${validItemId("i.revision")}
  AND typeof(i.created_at) = 'integer' AND typeof(i.updated_at) = 'integer'
  AND i.created_at BETWEEN -${Number.MAX_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER}
  AND i.updated_at BETWEEN i.created_at AND ${Number.MAX_SAFE_INTEGER}`;

const mirrorCounts = `
    (SELECT count(*) FROM task_views) AS mirrors,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NULL) AS missingMirrors,
    (SELECT count(*) FROM task_views m WHERE NOT EXISTS (
      SELECT 1 FROM views s WHERE s.account_id = m.account_id AND s.item_id = m.id AND s.source = 'tasks'
    )) AS orphanMirrors,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NOT NULL
      AND (t.deleted_receipt IS NULL) <> (v.deleted_receipt IS NULL)) AS mismatchedVisibility,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NOT NULL AND (
      t.name IS NOT i.title OR t.created_at IS NOT i.created_at
      OR t.deleted_receipt IS NOT v.deleted_receipt
      OR t.sort IS NOT json_extract(v.doc, '$.sort')
      OR json_type(v.doc, '$.query.filters') IS NOT 'object'
      OR CASE WHEN json_valid(t.filters) THEN json(t.filters) IS NOT json_extract(v.doc,'$.query.filters') ELSE 1 END
    )) AS mismatchedMirrors`;
const retiredCounts = `0 AS mirrors, 0 AS missingMirrors, 0 AS orphanMirrors,
    0 AS mismatchedVisibility, 0 AS mismatchedMirrors`;

// A migrated hidden view can retain its item and Related rows without an
// item publication. Only pairs with currently visible endpoints require a key.
const relatedViews = `related AS (
    SELECT r.*, a.id AS first_item, b.id AS second_item, a.kind AS first_kind, b.kind AS second_kind,
      va.deleted_receipt AS first_receipt, vb.deleted_receipt AS second_receipt
    FROM item_relations r
    LEFT JOIN items a ON a.account_id = r.account_id AND a.id = r.first_id
    LEFT JOIN items b ON b.account_id = r.account_id AND b.id = r.second_id
    LEFT JOIN saved_views va ON va.account_id = r.account_id AND va.item_id = r.first_id
    LEFT JOIN saved_views vb ON vb.account_id = r.account_id AND vb.item_id = r.second_id
    WHERE va.item_id IS NOT NULL OR vb.item_id IS NOT NULL
  )`;

const sql = (mirrored: boolean) => `WITH definitions AS (
    SELECT account_id, item_id, deleted_receipt,
      CASE WHEN json_valid(definition) THEN definition END AS doc
    FROM saved_views
  ), views AS (
    SELECT *, json_extract(doc, '$.source') AS source FROM definitions
  ), ${relatedViews}
  SELECT count(*) AS views,
    (SELECT count(*) FROM items WHERE kind = 'view') AS items,
    count(*) FILTER (WHERE v.source = 'tasks') AS taskViews,
    count(*) FILTER (WHERE v.deleted_receipt IS NOT NULL) AS hiddenViews,
    count(*) FILTER (WHERE v.source = 'tasks' AND v.deleted_receipt IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM item_changes k WHERE k.account_id = v.account_id AND k.id = v.item_id
          AND k.resource = 'item' AND k.second_id = ''
      )) AS hiddenTaskViewsWithoutItemKey,
    count(*) FILTER (WHERE i.id IS NULL) AS missingItems,
    (SELECT count(*) FROM items x WHERE x.kind = 'view' AND NOT EXISTS (
      SELECT 1 FROM views s WHERE s.account_id = x.account_id AND s.item_id = x.id
    )) AS orphanItems,
    count(*) FILTER (WHERE v.deleted_receipt IS NULL AND c.id IS NULL) AS missingItemKeys,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM item_changes k WHERE k.account_id = v.account_id AND k.id = v.item_id
        AND k.resource = 'item' AND (k.second_id <> '' OR NOT (${validVersion("k")}))
    )) AS invalidItemKeys,
    (SELECT count(*) FROM related r WHERE r.first_item IS NULL OR r.second_item IS NULL
      OR r.first_id >= r.second_id) AS invalidRelations,
    (SELECT count(*) FROM related r WHERE r.first_kind <> 'mail-conversation' AND r.second_kind <> 'mail-conversation'
      AND r.first_receipt IS NULL AND r.second_receipt IS NULL AND NOT EXISTS (
        SELECT 1 FROM item_changes k WHERE k.account_id = r.account_id AND k.resource = 'related'
          AND k.id = r.first_id AND k.second_id = r.second_id AND ${validVersion("k")}
      )) AS missingRelatedKeys,
    0 AS workspaceKeyGaps,
    count(*) FILTER (WHERE NOT ${validItemId("v.item_id")}) AS legacyIds,
    count(*) FILTER (WHERE v.source IS NULL OR v.source NOT IN ('tasks','files','search')
      OR (v.deleted_receipt IS NOT NULL AND (v.source <> 'tasks' OR NOT ${validItemId("v.deleted_receipt")}))
      OR (i.id IS NOT NULL AND NOT (${validItemMetadata}))) AS invalidMetadata,
    ${mirrorTableExists} AS mirrorPresent,
    ${mirrorSchemaGaps} AS mirrorSchemaGaps,
    0 AS invalidDefinitions,
    0 AS invalidWorkspaceViews,
    ${mirrored ? mirrorCounts : retiredCounts}
  FROM views v
  LEFT JOIN items i ON i.account_id = v.account_id AND i.id = v.item_id AND i.kind = 'view'
  LEFT JOIN item_changes c ON c.account_id = v.account_id AND c.id = v.item_id
    AND c.resource = 'item' AND c.second_id = '' AND ${validVersion("c")}
  ${mirrored ? "LEFT JOIN task_views t ON t.account_id = v.account_id AND t.id = v.item_id" : ""};`;

export const viewsAudit = countAudit(
  sql(true),
  [
    "views",
    "items",
    "taskViews",
    "mirrors",
    "mirrorPresent",
    "hiddenViews",
    "hiddenTaskViewsWithoutItemKey",
  ],
  [
    "missingItems",
    "orphanItems",
    "missingItemKeys",
    "invalidItemKeys",
    "invalidRelations",
    "missingRelatedKeys",
    "workspaceKeyGaps",
    "legacyIds",
    "invalidMetadata",
    "invalidDefinitions",
    "invalidWorkspaceViews",
    "mirrorSchemaGaps",
    "missingMirrors",
    "orphanMirrors",
    "mismatchedVisibility",
    "mismatchedMirrors",
  ],
);
export const retiredViewsSql = sql(false);

// Local snapshots can use the same definition contract as the Worker. The
// exported D1 query remains a single aggregate and transfers no definition data.
const parseDefinition = Schema.decodeUnknownOption(
  Schema.fromJsonString(SavedViewDefinition),
);
const validName = Schema.is(ViewName);
const hasTable = (db: Database, name: string) =>
  db
    .query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name);

export function checkLocalSavedViews(
  db: Database,
  report: ReturnType<typeof viewsAudit.read>,
) {
  for (const row of db
    .query<
      {
        definition: string;
        title: string | null;
        valid_metadata: number | null;
      },
      []
    >(
      `
    SELECT v.definition, i.title, (${validItemMetadata}) AS valid_metadata FROM saved_views v
    LEFT JOIN items i ON i.account_id = v.account_id AND i.id = v.item_id AND i.kind = 'view'
  `,
    )
    .iterate()) {
    const decoded = parseDefinition(row.definition);
    if (decoded._tag === "None" || isPersonalView(decoded.value))
      report.invalidDefinitions++;
    if (row.valid_metadata && !validName(row.title)) report.invalidMetadata++;
  }

  if (hasTable(db, "workspace_item_changes")) {
    report.workspaceKeyGaps = db
      .query<{ count: number }, []>(
        `
      WITH scopedKeys AS (
        SELECT m.workspace_id, k.resource, k.id, k.second_id, k.version
        FROM item_changes k JOIN account_initial_workspaces m USING (account_id)
        WHERE (k.resource = 'item' OR k.resource = 'related') AND EXISTS (
          SELECT 1 FROM saved_views v WHERE v.account_id = k.account_id
            AND (v.item_id = k.id OR (k.resource = 'related' AND v.item_id = k.second_id))
        )
      ), workspaceKeys AS (
        SELECT k.workspace_id, k.resource, k.id, k.second_id, k.version
        FROM workspace_item_changes k JOIN account_initial_workspaces m USING (workspace_id)
        WHERE (k.resource = 'item' OR k.resource = 'related') AND EXISTS (
          SELECT 1 FROM saved_views v WHERE v.account_id = m.account_id
            AND (v.item_id = k.id OR (k.resource = 'related' AND v.item_id = k.second_id))
        )
      )
      SELECT (SELECT count(*) FROM (SELECT * FROM scopedKeys EXCEPT SELECT * FROM workspaceKeys))
        + (SELECT count(*) FROM (SELECT * FROM workspaceKeys EXCEPT SELECT * FROM scopedKeys)) AS count
    `,
      )
      .get()!.count;
  }

  if (!hasTable(db, "workspace_saved_views")) return;

  report.missingRelatedKeys += db
    .query<{ count: number }, []>(
      `
    SELECT count(*) AS count FROM workspace_item_relations r
    WHERE EXISTS (
      SELECT 1 FROM workspace_saved_views v WHERE v.workspace_id = r.workspace_id
        AND v.item_id IN (r.first_id, r.second_id)
    ) AND NOT EXISTS (
      SELECT 1 FROM workspace_item_changes k WHERE k.workspace_id = r.workspace_id
        AND k.resource = 'related' AND k.id = r.first_id AND k.second_id = r.second_id
        AND ${validVersion("k")}
    )
  `,
    )
    .get()!.count;

  for (const row of db
    .query<
      {
        workspace_id: string;
        definition: string;
        title: string;
        valid_metadata: number;
        published: number;
      },
      []
    >(
      `
    SELECT v.workspace_id, v.definition, i.title, (${validItemMetadata} AND ${validItemId("i.id")}) AS valid_metadata,
      EXISTS (SELECT 1 FROM workspace_item_changes k WHERE k.workspace_id = v.workspace_id
        AND k.resource = 'item' AND k.id = v.item_id AND k.second_id = '' AND ${validVersion("k")}) AS published
    FROM workspace_saved_views v
    LEFT JOIN workspace_items i ON i.workspace_id = v.workspace_id AND i.id = v.item_id AND i.kind = 'view'
  `,
    )
    .iterate()) {
    const decoded = parseDefinition(row.definition);
    if (
      !row.valid_metadata ||
      !row.published ||
      !validName(row.title) ||
      decoded._tag === "None" ||
      !workspaceViewReferences(decoded.value, row.workspace_id)
    )
      report.invalidWorkspaceViews++;
  }
}
