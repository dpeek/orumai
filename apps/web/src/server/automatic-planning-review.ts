import {
  deliveryFinding,
  draftProblems,
  type DeliveryReview,
} from "../backlog-review.ts";
import type { ReviewFinding } from "../decisions-contract.ts";
import { draftIssue } from "./decisions-store.ts";
import { initialWorkspace } from "./soup-scope.ts";

// Keep one proposal and one recent delivery per sampled goal. Compare against
// *all* accepted versions before trimming the examples sent to the runner.
// These rows are part of the original reservation and completion guard.
export type ReviewContext = {
  drafts: {
    goalId: string;
    decisionId: string;
    revision: string;
    title: string;
    scope: string;
    problem: keyof typeof draftProblems | null;
  }[];
  deliveries: (DeliveryReview & {
    goalId: string;
    taskId: string;
    runId: string | null;
    attempt: string | null;
    scope: string;
    summary: string | null;
    checks: string[];
    commit: string | null;
  })[];
  unconfirmed: { taskId: string; runId: string }[];
  failures: { taskId: string; kind: string }[];
};

export const reviewTables = `
  drafts AS MATERIALIZED (
    SELECT d.id, d.goal_id, d.revision, d.created_at, d.implementation,
      CASE WHEN d.status = 'open' OR d.deferred_until <= ?4
        THEN ${draftIssue("p.repository_url", "p.base_branch")} END AS problem
    FROM project_goals g JOIN decisions d ON d.goal_id = g.id
    JOIN task_projects p ON p.id = g.project_id
    WHERE d.implementation IS NOT NULL AND d.status IN ('open','deferred')
  ),
  approvals AS MATERIALIZED (
    SELECT d.id, d.goal_id, d.implementation, d.created_at, d.updated_at,
      a.task_id, t.status
    FROM project_goals g JOIN decisions d ON d.goal_id = g.id
    JOIN task_approvals a ON a.decision_id = d.id AND a.project_id = g.project_id
    LEFT JOIN workspace_tasks t ON t.workspace_id = (${initialWorkspace})
      AND t.item_id = a.task_id AND t.project_id = g.project_id
  ),
  pending AS MATERIALIZED (
    SELECT *, row_number() OVER (PARTITION BY goal_id
      ORDER BY problem IS NULL DESC, created_at DESC, id) AS rank
    FROM drafts d WHERE d.problem IS NULL OR NOT EXISTS (
      SELECT 1 FROM approvals a WHERE a.goal_id = d.goal_id AND a.created_at > d.created_at)
  ),
  delivered AS MATERIALIZED (
    SELECT DISTINCT a.goal_id, json_extract(req.value,'$.text') AS requirement,
      json_extract(req.value,'$.version') AS version
    FROM approvals a, json_each(a.implementation, '$.reviewedRequirements') req
    WHERE EXISTS (SELECT 1 FROM decision_delivery_attempts x WHERE x.decision_id = a.id
      AND x.outcome IN ('branch-review','deployed'))
  ),
  missing AS MATERIALIZED (
    SELECT g.id, req.key, req.value FROM project_goals g, json_each(g.fields,'$.requirements') req
    LEFT JOIN delivered x ON x.goal_id = g.id AND x.requirement = req.value
      AND x.version = coalesce((SELECT json_extract(v.value,'$.version')
        FROM json_each(g.fields,'$.requirementVersions') v WHERE json_extract(v.value,'$.text') = req.value), g.id)
    WHERE x.goal_id IS NULL
  ),
  latest_attempts AS MATERIALIZED (
    SELECT a.*, x.run_id, x.attempt, x.outcome, x.evidence,
      coalesce(x.started_at, a.updated_at) AS at,
      (SELECT json_extract(value,'$.name') FROM json_each(x.evidence,'$.checks')
        WHERE json_extract(value,'$.result') = 'failed' LIMIT 1) AS failed_check,
      (SELECT substr(value,1,300) FROM json_each(x.evidence,'$.unresolvedRisks') WHERE trim(value) <> '' LIMIT 1) AS risk
    FROM approvals a LEFT JOIN decision_delivery_attempts x ON x.rowid = (
      SELECT rowid FROM decision_delivery_attempts WHERE decision_id = a.id
      ORDER BY started_at DESC, run_id DESC, attempt DESC LIMIT 1)
    WHERE a.status = 'completed' OR x.outcome IN ('branch-review','deployed','release-unconfirmed')
  ),
  recent_deliveries AS MATERIALIZED (
    SELECT *, row_number() OVER (PARTITION BY goal_id ORDER BY
      outcome IS 'release-unconfirmed' DESC, (failed_check IS NOT NULL OR risk IS NOT NULL) DESC, at DESC, id) AS rank
    FROM latest_attempts
  )`;

