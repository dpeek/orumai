import type { D1Database } from "@cloudflare/workers-types";
import { taskRunnerScope } from "@orumai/core/cli-auth";
import { instanceOwnerId } from "../auth-contract.ts";
import {
  automaticPlanningPilot,
  planningLeaseMs,
  type AutomaticPlanningClaim,
  type AutomaticPlanningRequest,
  type Implementation,
  type Proposal,
} from "../decisions-contract.ts";
import {
  automaticEvidence,
  automaticSubjects,
  type AutomaticEvidence,
} from "./automatic-planning-context.ts";
import {
  automaticGoal,
  insertDecision,
  outstandingAutomaticDecision,
  ownsPlanningProject,
} from "./decisions-store.ts";
import { taskProposal } from "./planning-jobs.ts";
import {
  inspectionTargets,
  recordInspections,
} from "./requirement-inspections.ts";
import { initialWorkspace } from "./soup-scope.ts";
import { runnerQueueEligible } from "./tasks-store.ts";

// ?1 owner, ?2 project, ?3 runner token, ?4 current time.
const authorized = `EXISTS (
  SELECT 1 FROM cli_tokens token, json_each(token.scopes) scope
  WHERE token.owner_id = ?1 AND token.id = ?3 AND scope.value = '${taskRunnerScope}'
    AND (token.expires_at IS NULL OR token.expires_at > ?4)
) AND ${ownsPlanningProject("?2")}`;
// Planning evidence includes the latest run. A live lease renews it on every
// heartbeat, so wait for that work to finish before spending the daily turn.
const busyProject = `active_or_ready AS MATERIALIZED (
  SELECT 1 FROM workspace_tasks t JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id
  WHERE t.workspace_id = (${initialWorkspace}) AND t.project_id = ?2 AND ${runnerQueueEligible(true, "?4")}
  UNION ALL
  SELECT 1 FROM workspace_task_runs r JOIN workspace_tasks t
    ON t.workspace_id = r.workspace_id AND t.item_id = r.task_id
  WHERE r.workspace_id = (${initialWorkspace}) AND t.project_id = ?2 AND r.expires_at > ?4
  UNION ALL
  SELECT 1 FROM planning_jobs j WHERE j.project_id = ?2 AND j.decision_id IS NULL
    AND (j.status = 'queued' OR (j.status = 'active' AND j.lease_until > ?4))
  LIMIT 1
)`;
const idle = `NOT EXISTS (SELECT 1 FROM active_or_ready) AND NOT ${outstandingAutomaticDecision("?2")}`;
const available = `s.enabled = 1 AND s.project_id = ?2 AND ${authorized} AND ${idle}`;
const canStart = `${available} AND EXISTS (
  SELECT 1 FROM task_projects WHERE id = ?2 AND repository_url = ?5 AND base_branch = ?6
) AND EXISTS (SELECT 1 FROM planning_goals g WHERE g.project_id = ?2 AND ${automaticGoal})
AND NOT EXISTS (SELECT 1 FROM automatic_planning_turns WHERE project_id = ?2
  AND (day = ?7 OR (started_at > ?8 AND outcome IS NULL AND settings_revision = s.revision)))`;
// A null result applies to the entire snapshot. A declined proposal only
// settles its own subject. Other problems can still warrant a later turn.
const unevaluated = `NOT EXISTS (SELECT 1 FROM automatic_planning_turns t
  WHERE t.project_id = ?2 AND t.commit_sha = ?9 AND t.evidence = e.snapshot AND t.outcome = 'completed'
    AND t.subject_id IS NULL)`;
const declined = (subject: string, evidence: string) => `EXISTS (
  SELECT 1 FROM automatic_planning_turns previous
  JOIN planning_history h ON h.decision_id = previous.request_id AND h.action = 'decline'
  WHERE previous.project_id = ?2 AND previous.subject_id = ${subject}
    AND previous.subject_evidence = ${evidence}
)`;

