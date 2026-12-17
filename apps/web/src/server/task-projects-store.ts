import type {
  D1Database,
  D1PreparedStatement,
} from "@cloudflare/workers-types";
import type { Project } from "../task-projects-contract.ts";
import {
  contentCreationGuard,
  contentWriteGuard,
  resolveContentScope,
  type ContentScope,
} from "./content-scope.ts";
import {
  itemCursorStatement,
  workspaceItemCursorStatement,
} from "./item-cursor.ts";
import { claimedIn } from "./items-store.ts";
import { accountSoup, initialWorkspace } from "./soup-scope.ts";

// Both project and task editors bind ?1 to the selected storage identity.
// Keep legacy callers on account tables, whose triggers mirror their writes.
export const taskEditorScope = async (db: D1Database, source: ContentScope) => {
  if (typeof source === "string")
    return {
      ...accountSoup,
      id: source,
      owned: true,
      access: { sql: "1", bindings: [] },
    };
  const content = await resolveContentScope(db, source);
  const guard = contentCreationGuard(content);
  return {
    ...content,
    access: {
      sql: `${contentWriteGuard(content, "?")} AND ${guard.sql}`,
      bindings: [content.accountId, ...guard.bindings],
    },
  };
};
export type TaskEditorScope = Awaited<ReturnType<typeof taskEditorScope>>;

const projectColumns =
  "id, name, repository_url AS repositoryUrl, base_branch AS baseBranch";
const projectSource = (workspace: string) =>
  `FROM workspace_task_projects WHERE workspace_id = (${workspace})`;
const projectSummary = `SELECT ${projectColumns} ${projectSource(initialWorkspace)}`;
const projectDetails = (workspace = initialWorkspace, owned = true) =>
  `SELECT ${owned ? projectColumns : "id, name, '' AS repositoryUrl, '' AS baseBranch"}, description ${projectSource(workspace)}`;
const projectFromRow = ({ description, ...project }: Project): Project =>
  description ? { ...project, description } : project;

type Receipt = { itemVersion: number };

const projectReceipt = (
  db: D1Database,
  { prefix, id, access }: TaskEditorScope,
) =>
  prefix
    ? workspaceItemCursorStatement(db, id, access)
    : itemCursorStatement(db, id);

export const readProjectsWithVersion = async (
  db: D1Database,
  source: ContentScope,
) => {
  const scope = await taskEditorScope(db, source);
  const { access } = scope;
  const [read, receipt] = await db.batch<Project | Receipt>([
    db
      .prepare(
        `${projectDetails(scope.prefix ? "?1" : initialWorkspace, scope.owned)}
         AND ${access.sql} ORDER BY created_at, id`,
      )
      .bind(scope.id, ...access.bindings),
    projectReceipt(db, scope),
  ]);
  return {
    projects: (read!.results as Project[]).map(projectFromRow),
    itemVersion: (receipt!.results[0]! as Receipt).itemVersion,
  };
};

export const listTaskProjects = async (
  db: D1Database,
  account: string,
  page?: { query: string; limit: number; offset: number; runner?: boolean },
) => {
  const query = page?.query.trim().toLowerCase();
  // MCP catalog pages and embedded task references retain their summary
  // projection. The project editor and detail pane read full records.
  const projection = page ? projectSummary : projectDetails();
  const authority = page?.runner
    ? `AND ${runnerProject("workspace_task_projects.id")}`
    : "";
  const { results } = await db
    .prepare(
      `${projection} ${authority} ORDER BY created_at, id LIMIT ? OFFSET ?`,
    )
    .bind(
      account,
      query ? -1 : (page?.limit ?? -1),
      query ? 0 : (page?.offset ?? 0),
    )
    .all<Project>();
  if (!page) return results.map(projectFromRow);
  // SQLite's lower() only folds ASCII. Project names can contain Unicode.
  return query
    ? results
        .filter(({ name }) => name.toLowerCase().includes(query))
        .slice(page.offset, page.offset + page.limit)
    : results;
};

export const projectsByIdsStatement = (
  db: D1Database,
  account: string,
  ids: readonly string[],
) =>
  db
    .prepare(`${projectSummary} AND id IN (SELECT value FROM json_each(?))`)
    .bind(account, JSON.stringify(ids));

