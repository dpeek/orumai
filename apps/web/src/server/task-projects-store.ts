import type { D1Database } from "@cloudflare/workers-types";
import type { Project } from "../task-projects-contract.ts";

const projectColumns =
  "id, name, repository_url AS repositoryUrl, base_branch AS baseBranch";
const projectProjection = `SELECT ${projectColumns} FROM task_projects WHERE account_id = ?`;

export const listTaskProjects = async (
  db: D1Database,
  account: string,
  page?: { query: string; limit: number; offset: number },
) => {
  const query = page?.query.trim().toLowerCase();
  const { results } = await db
    .prepare(`${projectProjection} ORDER BY created_at, id LIMIT ? OFFSET ?`)
    .bind(
      account,
      query ? -1 : (page?.limit ?? -1),
      query ? 0 : (page?.offset ?? 0),
    )
    .all<Project>();
  // SQLite's lower() only folds ASCII. Project names can contain Unicode.
  return query && page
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
    .prepare(`${projectProjection} AND id IN (SELECT value FROM json_each(?))`)
    .bind(account, JSON.stringify(ids));

export const createTaskProject = async (
  db: D1Database,
  account: string,
  { id, name, repositoryUrl, baseBranch }: Project,
  now: number,
) => {
  const [, read] = await db.batch<Project>([
    db
      .prepare(
        `INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .bind(id, account, name, repositoryUrl, baseBranch, now),
    db
      .prepare(
        `SELECT ${projectColumns} FROM task_projects WHERE account_id = ? AND id = ?`,
      )
      .bind(account, id),
  ]);
  return read!.results[0] ?? null;
};

export const updateTaskProject = (
  db: D1Database,
  account: string,
  { id, name, repositoryUrl, baseBranch }: Project,
) =>
  db
    .prepare(
      `UPDATE task_projects SET name = ?, repository_url = ?, base_branch = ?
     WHERE account_id = ? AND id = ? RETURNING ${projectColumns}`,
    )
    .bind(name, repositoryUrl, baseBranch, account, id)
    .first<Project>();

export const projectIsAvailable = (parameter: string) =>
  `(${parameter} IS NULL OR EXISTS (
     SELECT 1 FROM task_projects WHERE account_id = ?1 AND id = ${parameter}
   ))`;
