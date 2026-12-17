import type { D1Database } from "@cloudflare/workers-types";
import {
  isPersonalView,
  type SavedView,
  type SavedViewDefinition,
  type SavedViewWrite,
} from "../saved-views-contract.ts";
import { claimed, readableViewDefinition } from "./items-store.ts";
import { initialWorkspace } from "./soup-scope.ts";
import {
  readableWorkspaceIndexes,
  type WorkspaceActor,
} from "./workspace-access.ts";

type ViewRow = Omit<SavedView, "definition"> & {
  definition: string;
  deletedReceipt: string | null;
};

const projection = `SELECT i.id, i.title AS name, i.created_at AS createdAt, i.updated_at AS updatedAt,
    i.revision, v.definition, v.deleted_receipt AS deletedReceipt
  FROM items i JOIN saved_views v ON v.account_id = i.account_id AND v.item_id = i.id
  WHERE i.account_id = ?1 AND i.kind = 'view'`;

const decode = ({
  id,
  name,
  createdAt,
  updatedAt,
  revision,
  definition,
}: ViewRow): SavedView => ({
  id,
  name,
  createdAt,
  updatedAt,
  revision,
  definition: JSON.parse(definition),
});

export const listSavedViews = async (
  db: D1Database,
  account: string,
  source: SavedViewDefinition["source"],
  format?: string,
) => {
  const { results } = await db
    .prepare(
      `${projection} AND v.deleted_receipt IS NULL AND json_extract(v.definition, '$.source') = ?2
       AND ${readableViewDefinition("v.definition", format, `(${initialWorkspace})`)}
     ORDER BY i.created_at, i.id`,
    )
    .bind(account, source)
    .all<ViewRow>();
  return results.map(decode);
};

// Only the original Tasks controls submit partial edits without a revision.
// Their receipt can restore exactly one deletion of a task view.
type TaskViewEdit =
  | { _tag: "Rename"; id: string; name: string }
  | { _tag: "Save"; id: string; definition: SavedViewDefinition }
  | { _tag: "Hide" | "Restore"; id: string; receipt: string };