const writeProject = async (
  db: D1Database,
  scope: TaskEditorScope,
  id: string,
  statement: D1PreparedStatement,
  relatedWrites: D1PreparedStatement[] = [],
) => {
  const { access } = scope;
  const results = await db.batch<Project | Receipt>([
    statement,
    ...relatedWrites,
    db
      .prepare(
        `${projectDetails(scope.prefix ? "?1" : initialWorkspace, scope.owned)}
         AND id = ?2 AND ${access.sql}`,
      )
      .bind(scope.id, id, ...access.bindings),
    projectReceipt(db, scope),
  ]);
  const project = results.at(-2)!.results[0] as Project | undefined;
  if (!project) return { project: null, changed: false };
  return {
    project: projectFromRow(project),
    changed: results[0]!.meta.changes > 0,
    itemVersion: (results.at(-1)!.results[0]! as Receipt).itemVersion,
  };
};

export const createTaskProject = async (
  db: D1Database,
  account: string,
  { id, name, repositoryUrl, baseBranch, description = "" }: Project,
  now: number,
) =>
  writeProject(
    db,
    await taskEditorScope(db, account),
    id,
    db
      .prepare(
        `INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at, description)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
         WHERE NOT EXISTS (SELECT 1 FROM items WHERE account_id = ?2 AND id = ?1)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(id, account, name, repositoryUrl, baseBranch, now, description),
  );

export const createWorkspaceProject = async (
  db: D1Database,
  source: Exclude<ContentScope, string>,
  { id, name, description = "" }: Project,
  now: number,
) => {
  const scope = await taskEditorScope(db, source);
  const { access } = scope;
  const revision = crypto.randomUUID();
  return writeProject(
    db,
    scope,
    id,
    db
      .prepare(
        `INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
      SELECT ?1, ?2, 'project', ?3, ?4, ?5, ?5 WHERE ${access.sql}
      ON CONFLICT DO NOTHING`,
      )
      .bind(scope.id, id, name, revision, now, ...access.bindings),
    [
      db
        .prepare(
          `INSERT INTO workspace_task_projects (workspace_id, id, name, repository_url, base_branch, created_at, description)
      SELECT ?1, ?2, ?4, '', '', ?5, ?6 WHERE ${claimedIn(scope)}`,
        )
        .bind(scope.id, id, revision, name, now, description),
    ],
  );
};

export const updateTaskProject = async (
  db: D1Database,
  source: ContentScope,
  { id, name, repositoryUrl, baseBranch, description }: Project,
) => {
  const scope = await taskEditorScope(db, source);
  const { prefix, column, access } = scope;
  return writeProject(
    db,
    scope,
    id,
    db
      .prepare(
        `UPDATE ${prefix}task_projects SET name = ?3,
           repository_url = ${scope.owned ? "?4" : "repository_url"},
           base_branch = ${scope.owned ? "?5" : "base_branch"},
           description = coalesce(?6, description)
         WHERE ${column} = ?1 AND id = ?2
           AND (name <> ?3 ${scope.owned ? "OR repository_url <> ?4 OR base_branch <> ?5" : ""}
             OR (?6 IS NOT NULL AND description <> ?6))
           AND EXISTS (SELECT 1 FROM ${prefix}items
             WHERE ${column} = ?1 AND id = ?2 AND kind = 'project')
           AND ${access.sql}`,
      )
      .bind(
        scope.id,
        id,
        name,
        repositoryUrl,
        baseBranch,
        description ?? null,
        ...access.bindings,
      ),
    // Legacy project triggers already publish an item revision. Independent
    // workspaces must do this explicitly, including for description-only edits.
    prefix
      ? [
          db
            .prepare(
              `UPDATE workspace_items SET title = ?3, revision = ?4,
               updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
             WHERE workspace_id = ?1 AND id = ?2 AND kind = 'project' AND changes() = 1`,
            )
            .bind(scope.id, id, name, crypto.randomUUID()),
        ]
      : undefined,
  );
};

export const projectIsAvailable = (parameter: string) =>
  `(${parameter} IS NULL OR EXISTS (
     SELECT 1 FROM workspace_task_projects p JOIN main.task_projects legacy
       ON legacy.account_id = ?1 AND legacy.id = p.id
     WHERE p.workspace_id = (${initialWorkspace}) AND p.id = ${parameter}
   ))`;

// Only the original account-keyed project authorizes execution. The workspace
// copy alone cannot grant access or substitute a different repository/ref.
export const runnerProject = (id: string, configuration = "1") =>
  `EXISTS (SELECT 1 FROM main.task_projects authorized
    JOIN workspace_task_projects p ON p.workspace_id = (${initialWorkspace})
      AND p.id = authorized.id
      AND p.repository_url = authorized.repository_url AND p.base_branch = authorized.base_branch
    WHERE authorized.account_id = ?1 AND authorized.id = ${id} AND (${configuration}))`;
