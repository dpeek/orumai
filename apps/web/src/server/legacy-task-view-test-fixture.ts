import type { D1Database } from "@cloudflare/workers-types";
import { defaultTaskSort, type TaskView } from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";

// The previous worker talks to task_views directly. Keep its actual SQL,
// including the conflict target and the columns expected from RETURNING.
type Row = Omit<TaskView, "filters"> & { filters: string };
const columns = "id, name, created_at AS createdAt, filters, sort";
const active = "AND deleted_receipt IS NULL";
export const legacyTaskViews = (db: D1Database, account = "owner") => {
  const update = (
    id: string,
    set: string,
    where: string,
    ...values: string[]
  ) =>
    db
      .prepare(
        `UPDATE task_views SET ${set} WHERE account_id = ?1 AND id = ?2 ${where} RETURNING ${columns}`,
      )
      .bind(account, id, ...values)
      .first<Row>();
  return {
    list: async () =>
      (
        await db
          .prepare(
            `SELECT ${columns} FROM task_views WHERE account_id = ?1 ${active}
             ORDER BY created_at, id`,
          )
          .bind(account)
          .all<Row>()
      ).results,
    create: (id: string) =>
      db
        .prepare(
          `INSERT INTO task_views (account_id, id, name, created_at, filters, sort)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (account_id, id) DO NOTHING RETURNING ${columns}`,
        )
        .bind(
          account,
          id,
          "Untitled View",
          1,
          JSON.stringify(emptyFilters),
          defaultTaskSort,
        )
        .first<Row>(),
    rename: (id: string, name: string) => update(id, "name = ?3", active, name),
    save: (id: string, filters: string, sort: string) =>
      update(id, "filters = ?3, sort = ?4", active, filters, sort),
    hide: (id: string, receipt: string) =>
      update(
        id,
        "deleted_receipt = ?3",
        "AND (deleted_receipt IS NULL OR deleted_receipt = ?3)",
        receipt,
      ),
    restore: (id: string, receipt: string) =>
      update(id, "deleted_receipt = NULL", "AND deleted_receipt = ?3", receipt),
  };
};
