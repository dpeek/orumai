import type {
  D1Database,
  D1PreparedStatement,
} from "@cloudflare/workers-types";
import type { Project } from "../task-projects-contract.ts";
import { itemCursorStatement } from "./item-cursor.ts";
import { initialWorkspace } from "./soup-scope.ts";

const projectColumns =
  "id, name, repository_url AS repositoryUrl, base_branch AS baseBranch";
const projectSource = `FROM workspace_task_projects WHERE workspace_id = (${initialWorkspace})`;
const projectSummary = `SELECT ${projectColumns} ${projectSource}`;
const projectDetails = `SELECT ${projectColumns}, description ${projectSource}`;
const projectFromRow = ({ description, ...project }: Project): Project =>
  description ? { ...project, description } : project;

type Receipt = { itemVersion: number };

export const readProjectsWithVersion = async (
  db: D1Database,
  account: string,
) => {
  const [read, receipt] = await db.batch<Project | Receipt>([
    db.prepare(`${projectDetails} ORDER BY created_at, id`).bind(account),
    itemCursorStatement(db, account),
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
  const projection = page ? projectSummary : projectDetails;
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
  account: string,
  id: string,
  statement: D1PreparedStatement,
) => {
  const [write, read, receipt] = await db.batch<Project | Receipt>([
    statement,
    db.prepare(`${projectDetails} AND id = ?`).bind(account, id),
    itemCursorStatement(db, account),
  ]);
  const project = read!.results[0] as Project | undefined;
  if (!project) return { project: null, changed: false };
  return {
    project: projectFromRow(project),
    changed: write!.meta.changes > 0,
    itemVersion: (receipt!.results[0]! as Receipt).itemVersion,
  };
};

export const createTaskProject = (
  db: D1Database,
  account: string,
  { id, name, repositoryUrl, baseBranch, description = "" }: Project,
  now: number,
) =>
  writeProject(
    db,
    account,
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

export const updateTaskProject = (
  db: D1Database,
  account: string,
  { id, name, repositoryUrl, baseBranch, description }: Project,
) =>
  writeProject(
    db,
    account,
    id,
    db
      .prepare(
        `UPDATE task_projects SET name = ?1, repository_url = ?2, base_branch = ?3,
           description = coalesce(?6, description)
         WHERE account_id = ?4 AND id = ?5
           AND (name <> ?1 OR repository_url <> ?2 OR base_branch <> ?3
             OR (?6 IS NOT NULL AND description <> ?6))`,
      )
      .bind(name, repositoryUrl, baseBranch, account, id, description ?? null),
  );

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
