import type { D1Database } from "@cloudflare/workers-types";
import {
  defaultTaskSort,
  type TaskView,
  type TaskViewWrite,
} from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";

type ViewRow = Omit<TaskView, "filters"> & { filters: string };
const columns = "id, name, created_at AS createdAt, filters, sort";
const byId = "WHERE account_id = ?1 AND id = ?2";
const active = "AND deleted_receipt IS NULL";

const decode = ({ filters, ...view }: ViewRow): TaskView => ({
  ...view,
  filters: JSON.parse(filters),
});

export const listTaskViews = async (db: D1Database, account: string) => {
  const { results } = await db
    .prepare(
      `SELECT ${columns} FROM task_views WHERE account_id = ?1 ${active}
       ORDER BY created_at, id`,
    )
    .bind(account)
    .all<ViewRow>();
  return results.map(decode);
};

export const writeTaskView = async (
  db: D1Database,
  account: string,
  input: TaskViewWrite,
  now: number,
) => {
  const { id } = input;
  const update = (set: string, where: string, ...values: string[]) =>
    db
      .prepare(
        `UPDATE task_views SET ${set} ${byId} ${where} RETURNING ${columns}`,
      )
      .bind(account, id, ...values)
      .first<ViewRow>();

  let row: ViewRow | null;
  switch (input._tag) {
    case "Create":
      row = await db
        .prepare(
          `INSERT INTO task_views (account_id, id, name, created_at, filters, sort)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (account_id, id) DO NOTHING RETURNING ${columns}`,
        )
        .bind(
          account,
          id,
          "Untitled View",
          now,
          JSON.stringify(emptyFilters),
          defaultTaskSort,
        )
        .first<ViewRow>();
      break;
    case "Rename":
      row = await update("name = ?3", active, input.name);
      break;
    case "Save":
      row = await update(
        "filters = ?3, sort = ?4",
        active,
        JSON.stringify(input.filters),
        input.sort,
      );
      break;
    case "Delete":
      row = await update(
        "deleted_receipt = ?3",
        "AND (deleted_receipt IS NULL OR deleted_receipt = ?3)",
        input.receipt,
      );
      break;
    case "Restore":
      row = await update(
        "deleted_receipt = NULL",
        "AND deleted_receipt = ?3",
        input.receipt,
      );
      break;
  }
  return row ? decode(row) : null;
};
