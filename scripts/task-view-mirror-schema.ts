import type { Database } from "bun:sqlite";

const mirrorTriggers = {
  legacy_task_views_insert: "task_views",
  legacy_task_views_update: "task_views",
  legacy_task_views_delete: "task_views",
  task_views_account_required: "task_views",
  saved_views_legacy_insert: "saved_views",
  saved_views_legacy_update: "saved_views",
  saved_views_legacy_delete: "saved_views",
  view_items_legacy_title: "items",
} as const;

const expectedTriggers = Object.entries(mirrorTriggers);
const triggerNames = expectedTriggers.map(([name]) => `'${name}'`).join(", ");
export const mirrorTableExists = `EXISTS (
  SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'task_views'
)`;
const mirrorReferences = `name IN (${triggerNames}) OR (
  type IN ('table', 'trigger', 'view') AND instr(lower(sql), 'task_views') > 0
)`;
const expectedObjects = expectedTriggers.map(
  ([name, table]) => `(name = '${name}' AND tbl_name = '${table}')`,
);
export const mirrorSchemaGaps = `(
  (SELECT count(*) FROM sqlite_schema WHERE ${mirrorReferences})
    <> CASE WHEN ${mirrorTableExists} THEN ${1 + expectedTriggers.length} ELSE 0 END
  OR (SELECT count(*) FROM sqlite_schema WHERE type = 'trigger' AND (${expectedObjects.join(" OR ")}))
    <> CASE WHEN ${mirrorTableExists} THEN ${expectedTriggers.length} ELSE 0 END
)`;

export const hasTaskViewMirror = (db: Database) =>
  db
    .query<{ present: number }, []>(`SELECT ${mirrorTableExists} AS present`)
    .get()!.present === 1;

export const dropTaskViewMirrorSql = [
  ...expectedTriggers.map(([name]) => `DROP TRIGGER ${name};`),
  "DROP TABLE task_views;",
].join("\n");
