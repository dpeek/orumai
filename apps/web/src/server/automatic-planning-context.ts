import { taskBlocker } from "../backlog-review.ts";
import {
  goalReviews,
  reviewFields,
  reviewTables,
  type ReviewContext,
} from "./automatic-planning-review.ts";
import {
  goalTaskLimit,
  type AutomaticPlanningClaim,
} from "../decisions-contract.ts";
import { automaticGoal } from "./decisions-store.ts";
import { validItemId } from "./items-store.ts";
import { initialWorkspace } from "./soup-scope.ts";
import { runnerApprovalEligible } from "./task-authorization.ts";
import { latestRunExpression, runnerTaskIsUnblocked } from "./tasks-store.ts";

export type AutomaticEvidence = Pick<
  AutomaticPlanningClaim,
  "goals" | "directions" | "tasks"
> &
  Partial<ReviewContext> & {
    project: { name: string; description: string };
    directionVersions?: Pick<
      AutomaticPlanningClaim["directions"][number],
      "goalId" | "id" | "revision"
    >[];
    fullGoals?: string[];
  };

const workspace = `(${initialWorkspace})`;

// Keep the exact bounded snapshot as evidence. The same query runs inside
// the reservation and result writes so independent readers cannot race them.
// In these CTEs ?1 is the owner, ?2 the project and ?4 the current time.
// Claiming a run sets in-progress and replaces the task revision. Those
// identify the work until it finishes or expires. Ignore live phase changes,
// summaries and heartbeats in both the evidence and the sample order.
export const automaticEvidence = `
  project_goals AS MATERIALIZED (
    SELECT * FROM planning_goals g WHERE g.project_id = ?2 AND ${automaticGoal}
    ORDER BY CASE json_extract(fields, '$.horizon') WHEN 'now' THEN 0 WHEN 'next' THEN 1 ELSE 2 END,
      updated_at DESC, id LIMIT 12
  ),
  planning_runs AS (
    SELECT * FROM workspace_task_runs WHERE expires_at IS NULL OR expires_at <= ?4
  ),
  sampled_tasks AS MATERIALIZED (
    SELECT t.*, i.id, i.title, i.revision, i.updated_at, r.updated_at AS run_at
    FROM workspace_tasks t
    JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
    LEFT JOIN planning_runs r ON r.workspace_id = t.workspace_id AND r.task_id = t.item_id
    WHERE t.workspace_id = ${workspace} AND t.project_id = ?2 AND ${validItemId("i.id")}
    ORDER BY t.status IN ('completed', 'canceled'),
      EXISTS (SELECT 1 FROM project_goals g, json_each(g.fields, '$.taskIds') linked WHERE linked.value = i.id) DESC,
      max(i.updated_at, coalesce(r.updated_at, 0)) DESC, i.id LIMIT 24
  ),
  dependencies(root, id) AS (
    SELECT t.id, e.target_id FROM sampled_tasks t JOIN workspace_item_edges e
      ON e.workspace_id = t.workspace_id AND e.source_id = t.id AND e.kind = 'dependency'
    UNION
    SELECT d.root, e.target_id FROM dependencies d JOIN workspace_item_edges e
      ON e.workspace_id = ${workspace} AND e.source_id = d.id AND e.kind = 'dependency'
  ),
  task_holds AS MATERIALIZED (
    SELECT t.id, CASE
      WHEN t.status <> 'not-started' THEN NULL
      WHEN NOT (${runnerApprovalEligible(true, "t.revision")}) THEN 'approval'
      WHEN NOT (${runnerTaskIsUnblocked}) THEN 'prerequisites'
    END AS hold FROM sampled_tasks t
  ),
  task_evidence AS MATERIALIZED (
    SELECT t.id, json_object(
      'id', t.id, 'title', t.title, 'revision', t.revision, 'status', t.status,
      'description', substr(t.description, 1, 1600), 'hold', h.hold,
      'latestRun', json_set(${latestRunExpression},
        '$.summary', substr(r.summary, 1, 600), '$.reason', substr(r.reason, 1, 600)),
      'prerequisites', json((SELECT json_group_array(json(prerequisite)) FROM (
        SELECT json_object('id', d.id,
          'title', coalesce(i.title, 'Prerequisite outside the project'),
          'revision', i.revision, 'status', coalesce(required.status, 'unavailable')) AS prerequisite
        FROM dependencies d
        LEFT JOIN workspace_tasks required ON required.workspace_id = t.workspace_id AND required.item_id = d.id
        LEFT JOIN workspace_items i ON i.workspace_id = required.workspace_id AND i.id = required.item_id
          AND i.kind = 'task' AND required.project_id = ?2
        WHERE d.root = t.id
        ORDER BY required.status IS 'completed', d.id LIMIT 12
      )))
    ) AS fields
    FROM sampled_tasks t JOIN task_holds h ON h.id = t.id
    LEFT JOIN planning_runs r ON r.workspace_id = t.workspace_id AND r.task_id = t.id
  ),
  ranked_directions AS MATERIALIZED (
    SELECT d.id, d.revision, d.goal_id,
      json_extract(d.proposal, '$.question') AS question,
      json_extract(d.proposal, '$.options[' || json_extract(h.payload, '$.choice') || ']') AS answer,
      substr(coalesce(json_extract(h.payload, '$.text'), ''), 1, 500) AS note,
      row_number() OVER (PARTITION BY d.goal_id ORDER BY d.updated_at DESC, d.id) AS rank
    FROM decisions d JOIN project_goals g ON g.id = d.goal_id
    JOIN planning_history h ON h.rowid = (SELECT rowid FROM planning_history
      WHERE decision_id = d.id AND action = 'answer' ORDER BY rowid DESC LIMIT 1)
    WHERE d.status = 'answered' AND d.implementation IS NULL
  ),
  ${reviewTables},
  evidence AS MATERIALIZED (
    SELECT json_object(
      ${reviewFields},
      'project', json_object('name', p.name, 'description', substr(p.description, 1, 1600)),
      'fullGoals', json((SELECT json_group_array(id) FROM project_goals
        WHERE json_array_length(fields,'$.taskIds') >= ${goalTaskLimit})),
      'goals', json((SELECT json_group_array(json(fields)) FROM (
        SELECT json_object(
          'id', g.id, 'projectId', g.project_id, 'revision', g.revision, 'createdAt', g.created_at, 'updatedAt', g.updated_at,
          'title', json_extract(g.fields, '$.title'), 'brief', substr(json_extract(g.fields, '$.brief'), 1, 1600),
          'horizon', json_extract(g.fields, '$.horizon'),
          'requirements', json((SELECT json_group_array(value) FROM
            (SELECT value FROM criteria WHERE id = g.id ORDER BY key LIMIT 8))),
          'requirementVersions', json((SELECT json_group_array(json_object('text',value,'version',version)) FROM
            (SELECT value, version FROM criteria WHERE id = g.id ORDER BY key LIMIT 8))),
          'taskIds', json((SELECT json_group_array(value) FROM json_each(g.fields, '$.taskIds')
            WHERE value IN (SELECT id FROM sampled_tasks)))
        ) AS fields FROM project_goals g ORDER BY g.id
      ))),
      -- Only four excerpts go into the prompt. Pin every saved direction so a
      -- changed older answer invalidates the offer just like a manual plan.
      'directionVersions', json((SELECT json_group_array(json_object('id',id,'goalId',goal_id,'revision',revision))
        FROM (SELECT * FROM ranked_directions ORDER BY id))),
      'directions', json((SELECT json_group_array(json_object('id', id, 'goalId', goal_id,
        'revision', revision, 'question', question, 'answer', answer, 'note', note))
        FROM (SELECT * FROM ranked_directions WHERE rank <= 4 ORDER BY id))),
      'tasks', json((SELECT json_group_array(json(fields)) FROM (SELECT fields FROM task_evidence ORDER BY id)))
    ) AS snapshot FROM task_projects p WHERE p.id = ?2
  )`;

