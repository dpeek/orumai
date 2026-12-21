import { initialWorkspace } from "./soup-scope.ts";
import { runnerProject } from "./task-projects-store.ts";
import { workspaceContentAccess } from "./workspace-access.ts";

// Dependency edits don't bump the task revision. Check the approved set
// separately from recursive readiness, on both sides of the workspace mirror.
const samePrerequisites = (prefix: "main." | "workspace_", scope: string) => {
  const edges = `FROM ${prefix}item_edges edge
    WHERE edge.${scope} AND edge.source_id = t.item_id AND edge.kind = 'dependency'`;
  return `json_array_length(approval.prerequisite_ids) = (SELECT count(*) ${edges})
    AND NOT EXISTS (SELECT 1 ${edges}
      AND edge.target_id NOT IN (SELECT value FROM json_each(approval.prerequisite_ids)))`;
};

// This predicate also runs inside the queue and planning queries. A left
// join finds any stale answer without nesting another correlated subquery.
export const currentDirections = `NOT EXISTS (
  SELECT 1 FROM json_each(d.implementation, '$.directions') ref
  LEFT JOIN decisions answer ON answer.id = json_extract(ref.value, '$.id')
    AND answer.goal_id = d.goal_id AND answer.status = 'answered'
    AND answer.revision = json_extract(ref.value, '$.revision')
  WHERE answer.id IS NULL
)`;

// ?1 is the owning account, t the task. A planning record can narrow the
// manual claim rules but never grant access on its own.
export const taskApprovalMatches = `
  approval.task_id = t.item_id AND approval.actor_id = ?1
  AND approval.release_mode IN ('review', 'deploy')
  AND t.assignee = 'oru' AND t.project_id = approval.project_id
  AND ${workspaceContentAccess(`(${initialWorkspace})`, "?1", false)}
  AND ${runnerProject("approval.project_id", "authorized.repository_url = approval.repository_url AND authorized.base_branch = approval.base_branch")}
  AND EXISTS (
    SELECT 1 FROM decisions d JOIN planning_goals g ON g.id = d.goal_id
    WHERE d.id = approval.decision_id AND g.project_id = approval.project_id
      AND d.status = 'answered' AND json_extract(d.implementation, '$.releaseMode') = approval.release_mode
      AND ${currentDirections}
  )
  AND ${samePrerequisites("main.", "account_id = ?1")}
  AND ${samePrerequisites("workspace_", `workspace_id = (${initialWorkspace})`)}
  AND NOT EXISTS (
    SELECT 1 FROM json_each(approval.prerequisite_ids) ref WHERE NOT EXISTS (
      SELECT 1 FROM main.tasks required WHERE required.account_id = ?1
        AND required.item_id = ref.value AND required.project_id = approval.project_id
    )
  )`;

export const runnerApprovalEligible = (
  supportsApprovals: boolean,
  revision = "i.revision",
  additionalChecks = "1",
) => {
  const manual =
    "NOT EXISTS (SELECT 1 FROM task_approvals WHERE task_id = t.item_id)";
  // Filter before LIMIT, so an old runner can still reach manual work.
  return supportsApprovals
    ? `(${manual} OR EXISTS (SELECT 1 FROM task_approvals approval
        WHERE approval.task_revision = ${revision} AND ${taskApprovalMatches} AND ${additionalChecks}))`
    : manual;
};