export const reviewFields = `
  'drafts', json((SELECT json_group_array(json_object(
    'goalId', goal_id, 'decisionId', id, 'revision', revision, 'problem', problem,
    'title', json_extract(implementation, '$.title'), 'scope', substr(json_extract(implementation, '$.scope'),1,500)))
    FROM (SELECT * FROM pending WHERE rank = 1 ORDER BY goal_id))),
  'deliveries', json((SELECT json_group_array(json_object(
    'goalId', goal_id, 'decisionId', id, 'taskId', task_id,
    'title', json_extract(implementation, '$.title'), 'scope', substr(json_extract(implementation,'$.scope'),1,500),
    'runId', run_id, 'attempt', attempt, 'outcome', outcome,
    'commit', json_extract(evidence,'$.resultCommit'),
    'summary', substr(json_extract(evidence,'$.summary'),1,500),
    'failedCheck', failed_check,
    'checks', json((SELECT json_group_array(name) FROM (
      SELECT json_extract(value,'$.name') AS name FROM json_each(evidence,'$.checks')
      WHERE json_extract(value,'$.result') = 'passed' LIMIT 3))),
    'risk', risk,
    'missing', json((SELECT json_group_array(value) FROM (
      SELECT value FROM missing WHERE missing.id = recent.goal_id ORDER BY key)))
  )) FROM (SELECT * FROM recent_deliveries WHERE rank = 1 ORDER BY goal_id) recent)),
  'unconfirmed', json((SELECT json_group_array(json_object('taskId', task_id, 'runId', run_id))
    FROM (SELECT task_id, run_id FROM latest_attempts WHERE outcome = 'release-unconfirmed'
      AND task_id IN (SELECT id FROM sampled_tasks) ORDER BY task_id))),
  'failures', json((SELECT json_group_array(json_object('taskId', task_id, 'kind', kind)) FROM (
    SELECT f.task_id, f.kind FROM sampled_tasks t JOIN task_holds h ON h.id = t.id
    JOIN task_approvals a ON a.task_id = t.id AND a.project_id = ?2
    JOIN task_claim_failures f ON f.account_id = ?1 AND f.task_id = t.id AND f.revision = t.revision
    WHERE t.status = 'not-started' AND h.hold IS NULL AND (f.kind = 'depth' OR f.attempts >= 3) ORDER BY t.id
  )))`;

// A current proposal already asks for review. A deferred one should stay quiet.
// Distinct issues can share a goal. Keep them separate through decline filtering.
type Topic = { review?: ReviewFinding; priority: number; basis?: object };
export function goalReviews(
  context: Partial<ReviewContext>,
  goalId: string,
): Topic[] {
  const topics: Topic[] = [];
  const draft = context.drafts?.find((d) => d.goalId === goalId);
  if (draft?.problem)
    topics.push({
      review: {
        kind: "stale",
        decisionId: draft.decisionId,
        title: draft.title,
        detail: [draftProblems[draft.problem], draft.scope].join(" "),
      },
      priority: 1,
      basis: draft,
    });
  const delivery = context.deliveries?.find((d) => d.goalId === goalId);
  if (delivery) {
    const gap = deliveryFinding(delivery);
    const uncertain = delivery.outcome === "release-unconfirmed";
    if (uncertain || !draft || (gap && draft.problem))
      topics.push({
        review: {
          kind: "evidence",
          decisionId: delivery.decisionId,
          taskId: delivery.taskId,
          title: delivery.title,
          detail: [
            gap?.detail,
            delivery.outcome ??
              "Completed without a recorded delivery outcome.",
            delivery.commit,
            delivery.scope,
            delivery.summary,
            delivery.checks.length &&
              `Passed checks · ${delivery.checks.join(" · ")}`,
          ]
            .filter(Boolean)
            .join("\n"),
        },
        priority: uncertain ? 0 : gap ? 2 : 3,
        basis: delivery,
      });
  } else if (!draft) topics.push({ priority: 3 });
  return topics;
}