type Subject = AutomaticPlanningClaim["subjects"][number] & {
  priority: number;
  key: string;
  evidence: string;
};

export function automaticSubjects(context: AutomaticEvidence, commit: string) {
  const { goals, directions, tasks } = context;
  const now = Date.now();
  const subjects = goals.flatMap<Subject>((goal) => {
    const linked = tasks.filter((task) => goal.taskIds.includes(task.id));
    const saved = directions.filter(
      (direction) => direction.goalId === goal.id,
    );
    const blocked: Subject[] = [];
    for (const task of linked) {
      const failure = context.failures?.find((f) => f.taskId === task.id);
      const uncertain = context.unconfirmed?.find((t) => t.taskId === task.id);
      const review = taskBlocker(task, now, failure?.kind, !!uncertain);
      if (!review) continue;
      blocked.push({
        goalId: goal.id,
        taskId: task.id,
        review,
        priority: 0,
        key: `task:${task.id}`,
        // Preserve prior declines. A new diagnostic reference or retry count
        // is not a change in the underlying problem.
        evidence: JSON.stringify([
          goal.revision,
          saved,
          task,
          ...[failure, uncertain].filter(Boolean),
        ]),
      });
    }
    const subjects = [...blocked];
    for (const { review, priority, basis } of goalReviews(
      context,
      goal.id,
      commit,
    )) {
      if (
        blocked.length &&
        (priority === 3 || blocked.some((b) => b.taskId === review?.taskId))
      )
        continue;
      subjects.push({
        goalId: goal.id,
        taskId: null,
        canDraft:
          !blocked.length &&
          priority >= 2 &&
          context.fullGoals?.includes(goal.id) === false &&
          !context.drafts?.some((d) => d.goalId === goal.id),
        ...(review ? { review } : {}),
        priority,
        key: review ? `${review.kind}:${review.decisionId}` : `goal:${goal.id}`,
        evidence: JSON.stringify([
          goal.revision,
          saved,
          ...(basis ? [basis] : []),
        ]),
      });
    }
    return subjects;
  });
  // If a blocker serves multiple goals, give it one stable subject.
  return subjects.filter(
    (subject, index) =>
      subjects.findIndex(({ key }) => key === subject.key) === index,
  );
}
