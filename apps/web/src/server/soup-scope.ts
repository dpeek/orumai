import type { D1Database } from "@cloudflare/workers-types";

export type SoupScope = string | { workspaceId: string };

export const accountSoup = { column: "account_id", prefix: "" } as const;
export const workspaceSoup = {
  column: "workspace_id",
  prefix: "workspace_",
} as const;
export type SoupTables = typeof accountSoup | typeof workspaceSoup;

export const initialWorkspace =
  "SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?1";

// Keep the old account-shaped detail joins while reading workspace Soup.
// Mail is only present for visibility checks and stays in mailbox storage.
const columns = {
  items: "id, kind, title, revision, created_at, updated_at",
  tags: "id, name, name_key",
  item_tags: "item_id, tag_id",
  item_relations: "first_id, second_id",
  item_edges: "kind, source_id, target_id",
  item_changes: "resource, id, second_id, version",
  links: "id, url, saved_at",
  files: "item_id, media_type, size, preview_type, document_key",
  tasks: `item_id, description, status, priority, due_on,
    CASE WHEN author = 'owner' AND author_account_id IS NOT (
      SELECT owner_id FROM teams WHERE id = workspace_tasks.workspace_id
    ) THEN 'contributor' ELSE author END AS author,
    CASE WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = workspace_tasks.workspace_id)
      THEN (SELECT name FROM people WHERE account_id = workspace_tasks.author_account_id) END AS author_name,
    assignee, project_id`,
  task_projects:
    "id, name, repository_url, base_branch, created_at, description",
  task_runs:
    "task_id, id, phase, started_at, updated_at, expires_at, finished_at, outcome, summary, reason, deployment_url",
};

type SoupTable = keyof typeof columns;

const soupProjection = (
  workspace: string,
  account: string,
  tables: SoupTable[],
) =>
  tables
    .map(
      (table) => `${table} AS NOT MATERIALIZED (
        SELECT ?1 AS ${table === "links" ? "owner_id" : "account_id"}, ${columns[table]}
        FROM workspace_${table} WHERE workspace_id = (${workspace})
        ${
          table === "items"
            ? `UNION ALL
          SELECT ?1, ${columns.items} FROM main.items
          WHERE account_id = ${account} AND kind = 'mail-conversation'`
            : ""
        }
      )`,
    )
    .join(", ");

export const initialSoup = (...tables: SoupTable[]) =>
  soupProjection(initialWorkspace, "?1", tables);

// The initial mapping retains account-backed view definitions and mail.
export const scopedSoup = (...tables: SoupTable[]) => {
  const account = "(SELECT initialAccount FROM granted)";
  return `${soupProjection("SELECT workspaceId FROM granted", account, tables)},
    saved_views AS NOT MATERIALIZED (
      SELECT ?1 AS account_id, item_id, definition, deleted_receipt
      FROM main.saved_views WHERE account_id = ${account}
      UNION ALL
      SELECT ?1, item_id, definition, NULL
      FROM workspace_saved_views WHERE workspace_id = (SELECT workspaceId FROM granted)
        AND ${account} IS NULL
    )`;
};

export const soupWriteScope = async (db: D1Database, scope: SoupScope) => {
  if (typeof scope === "string") return { ...accountSoup, id: scope };
  const account = await db
    .prepare(
      "SELECT account_id FROM account_initial_workspaces WHERE workspace_id = ?",
    )
    .bind(scope.workspaceId)
    .first<string>("account_id");
  // Initial workspaces use the same entry point as the previous Worker.
  return account === null
    ? { ...workspaceSoup, id: scope.workspaceId }
    : { ...accountSoup, id: account };
};