export const writeSavedView = async (
  db: D1Database,
  account: string,
  input: SavedViewWrite | TaskViewEdit,
  now: number,
): Promise<SavedView | "conflict" | "deleted" | null> => {
  const { id } = input;
  if ("definition" in input && isPersonalView(input.definition)) return null;
  const read = db.prepare(`${projection} AND i.id = ?2`).bind(account, id);
  if (input._tag === "Delete") {
    const [removed, remaining] = await db.batch<ViewRow>([
      db
        .prepare(
          `DELETE FROM items WHERE account_id = ?1 AND id = ?2 AND kind = 'view' AND revision = ?3
         AND EXISTS (SELECT 1 FROM saved_views WHERE account_id = ?1 AND item_id = ?2 AND deleted_receipt IS NULL)`,
        )
        .bind(account, id, input.revision),
      read,
    ]);
    if (removed!.meta.changes) return "deleted";
    return remaining!.results[0]?.deletedReceipt === null ? "conflict" : null;
  }

  const revision = crypto.randomUUID();
  const create = input._tag === "Create";
  const definition =
    "definition" in input ? JSON.stringify(input.definition) : null;
  const receipt = input._tag === "Hide" ? input.receipt : null;
  // A fresh revision authorizes the detail write only after the item write
  // succeeds. The read in the same batch observes exactly this commit.
  const [, , saved] = await db.batch<ViewRow>([
    create
      ? db
          .prepare(
            `INSERT INTO items (account_id, id, kind, revision, title, created_at, updated_at)
           VALUES (?1, ?2, 'view', ?3, ?4, ?5, ?5) ON CONFLICT (account_id, id) DO NOTHING`,
          )
          .bind(account, id, revision, input.name, now)
      : db
          .prepare(
            `UPDATE items SET revision = ?3, title = coalesce(?4, title), updated_at = max(updated_at + 1, ?5)
           WHERE account_id = ?1 AND id = ?2 AND kind = 'view' AND (?6 IS NULL OR revision = ?6)
             AND EXISTS (SELECT 1 FROM saved_views WHERE account_id = ?1 AND item_id = ?2
               AND json_extract(definition, '$.source') = ?7 AND deleted_receipt IS ?8)`,
          )
          .bind(
            account,
            id,
            revision,
            "name" in input ? input.name : null,
            now,
            input._tag === "Update" ? input.revision : null,
            input._tag === "Update" ? input.definition.source : "tasks",
            input._tag === "Restore" ? input.receipt : null,
          ),
    create
      ? db
          .prepare(
            `INSERT INTO saved_views (account_id, item_id, definition)
           SELECT ?1, ?2, ?4 WHERE ${claimed}`,
          )
          .bind(account, id, revision, definition)
      : db
          .prepare(
            `UPDATE saved_views SET definition = coalesce(?4, definition), deleted_receipt = ?5
           WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
          )
          .bind(account, id, revision, definition, receipt),
    read,
  ]);
  const row = saved!.results[0];
  if (
    row &&
    (row.revision === revision || (receipt && row.deletedReceipt === receipt))
  )
    return decode(row);
  return create || row?.deletedReceipt === null ? "conflict" : null;
};

const personalProjection = `id, name, definition, revision, created_at AS createdAt, updated_at AS updatedAt`;

export const listPersonalViews = async (
  db: D1Database,
  actor: WorkspaceActor,
  format?: string | null,
) => {
  const scope = readableWorkspaceIndexes(actor);
  const { results } = await db
    .prepare(
      `WITH sources AS (${scope.sql})
       SELECT ${personalProjection} FROM personal_views WHERE account_id = ?
       AND ${readableViewDefinition(
         "definition",
         format,
         "(SELECT id FROM sources WHERE initial)",
         "SELECT id FROM sources",
       )}
       ORDER BY created_at, id`,
    )
    .bind(...scope.bindings, actor.accountId)
    .all<ViewRow>();
  return results.map(decode);
};

export const writePersonalView = async (
  db: D1Database,
  account: string,
  input: SavedViewWrite,
  now: number,
): Promise<SavedView | "conflict" | "deleted" | null> => {
  const { id } = input;
  if ("definition" in input && !isPersonalView(input.definition)) return null;
  const revision = crypto.randomUUID();
  const write =
    input._tag === "Create"
      ? db
          .prepare(
            `INSERT INTO personal_views (account_id, id, name, definition, revision, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
       ON CONFLICT DO NOTHING RETURNING ${personalProjection}`,
          )
          .bind(
            account,
            id,
            input.name,
            JSON.stringify(input.definition),
            revision,
            now,
          )
      : input._tag === "Update"
        ? db
            .prepare(
              `UPDATE personal_views SET name = ?3, definition = ?4, revision = ?5,
         updated_at = max(updated_at + 1, ?6)
         WHERE account_id = ?1 AND id = ?2 AND revision = ?7 RETURNING ${personalProjection}`,
            )
            .bind(
              account,
              id,
              input.name,
              JSON.stringify(input.definition),
              revision,
              now,
              input.revision,
            )
        : db
            .prepare(
              `DELETE FROM personal_views WHERE account_id = ?1 AND id = ?2 AND revision = ?3
         RETURNING ${personalProjection}`,
            )
            .bind(account, id, input.revision);
  const [saved, existing] = await db.batch<ViewRow>([
    write,
    db
      .prepare(
        `SELECT id FROM personal_views WHERE account_id = ?1 AND id = ?2`,
      )
      .bind(account, id),
  ]);
  const row = saved!.results[0];
  if (row) return input._tag === "Delete" ? "deleted" : decode(row);
  return input._tag === "Create" || existing!.results.length
    ? "conflict"
    : null;
};
