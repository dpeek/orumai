import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import type { PlanningClaim } from "../decisions-contract.ts";
import { readDocument } from "./files-store.ts";
import { validItemId } from "./items-store.ts";
import { initialWorkspace } from "./soup-scope.ts";
import { runnerProject } from "./task-projects-store.ts";

// Runner requests are scoped to the owner's initial workspace. Explicit
// links are useful context, but do not grant access to another project.
export async function planningContext(
  db: D1Database,
  bucket: R2Bucket,
  account: string,
  projectId: string,
  linkedTaskIds: readonly string[] = [],
): Promise<Pick<PlanningClaim, "tasks" | "documents">> {
  const [tasks, files] = await Promise.all([
    db
      .prepare(
        `SELECT i.id, i.title, i.revision, t.status FROM workspace_tasks t
       JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
       WHERE t.workspace_id = (${initialWorkspace}) AND t.project_id = ?2
         AND ${runnerProject("?2")} AND ${validItemId("i.id")}
       ORDER BY i.id IN (SELECT value FROM json_each(?3)) DESC,
         t.status IN ('completed','canceled'), i.updated_at DESC, i.id
       LIMIT 50`,
      )
      .bind(account, projectId, JSON.stringify(linkedTaskIds))
      .all<PlanningClaim["tasks"][number]>(),
    db
      .prepare(
        `SELECT i.id, i.workspace_id AS workspaceId FROM workspace_items i
       JOIN workspace_files f ON f.workspace_id = i.workspace_id AND f.item_id = i.id
       WHERE i.workspace_id = (${initialWorkspace}) AND i.kind = 'file' AND f.document_key IS NOT NULL
         AND ${runnerProject("?2")} AND ${validItemId("i.id")}
         AND i.id IN (
           SELECT second_id FROM workspace_item_relations WHERE workspace_id = i.workspace_id AND first_id = ?2
           UNION ALL
           SELECT first_id FROM workspace_item_relations WHERE workspace_id = i.workspace_id AND second_id = ?2
         )
       ORDER BY i.updated_at DESC, i.id LIMIT 4`,
      )
      .bind(account, projectId)
      .all<{ id: string; workspaceId: string }>(),
  ]);
  const documents = await Promise.all(
    files.results.map(async ({ id, workspaceId }) => {
      const doc = await readDocument(
        db,
        bucket,
        {
          accountId: account,
          workspaceId,
          // Recheck the relationship after the asynchronous R2 read.
          guard: () => ({
            sql: `EXISTS (SELECT 1 FROM workspace_item_relations r WHERE r.workspace_id = i.workspace_id
              AND r.first_id = ? AND r.second_id = ?)`,
            bindings: [id, projectId].sort(),
          }),
        },
        id,
      );
      if (!doc) return;
      return {
        id,
        title: doc.file.name,
        excerpt: doc.markdown.slice(0, 3_000),
      };
    }),
  );
  return {
    tasks: tasks.results,
    documents: documents.filter((doc) => doc !== undefined),
  };
}
