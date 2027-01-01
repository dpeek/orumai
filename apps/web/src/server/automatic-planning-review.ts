import {
  deliveryFinding,
  draftProblems,
  type DeliveryReview,
} from "../backlog-review.ts";
import type { ReviewFinding } from "../decisions-contract.ts";
import { draftIssue } from "./decisions-store.ts";
import {
  requirementInspections,
  type Candidate,
} from "./requirement-inspections.ts";
import { initialWorkspace } from "./soup-scope.ts";

// Keep one proposal and one recent delivery per sampled goal. Compare against
// *all* accepted versions before trimming the examples sent to the runner.
// These rows are part of the original reservation and completion guard.
export type ReviewContext = {
  candidates: Candidate[];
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
  -- Older proposals archived every goal requirement as context. Only a
  -- proposal with an explicit selection can credit those selected versions.
  delivered AS MATERIALIZED (
    SELECT DISTINCT a.goal_id, json_extract(req.value,'$.text') AS requirement,
      json_extract(req.value,'$.version') AS version
    FROM approvals a, json_each(a.implementation, '$.reviewedRequirements') req
    WHERE json_type(a.implementation, '$.requirementIndices') = 'array'
      AND json_array_length(a.implementation, '$.requirementIndices') =
          json_array_length(a.implementation, '$.reviewedRequirements')
      AND EXISTS (SELECT 1 FROM decision_delivery_attempts x WHERE x.decision_id = a.id
      AND x.outcome IN ('branch-review','deployed'))
  ),
  ${requirementInspections("project_goals")},
  missing AS MATERIALIZED (
    SELECT c.* FROM criteria c
    LEFT JOIN delivered x ON x.goal_id = c.id AND x.requirement = c.value AND x.version = c.version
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
      outcome IS 'release-unconfirmed' DESC, at DESC, id) AS rank
    FROM latest_attempts
  )`;

export const reviewFields = `
  'candidates', json((SELECT json_group_array(json_object(
    'goalId', id, 'text', value, 'version', version, 'lastCommit', commit_sha, 'lastStatus', status))
    FROM (SELECT m.id, m.value, m.version, i.commit_sha,
        CASE WHEN json_extract(i.finding,'$.status') = 'supported'
          AND json_extract(i.finding,'$.check.result') IN ('failed','unavailable')
          THEN 'uncertain' ELSE json_extract(i.finding,'$.status') END AS status
      FROM missing m JOIN project_goals g ON g.id = m.id
      JOIN recent_deliveries d ON d.goal_id = m.id AND d.rank = 1
      LEFT JOIN inspected i ON i.id = m.id AND i.key = m.key AND i.rank = 1
      ORDER BY i.started_at, CASE json_extract(g.fields,'$.horizon') WHEN 'now' THEN 0 WHEN 'next' THEN 1 ELSE 2 END,
        m.id, m.key))),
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
  commit: string,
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
    // A completed inspection is distinct from delivery. Don't spend turns
    // re-reading the same code, including when a runtime check is still needed.
    const candidates =
      context.candidates?.filter((c) => c.goalId === goalId) ?? [];
    const reviewed = candidates.filter((c) => c.lastCommit === commit);
    const missing = delivery.missing.filter(
      (text) => !reviewed.some((c) => c.text === text),
    );
    const gap = deliveryFinding({ ...delivery, missing });
    // A clean delivery closes this review, not necessarily the whole goal.
    if (!gap) {
      if (!draft) topics.push({ priority: 3, basis: delivery });
      return topics;
    }
    const uncertain = delivery.outcome === "release-unconfirmed";
    // Rechecking previously supported code on a new commit shouldn't
    // crowd out forward planning on an active repository.
    const routine =
      !delivery.risk &&
      !delivery.failedCheck &&
      candidates.length > 0 &&
      candidates.every((c) => c.lastStatus === "supported");
    if (uncertain || !draft || draft.problem)
      topics.push({
        review: {
          kind: "evidence",
          decisionId: delivery.decisionId,
          taskId: delivery.taskId,
          title: delivery.title,
          detail: [
            gap.detail,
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
        priority: uncertain ? 0 : routine ? 3 : 2,
        basis: delivery,
      });
  } else if (!draft) topics.push({ priority: 3 });
  return topics;
}
