import type { D1Database } from "@cloudflare/workers-types";
import type {
  WorkspaceItemSearchResult,
  WorkspaceItemDetail,
  WorkspaceItemRef,
} from "../search-contract.ts";
import type { Tag } from "../items-contract.ts";
import { validItemId, workspaceVisibleItem } from "./items-store.ts";
import {
  readableWorkspaceIndexes,
  type WorkspaceActor,
} from "./workspace-access.ts";

export const readWorkspaceItem = async (
  db: D1Database,
  actor: WorkspaceActor,
  { workspaceId, id }: WorkspaceItemRef,
  accessRevision?: string,
): Promise<WorkspaceItemDetail | null> => {
  const scope = readableWorkspaceIndexes(actor, accessRevision);
  const withScope = `WITH readable AS (${scope.sql}),
    selected AS (SELECT * FROM readable WHERE id = ?),
    source AS (
      SELECT i.id FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
      WHERE i.id = ? AND ${workspaceVisibleItem}
    )`;
  const fields =
    "i.id, i.kind, i.title, i.updated_at AS timestamp, w.id AS workspaceId, w.name AS workspaceName";
  const bindings = [...scope.bindings, workspaceId, id];
  const candidate = (members: string) =>
    db
      .prepare(
        `${withScope} SELECT ${fields}
     FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
     WHERE ${workspaceVisibleItem} AND ${validItemId("i.id")} AND i.id IN (${members})
     ORDER BY i.title COLLATE NOCASE, i.id`,
      )
      .bind(...bindings);
  const edges = (
    endpoint: "source_id" | "target_id",
    other: "source_id" | "target_id",
  ) =>
    candidate(`SELECT e.${other} FROM workspace_item_edges e JOIN source s ON e.${endpoint} = s.id
      WHERE e.workspace_id = w.id AND e.kind = 'dependency'`);
  type DetailRow = WorkspaceItemSearchResult & {
    initial: number;
    canEdit: number;
    downloadable: number;
    description: string | null;
    url: string | null;
  };
  const [detail, related, dependsOn, blocks, tags] = await db.batch([
    db
      .prepare(
        `${withScope} SELECT ${fields}, w.initial,
        EXISTS (SELECT 1 FROM teams WHERE id = w.id AND owner_id = ?) AS canEdit,
        (f.document_key IS NOT NULL OR f.upload_key IS NOT NULL) AS downloadable,
        coalesce(t.description, p.description) AS description, l.url
       FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
       JOIN source s ON s.id = i.id
       LEFT JOIN workspace_tasks t ON t.workspace_id = w.id AND t.item_id = i.id
       LEFT JOIN workspace_task_projects p ON p.workspace_id = w.id AND p.id = i.id
       LEFT JOIN workspace_files f ON f.workspace_id = w.id AND f.item_id = i.id
       LEFT JOIN workspace_links l ON l.workspace_id = w.id AND l.id = i.id`,
      )
      .bind(...bindings, actor.accountId),
    candidate(`SELECT r.second_id FROM workspace_item_relations r JOIN source s ON r.first_id = s.id
      WHERE r.workspace_id = w.id
      UNION ALL SELECT r.first_id FROM workspace_item_relations r JOIN source s ON r.second_id = s.id
      WHERE r.workspace_id = w.id`),
    edges("source_id", "target_id"),
    edges("target_id", "source_id"),
    db
      .prepare(
        `${withScope}
      SELECT t.id, t.name FROM workspace_tags t
      JOIN selected w ON w.id = t.workspace_id
      JOIN workspace_item_tags it ON it.workspace_id = t.workspace_id AND it.tag_id = t.id
      JOIN source s ON s.id = it.item_id
      WHERE ${validItemId("t.id")} ORDER BY t.name_key, t.id`,
      )
      .bind(...bindings),
  ]);
  const row = detail!.results[0] as DetailRow | undefined;
  if (!row) return null;
  const { initial, canEdit, downloadable, description, url, ...item } = row;
  return {
    item,
    initial: Boolean(initial),
    canEdit: Boolean(canEdit),
    downloadable: Boolean(canEdit && downloadable),
    tags: tags!.results as Tag[],
    description,
    url,
    related: related!.results as WorkspaceItemSearchResult[],
    dependsOn: dependsOn!.results as WorkspaceItemSearchResult[],
    blocks: blocks!.results as WorkspaceItemSearchResult[],
  };
};