async function eligibleSubjects(
  db: D1Database,
  projectId: string,
  evidence: AutomaticEvidence,
  commit: string,
) {
  const subjects = automaticSubjects(evidence, commit);
  if (!subjects.length) return [];
  const declinedRows = await db
    .prepare(
      `SELECT CAST(candidate.key AS INTEGER) AS idx FROM json_each(?1) candidate
      WHERE ${declined("json_extract(candidate.value,'$.key')", "json_extract(candidate.value,'$.evidence')")}`,
    )
    .bind(
      JSON.stringify(subjects.map(({ key, evidence }) => ({ key, evidence }))),
      projectId,
    )
    .all<{ idx: number }>();
  const skipped = new Set(declinedRows.results.map((r) => r.idx));
  const remaining = subjects.filter((_, index) => !skipped.has(index));
  const priority = Math.min(...remaining.map((s) => s.priority));
  return remaining.filter((s) => s.priority === priority);
}

type Check = Extract<AutomaticPlanningRequest, { action: "check" | "start" }>;

export async function checkAutomaticPlanning(
  db: D1Database,
  tokenId: string,
  { project }: Check,
) {
  if (!automaticPlanningPilot(project)) return false;
  const now = Date.now();
  return !!(await db
    .prepare(
      `WITH ${busyProject}
    SELECT 1 FROM automatic_planning_settings s WHERE ${canStart}`,
    )
    .bind(
      instanceOwnerId,
      project.id,
      tokenId,
      now,
      project.repositoryUrl,
      project.baseBranch,
      Math.floor(now / 86_400_000),
      now - planningLeaseMs,
    )
    .first());
}

export async function startAutomaticPlanning(
  db: D1Database,
  tokenId: string,
  { project, commit }: Extract<AutomaticPlanningRequest, { action: "start" }>,
): Promise<AutomaticPlanningClaim | null> {
  if (!automaticPlanningPilot(project)) return null;
  const now = Date.now();
  const args = [
    instanceOwnerId,
    project.id,
    tokenId,
    now,
    project.repositoryUrl,
    project.baseBranch,
    Math.floor(now / 86_400_000),
    now - planningLeaseMs,
    commit,
  ] as const;
  const snapshot = await db
    .prepare(
      `WITH ${busyProject}, ${automaticEvidence}
    SELECT e.snapshot, s.revision FROM automatic_planning_settings s CROSS JOIN evidence e
    WHERE ${canStart} AND ${unevaluated}`,
    )
    .bind(...args)
    .first<{ snapshot: string; revision: string }>();
  if (!snapshot) return null;
  const evidence: AutomaticEvidence = JSON.parse(snapshot.snapshot);
  const subjects = await eligibleSubjects(db, project.id, evidence, commit);
  if (!subjects.length) return null;
  const targets = inspectionTargets(evidence, subjects, commit);
  const started = Date.now();
  const requestId = crypto.randomUUID();
  const leaseId = crypto.randomUUID();
  const reserved = await db
    .prepare(
      `WITH ${busyProject}, ${automaticEvidence}
    INSERT INTO automatic_planning_turns (request_id, lease_id, project_id, day, started_at, token_id,
      repository_url, base_branch, commit_sha, evidence, settings_revision, inspections)
    SELECT ?12, ?13, ?2, ?7, ?4, ?3, ?5, ?6, ?9, e.snapshot, s.revision, ?14
    FROM automatic_planning_settings s CROSS JOIN evidence e
    WHERE ${canStart} AND ${unevaluated} AND e.snapshot = ?10 AND s.revision = ?11
    ON CONFLICT(project_id, day) DO NOTHING RETURNING 1`,
    )
    .bind(
      instanceOwnerId,
      project.id,
      tokenId,
      started,
      project.repositoryUrl,
      project.baseBranch,
      Math.floor(started / 86_400_000),
      started - planningLeaseMs,
      commit,
      snapshot.snapshot,
      snapshot.revision,
      requestId,
      leaseId,
      targets.length ? JSON.stringify(targets) : null,
    )
    .first();
  return reserved
    ? {
        requestId,
        leaseId,
        commit,
        project: { ...project, ...evidence.project },
        goals: evidence.goals,
        directions: evidence.directions,
        tasks: evidence.tasks,
        ...(targets.length ? { inspectionTargets: targets } : {}),
        subjects: subjects.map(({ goalId, taskId, review, canDraft }) => ({
          goalId,
          taskId,
          ...(canDraft && { canDraft }),
          ...(review ? { review } : {}),
        })),
      }
    : null;
}

