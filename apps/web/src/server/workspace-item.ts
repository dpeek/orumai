import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { WorkspaceItemReference } from "../item-reference-contract.ts";
import {
  workspaceItemPath,
  type WorkspaceItemSearchResult,
  type WorkspaceItemDetail,
} from "../search-contract.ts";
import type { Tag } from "../items-contract.ts";
import { readableItemReference, validItemId } from "./items-store.ts";
import { scopedContactFrom, scopedContactStatement } from "./people-store.ts";
import {
  workspaceItemSourceAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

export const resolveItemReference = async (
  db: D1Database,
  actor: WorkspaceActor,
  reference: unknown,
  accessRevision?: string,
  format?: string | null,
) => {
  if (!Schema.is(WorkspaceItemReference)(reference)) return null;
  const { workspaceId, id } = reference;
  const scope = workspaceItemSourceAccess(
    actor,
    workspaceId,
    "read",
    accessRevision,
  );
  const visible = readableItemReference(format, true);
  const withScope = `WITH selected AS (${scope.sql}),
    source AS (
      SELECT i.id, i.kind FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
      WHERE i.id = ? AND ${visible}
    )`;
  const fields =
    "i.id, i.kind, i.title, i.updated_at AS timestamp, w.id AS workspaceId, w.name AS workspaceName";
  const bindings = [...scope.bindings, id];
  const candidate = (members: string) =>
    db
      .prepare(
        `${withScope} SELECT ${fields}
     FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
     WHERE ${visible} AND i.id IN (${members})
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
  const [detail, related, dependsOn, blocks, tags, contactRow] = await db.batch(
    [
      db
        .prepare(
          `${withScope} SELECT ${fields}, w.initial,
        w.writable AS canEdit,
        (f.document_key IS NOT NULL OR f.upload_key IS NOT NULL) AS downloadable,
        coalesce(t.description, p.description) AS description, l.url
       FROM workspace_items i JOIN selected w ON w.id = i.workspace_id
       JOIN source s ON s.id = i.id
       LEFT JOIN workspace_tasks t ON t.workspace_id = w.id AND t.item_id = i.id
       LEFT JOIN workspace_task_projects p ON p.workspace_id = w.id AND p.id = i.id
       LEFT JOIN workspace_files f ON f.workspace_id = w.id AND f.item_id = i.id
       LEFT JOIN workspace_links l ON l.workspace_id = w.id AND l.id = i.id`,
        )
        .bind(...bindings),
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
      scopedContactStatement(db, withScope, actor.accountId, bindings),
    ],
  );
  const row = detail!.results[0] as DetailRow | undefined;
  if (!row) return null;
  const { initial, canEdit, downloadable, description, url, ...item } = row;
  const contact = scopedContactFrom(contactRow?.results[0]);
  if (item.kind === "contact" && !contact) return null;
  const result: WorkspaceItemDetail = {
    item,
    ...(contact ? { contact } : {}),
    initial: Boolean(initial),
    canEdit: Boolean(canEdit),
    downloadable: Boolean(downloadable),
    tags: tags!.results as Tag[],
    description,
    url,
    related: related!.results as WorkspaceItemSearchResult[],
    dependsOn: dependsOn!.results as WorkspaceItemSearchResult[],
    blocks: blocks!.results as WorkspaceItemSearchResult[],
  };
  return { href: workspaceItemPath(workspaceId, id), detail: result };
};