export async function finishAutomaticPlanning(
  db: D1Database,
  tokenId: string,
  input: Extract<AutomaticPlanningRequest, { action: "finish" | "failed" }>,
) {
  const { requestId, leaseId } = input;
  const turn = await db
    .prepare(
      `SELECT project_id AS projectId, evidence, inspections, commit_sha AS "commit", outcome, subject_id AS subjectId,
      repository_url AS repositoryUrl, base_branch AS baseBranch
    FROM automatic_planning_turns WHERE request_id = ? AND lease_id = ? AND token_id = ?`,
    )
    .bind(requestId, leaseId, tokenId)
    .first<{
      projectId: string;
      evidence: string;
      commit: string;
      outcome: string | null;
      subjectId: string | null;
      repositoryUrl: string;
      baseBranch: string;
      inspections: string | null;
    }>();
  if (!turn || (input.action === "finish" && turn.commit !== input.commit))
    return false;
  const now = Date.now();
  const args = [
    instanceOwnerId,
    turn.projectId,
    tokenId,
    now,
    requestId,
    leaseId,
  ] as const;
  const identity =
    "turn.request_id = ?5 AND turn.lease_id = ?6 AND turn.token_id = ?3 AND turn.project_id = ?2";
  const leased = `${identity} AND turn.outcome IS NULL AND turn.started_at > ?7`;
  if (input.action === "failed") {
    const [, result] = await db.batch([
      db
        .prepare(
          `UPDATE automatic_planning_turns AS turn SET outcome = 'failed'
        WHERE ${leased} AND ${authorized}`,
        )
        .bind(...args, now - planningLeaseMs),
      db
        .prepare(
          `SELECT 1 FROM automatic_planning_turns turn
        WHERE ${identity} AND turn.outcome = 'failed' AND ${authorized}`,
        )
        .bind(...args),
    ]);
    return !!result!.results.length;
  }

  const evidence: AutomaticEvidence = JSON.parse(turn.evidence);
  if (
    input.inspections?.some((r) => r.check) &&
    (!automaticPlanningPilot(turn) || turn.baseBranch !== "main")
  )
    return false;
  const inspections = recordInspections(turn.inspections, input, evidence);
  if (inspections === false) return false;
  const draft = input.proposal ?? input.implementation ?? input.noTask;
  const subject =
    draft &&
    (turn.outcome === "completed"
      ? automaticSubjects(evidence, turn.commit).filter(
          (s) => s.key === turn.subjectId,
        )
      : await eligibleSubjects(db, turn.projectId, evidence, turn.commit)
    ).find((s) => s.goalId === draft.goalId && s.taskId === draft.taskId);
  if (draft && !subject) return false;
  const goal = evidence.goals.find((g) => g.id === subject?.goalId);
  let proposal: Proposal | null = null;
  let implementation: Implementation | undefined;
  let note: string | undefined;
  if (input.implementation && subject && goal) {
    if (!subject.canDraft || !evidence.directionVersions) return false;
    const { goalId, taskId, ...work } = input.implementation;
    if (taskId !== null) return false;
    const offer = taskProposal(
      work,
      {
        directions: evidence.directionVersions
          .filter((d) => d.goalId === goalId)
          .map(({ id, revision }) => ({ id, revision })),
        tasks: evidence.tasks
          .filter((t) => t.status !== "canceled" && t.status !== "completed")
          .map(({ id, title, revision }) => ({ id, title, revision })),
        reviewedRequirements: goal.requirementVersions,
      },
      {
        goalRevision: goal.revision,
        repositoryUrl: turn.repositoryUrl,
        baseBranch: turn.baseBranch,
      },
    );
    if (!offer) return false;
    ({ proposal, implementation } = offer);
  } else if (input.noTask && subject && goal) {
    const { reason, summary } = input.noTask;
    note = JSON.stringify({ noTask: { reason, summary, commit: turn.commit } });
  } else if (input.proposal && subject && goal) {
    const task = evidence.tasks.find((t) => t.id === subject.taskId);
    const direction = evidence.directions.find((d) => d.goalId === goal.id);
    const { question, rationale, options, recommended } = input.proposal;
    proposal = {
      question,
      rationale,
      options,
      recommended,
      sources: [
        `Goal · ${goal.title}`,
        ...(task ? [`Task · ${task.title}`] : []),
        ...(task?.latestRun?.outcome
          ? [`Latest run · ${task.latestRun.outcome}`]
          : []),
        ...(task?.prerequisites
          .filter((t) => t.status !== "completed")
          .slice(0, 2)
          .map((t) => `Prerequisite · ${t.title} (${t.status})`) ?? []),
        ...(subject.review && subject.review.kind !== "blocker"
          ? [
              `${subject.review.kind === "stale" ? "Stale proposal" : "Delivery evidence"} · ${subject.review.title}`
                .slice(0, 300)
                .trimEnd(),
            ]
          : []),
        ...(direction
          ? [`Saved direction · ${direction.question}`.slice(0, 300).trimEnd()]
          : []),
        `Published base · ${turn.commit}`,
      ],
    };
  }
  const writes = [
    db
      .prepare(
        `WITH ${busyProject}, ${automaticEvidence},
      eligible_settings AS MATERIALIZED (
        SELECT s.revision FROM automatic_planning_settings s WHERE ${available}
      )
      UPDATE automatic_planning_turns AS turn SET outcome = 'completed', subject_id = ?8, subject_evidence = ?9, inspections = ?10
      WHERE ${leased} AND NOT ${declined("?8", "?9")}
        AND turn.settings_revision = (SELECT revision FROM eligible_settings)
        AND EXISTS (SELECT 1 FROM task_projects p WHERE p.id = ?2
          AND p.repository_url = turn.repository_url AND p.base_branch = turn.base_branch)
        AND turn.evidence = (SELECT snapshot FROM evidence)`,
      )
      .bind(
        ...args,
        now - planningLeaseMs,
        subject?.key ?? null,
        subject?.evidence ?? null,
        inspections,
      ),
  ];
  if (proposal && subject)
    writes.push(
      insertDecision(db, requestId, proposal, now, {
        goalId: subject.goalId,
        commit: turn.commit,
        ...(implementation && { implementation }),
      }),
    );
  // Reuse the same revision-scoped Plan note as a manual check. This row
  // is already complete, so it cannot claim a second turn or start work.
  if (note && goal)
    writes.push(
      db
        .prepare(
          `INSERT INTO planning_jobs (request_id, project_id, goal_id, created_at, status,
           repository_url, base_branch, goal_revision, implementation, proposal_context)
         SELECT request_id, project_id, ?2, ?3, 'completed', repository_url, base_branch, ?4, 1, ?5
         FROM automatic_planning_turns WHERE request_id = ?1 AND changes() = 1`,
        )
        .bind(requestId, goal.id, now, goal.revision, note),
    );
  writes.push(
    db
      .prepare(
        `SELECT 1 FROM automatic_planning_turns turn WHERE ${identity} AND ${authorized}
    AND turn.outcome = 'completed' AND turn.subject_id IS ?7 AND turn.inspections IS ?10
    AND (?7 IS NULL OR EXISTS (SELECT 1 FROM decisions d WHERE d.id = ?5
      AND d.goal_id = ?8 AND d.proposal = ?9 AND d.implementation IS ?11)
      OR EXISTS (SELECT 1 FROM planning_jobs j WHERE j.request_id = ?5
        AND j.goal_id = ?8 AND j.proposal_context = ?12))`,
      )
      .bind(
        ...args,
        subject?.key ?? null,
        subject?.goalId ?? null,
        proposal ? JSON.stringify(proposal) : null,
        inspections,
        implementation ? JSON.stringify(implementation) : null,
        note ?? null,
      ),
  );
  const result = await db.batch(writes);
  return !!result.at(-1)!.results.length;
}
