import type { D1Database } from "@cloudflare/workers-types";
import {
  DeliveryDetails,
  taskRunLeaseMs,
  type DeliveryAttempt,
  type TaskComplexity,
  type TaskDeployment,
  type TaskRunClaim,
  type TaskRunClaimReceipt,
  type TaskApprovalCheck,
  type TaskRunLease,
  type TaskRunOutcome,
  type TaskRunUpdate,
  type TaskRunUpdateReceipt,
} from "../task-run-contract.ts";
import { previewDetails } from "../task-run-preview.ts";
import { Schema } from "effect";
import type { WorkspaceActor } from "../tasks-contract.ts";
import type { McpDiagnostic } from "../mcp-diagnostic.ts";
import { ownerId } from "./auth.ts";
import { initialWorkspace } from "./soup-scope.ts";
import { runnerProject } from "./task-projects-store.ts";
import {
  runnerApprovalEligible,
  taskApprovalMatches,
} from "./task-authorization.ts";
import { claimed } from "./items-store.ts";
import {
  incrementTaskVersion,
  runnerReadyTag,
  runnerTaskIsUnblocked,
} from "./tasks-store.ts";

const matchingRun = `account_id = ?1 AND task_id = ?2 AND id = ?3
  AND EXISTS (SELECT 1 FROM workspace_task_runs r
    WHERE r.workspace_id = (${initialWorkspace}) AND r.task_id = ?2
      AND r.id = ?3 AND r.runner_account_id = ?1)`;

// Every write is tied to an approved task's current claim. A finished attempt
// is immutable, including when the runner retries a report after a lost reply.
function writeDeliveryEvidence(
  db: D1Database,
  target: readonly [account: string, taskId: string, runId: string],
  attempt: DeliveryAttempt["attempt"],
  now: number,
  evidence: DeliveryDetails,
  outcome: DeliveryAttempt["outcome"],
  condition: string,
  ...bindings: (string | number)[]
) {
  return db
    .prepare(
      `INSERT INTO decision_delivery_attempts
      (decision_id, run_id, attempt, started_at, finished_at, outcome, evidence)
    SELECT a.decision_id, r.id, ?4, CASE WHEN ?4 = 'implementation' THEN r.started_at ELSE ?5 END,
      CASE WHEN ?6 IS NOT NULL THEN ?5 END, ?6, ?7
    FROM (SELECT * FROM task_runs WHERE ${matchingRun} AND (${condition})) r
    JOIN task_approvals a ON a.actor_id = r.account_id AND a.task_id = r.task_id
    JOIN decisions d ON d.id = a.decision_id
    JOIN planning_goals g ON g.id = d.goal_id AND g.project_id = a.project_id
    WHERE true
    ON CONFLICT (decision_id, run_id, attempt) DO UPDATE SET
      finished_at = excluded.finished_at, outcome = excluded.outcome,
      evidence = json_patch(decision_delivery_attempts.evidence, excluded.evidence)
    WHERE decision_delivery_attempts.finished_at IS NULL`,
    )
    .bind(
      ...target,
      attempt,
      now,
      outcome,
      JSON.stringify(evidence),
      ...bindings,
    );
}

// Run immediately after the immutable delivery write. Its changes() guard
// prevents duplicate questions on a lost response. An edited task, stale
// repository target or parked goal must not ask for a production change.
function productionReview(
  db: D1Database,
  target: readonly [string, string, string],
  revision: string,
  now: number,
  held: boolean,
) {
  return db
    .prepare(
      `INSERT INTO decisions (id, goal_id, revision, proposal, status, created_at, updated_at, commit_sha)
     SELECT ?4, g.id, ?5, json_object(
       'productionReview', d.id,
       'question', 'Proceed with a manual production change for “' || substr(json_extract(d.implementation, '$.title'), 1, 100) || '”?',
       'rationale', CASE WHEN ?8 THEN 'The release was held before applying any changes. '
                        ELSE 'The preparation shipped. ' END ||
         coalesce(json_extract(d.implementation, '$.productionChange'), 'Review the pending storage removal in the candidate commit.') ||
         ' Saving this direction leaves production unchanged. The operator must verify the change and approve the exact release separately.',
       'options', json_array('Proceed to manual review and cutover after the required checks.', 'Keep the production change on hold.'),
       'recommended', 1,
       'sources', json_array('Approved task · ' || ?2, 'Delivery · ' || ?3,
         'Commit · ' || coalesce(json_extract(x.evidence, '$.resultCommit'), json_extract(x.evidence, '$.candidateCommit'), 'unavailable'))
     ), 'open', ?6, ?6, coalesce(json_extract(x.evidence, '$.resultCommit'), json_extract(x.evidence, '$.candidateCommit'))
     FROM task_approvals a
     JOIN decisions d ON d.id = a.decision_id AND d.status = 'answered'
     JOIN planning_goals g ON g.id = d.goal_id AND g.project_id = a.project_id
     JOIN task_projects p ON p.id = a.project_id AND p.repository_url = a.repository_url AND p.base_branch = a.base_branch
     JOIN decision_delivery_attempts x ON x.decision_id = d.id AND x.run_id = ?3 AND x.finished_at = ?6
     JOIN items i ON i.account_id = ?1 AND i.id = ?2 AND i.revision = ?7
     WHERE changes() = 1 AND a.actor_id = ?1 AND a.task_id = ?2 AND a.release_mode = 'deploy'
       AND coalesce(json_extract(g.fields, '$.state'), 'active') = 'active'
       AND EXISTS (SELECT 1 FROM json_each(g.fields, '$.taskIds') WHERE value = ?2)
       AND ((?8 AND x.outcome = 'failed' AND json_extract(x.evidence, '$.approvalRequired') = 1)
         OR (NOT ?8 AND x.outcome = 'deployed' AND json_extract(d.implementation, '$.productionChange') IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM decisions previous WHERE previous.goal_id = g.id
         AND json_extract(previous.proposal, '$.productionReview') = d.id)
     LIMIT 1`,
    )
    .bind(
      ...target,
      crypto.randomUUID(),
      crypto.randomUUID(),
      now,
      revision,
      Number(held),
    );
}

export const latestTaskDeployment = (db: D1Database, account: string) =>
  db
    .prepare(
      `SELECT r.id, r.finished_at AS finishedAt, i.title
       FROM workspace_task_runs r JOIN workspace_items i
         ON i.workspace_id = r.workspace_id AND i.id = r.task_id
       WHERE r.workspace_id = (${initialWorkspace}) AND r.runner_account_id = ?1 AND r.outcome = 'deployed'
         AND r.finished_at IS NOT NULL
       ORDER BY r.finished_at DESC, r.id DESC LIMIT 1`,
    )
    .bind(account)
    .first<TaskDeployment>();

export const activeTaskRunLeases = async (
  db: D1Database,
  account: string,
  now: number,
) => {
  const { results } = await db
    .prepare(
      `SELECT task_id AS taskId, id AS runId, expires_at AS expiresAt
       FROM workspace_task_runs WHERE workspace_id = (${initialWorkspace})
         AND runner_account_id = ?1 AND expires_at > ?2`,
    )
    .bind(account, now)
    .all<TaskRunLease>();
  return results;
};

// Record only exceptions for a still-unclaimed revision. A lost race returns
// a null receipt and never creates a blocker. The next scan can skip this
// candidate while other tasks proceed, without granting any new authority.
export async function recordClaimFailure(
  db: D1Database,
  { accountId, kind }: WorkspaceActor,
  input: typeof TaskRunClaim.Type,
  failure: McpDiagnostic,
  now: number,
) {
  if (kind !== "oru" || accountId !== ownerId || !input.projectId) return;
  const delay = { depth: 300_000, temporary: 30_000, unknown: 60_000 }[
    failure.kind
  ];
  await db
    .prepare(
      `INSERT INTO task_claim_failures (account_id, task_id, revision, reference, kind, attempts, at, retry_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 1, ?6, ?7
     FROM tasks t JOIN items i ON i.account_id = t.account_id AND i.id = t.item_id
     WHERE t.account_id = ?1 AND t.item_id = ?2 AND i.revision = ?3
       AND t.project_id = ?8 AND t.status = 'not-started'
       AND (t.assignee = 'oru' OR ${runnerReadyTag("?2")})
     ON CONFLICT (account_id, task_id) DO UPDATE SET
       revision = excluded.revision, reference = excluded.reference, kind = excluded.kind,
       attempts = CASE WHEN revision = excluded.revision THEN attempts + 1 ELSE 1 END,
       at = excluded.at, retry_at = excluded.retry_at
     WHERE reference <> excluded.reference AND at <= excluded.at`,
    )
    .bind(
      accountId,
      input.taskId,
      input.revision,
      failure.reference,
      failure.kind,
      now,
      now + delay,
      input.projectId,
    )
    .run();
}

export const claimTaskRunWithApproval = async (
  db: D1Database,
  { accountId: account, kind }: WorkspaceActor,
  {
    taskId,
    revision,
    runId,
    projectId = null,
    source = "ready-tag",
    repository,
    approvalProtocol,
  }: typeof TaskRunClaim.Type,
  now: number,
): Promise<typeof TaskRunClaimReceipt.Type> => {
  if (kind !== "oru" || account !== ownerId || projectId === null)
    return { revision: null };
  const claimRevision = crypto.randomUUID();
  const supportsApprovals = approvalProtocol === 1 && !!repository;
  // Persist the request revision for exact retries and for failure handoff.
  const assignmentRequestRevision = source === "assignment" ? revision : null;
  const [, , , , run] = await db.batch<{
    revision: string;
    approvedRelease: "review" | "deploy" | null;
    complexity: TaskComplexity | null;
  }>([
    // Resolve eligibility for this one task independently of the outer UPDATE.
    // Nesting the approval and dependency checks under the write exceeds D1's
    // expression depth limit. Keep the revision check and mutation atomic.
    db
      .prepare(
        `WITH eligible AS MATERIALIZED (
           SELECT 1 FROM tasks t
           JOIN items i ON i.account_id = t.account_id AND i.id = t.item_id
           JOIN workspace_tasks w ON w.workspace_id = (${initialWorkspace}) AND w.item_id = t.item_id
           JOIN workspace_items wi ON wi.workspace_id = w.workspace_id AND wi.id = w.item_id
           WHERE t.account_id = ?1 AND t.item_id = ?2 AND t.status = 'not-started'
             AND t.project_id = ?8 AND (?7 IS NULL OR t.assignee = 'oru')
             AND wi.revision = ?3 AND w.status = t.status
             AND wi.title = i.title AND w.description = t.description
             AND w.project_id = t.project_id AND w.assignee IS t.assignee
             AND ${runnerProject("?8", "?9 IS NULL OR (authorized.repository_url = ?9 AND authorized.base_branch = ?10)")}
             AND ${runnerApprovalEligible(supportsApprovals, "?3")}
             AND ${runnerTaskIsUnblocked}
         )
       UPDATE items SET revision = ?4, updated_at = ?5
       WHERE account_id = ?1 AND id = ?2 AND revision = ?3 AND kind = 'task'
         AND EXISTS (SELECT 1 FROM eligible)
         AND (?7 IS NOT NULL OR ${runnerReadyTag("?2")})
         AND NOT EXISTS (SELECT 1 FROM task_runs
           WHERE account_id = ?1 AND task_id = ?2 AND id = ?6)`,
      )
      .bind(
        account,
        taskId,
        revision,
        claimRevision,
        now,
        runId,
        assignmentRequestRevision,
        projectId,
        repository?.url ?? null,
        repository?.baseBranch ?? null,
      ),
    db
      .prepare(
        `UPDATE tasks SET status = 'in-progress'
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
      )
      .bind(account, taskId, claimRevision),
    db
      .prepare(
        `INSERT INTO task_runs (
         account_id, task_id, id, claim_revision, assignment_request_revision,
         phase, started_at, updated_at, expires_at
       ) SELECT ?1, ?2, ?4, ?3, ?7, 'setup', ?5, ?5, ?6 WHERE ${claimed}
       ON CONFLICT (account_id, task_id) DO UPDATE SET
         id = excluded.id, claim_revision = excluded.claim_revision,
         assignment_request_revision = excluded.assignment_request_revision,
         phase = excluded.phase,
         started_at = excluded.started_at, updated_at = excluded.updated_at,
         expires_at = excluded.expires_at, finished_at = NULL, outcome = NULL,
         summary = NULL, reason = NULL, deployment_url = NULL`,
      )
      .bind(
        account,
        taskId,
        claimRevision,
        runId,
        now,
        now + taskRunLeaseMs,
        assignmentRequestRevision,
      ),
    incrementTaskVersion(db, "changes() = 1").bind(account),
    db
      .prepare(
        `SELECT r.claim_revision AS revision, a.release_mode AS approvedRelease,
         json_extract(d.implementation, '$.complexity') AS complexity
       FROM task_runs r JOIN items i ON i.account_id = r.account_id AND i.id = r.task_id
       JOIN tasks t ON t.account_id = r.account_id AND t.item_id = r.task_id
       LEFT JOIN task_approvals a ON a.task_id = r.task_id AND a.actor_id = r.account_id
       LEFT JOIN decisions d ON d.id = a.decision_id
       WHERE r.account_id = ?1 AND r.task_id = ?2 AND r.id = ?3
         AND t.project_id = ?5
         AND ${runnerProject("?5", "?6 IS NULL OR (authorized.repository_url = ?6 AND authorized.base_branch = ?7)")}
         AND i.revision = r.claim_revision AND r.phase = 'setup'
         AND ${runnerApprovalEligible(supportsApprovals, "?8", `r.expires_at > ?9 AND ${runnerTaskIsUnblocked}`)}
         AND r.assignment_request_revision IS ?4`,
      )
      .bind(
        account,
        taskId,
        runId,
        assignmentRequestRevision,
        projectId,
        repository?.url ?? null,
        repository?.baseBranch ?? null,
        ...(supportsApprovals ? [revision, now] : []),
      ),
    db
      .prepare(
        `DELETE FROM task_claim_failures WHERE account_id = ?1 AND task_id = ?2
        AND revision = ?3 AND EXISTS (SELECT 1 FROM task_runs r
          WHERE r.account_id = ?1 AND r.task_id = ?2 AND r.id = ?4 AND r.claim_revision = ?5)`,
      )
      .bind(account, taskId, revision, runId, claimRevision),
    db
      .prepare(
        `UPDATE decision_delivery_attempts SET finished_at = ?5, outcome = 'interrupted'
      WHERE run_id <> ?3 AND finished_at IS NULL AND decision_id = (
        SELECT decision_id FROM task_approvals WHERE task_id = ?2 AND actor_id = ?1
      ) AND EXISTS (SELECT 1 FROM task_runs WHERE ${matchingRun} AND claim_revision = ?4)`,
      )
      .bind(account, taskId, runId, claimRevision, now),
    writeDeliveryEvidence(
      db,
      [account, taskId, runId],
      "implementation",
      now,
      {},
      null,
      "claim_revision = ?8",
      claimRevision,
    ),
  ]);
  const receipt = run!.results[0];
  return {
    revision: receipt?.revision ?? null,
    ...(receipt?.approvedRelease && {
      approvedRelease: receipt.approvedRelease,
    }),
    ...(receipt?.complexity && { complexity: receipt.complexity }),
  };
};

export const claimTaskRun = async (
  ...args: Parameters<typeof claimTaskRunWithApproval>
) => (await claimTaskRunWithApproval(...args)).revision;

// Revalidate the live lease and the owner's approval immediately before
// publishing or deploying. Only a claim can advance the approved revision.
export const checkTaskApproval = async (
  db: D1Database,
  { accountId, kind }: WorkspaceActor,
  { taskId, runId, revision, releaseMode }: TaskApprovalCheck,
  now: number,
) => {
  if (kind !== "oru" || accountId !== ownerId) return false;
  return !!(await db
    .prepare(
      `SELECT 1 FROM task_runs r
      JOIN tasks t ON t.account_id = r.account_id AND t.item_id = r.task_id
      JOIN items i ON i.account_id = t.account_id AND i.id = t.item_id
      JOIN task_approvals approval ON approval.task_id = t.item_id
      JOIN workspace_tasks w ON w.workspace_id = (${initialWorkspace}) AND w.item_id = t.item_id
      JOIN workspace_items wi ON wi.workspace_id = w.workspace_id AND wi.id = w.item_id
      WHERE r.account_id = ?1 AND r.task_id = ?2 AND r.id = ?3 AND r.claim_revision = ?4
        AND i.revision = ?4 AND wi.revision = ?4 AND t.status = 'in-progress'
        AND w.status = t.status AND w.project_id = t.project_id AND w.assignee = t.assignee
        AND wi.title = i.title AND w.description = t.description
        AND r.expires_at > ?5 AND approval.release_mode = ?6
        AND (r.assignment_request_revision IS NULL OR r.assignment_request_revision = approval.task_revision)
        AND ${taskApprovalMatches} AND ${runnerTaskIsUnblocked}`,
    )
    .bind(accountId, taskId, runId, revision, now, releaseMode)
    .first());
};

const previousPhase = {
  implementation: ["setup", "checks", "waiting-to-publish"],
  "waiting-to-publish": ["implementation"],
  checks: ["implementation", null],
  deployment: ["implementation", "checks"],
} as const;
const outcomePhase = {
  "setup-failed": "setup",
  "implementation-failed": "implementation",
  "publish-failed": "waiting-to-publish",
  "checks-failed": "checks",
  "deployment-failed": "deployment",
  deployed: "deployment",
  "project-deployed": "deployment",
  published: "implementation",
} satisfies Record<typeof TaskRunOutcome.Type, string>;

export const updateTaskRun = async (
  db: D1Database,
  { accountId: account, kind }: WorkspaceActor,
  taskId: string,
  runId: string,
  update: TaskRunUpdate,
  now: number,
): Promise<typeof TaskRunUpdateReceipt.Type & { lease?: TaskRunLease }> => {
  if (kind !== "oru" || account !== ownerId) return { status: "stale" };
  const match = matchingRun;
  const target = [account, taskId, runId] as const;
  if (update.phase === "delivery-evidence") {
    const written = await writeDeliveryEvidence(
      db,
      target,
      update.attempt,
      now,
      update.evidence,
      update.outcome ?? null,
      "phase <> 'finished'",
    ).run();
    return { status: written.meta.changes ? "updated" : "stale" };
  }
  const taskIsCompleted = `EXISTS (SELECT 1 FROM tasks
    WHERE account_id = ?1 AND item_id = ?2 AND status = 'completed')`;
  if (update.phase !== "finished") {
    const phase =
      update.phase === "heartbeat" ? update.activePhase : update.phase;
    const [from, alsoFrom, thirdFrom] =
      update.phase === "heartbeat" ? [] : previousPhase[update.phase];
    const deployment =
      update.phase === "heartbeat" && phase === "deployment" ? update : null;
    const eligible = `${match} AND phase IN (?4, ?5, ?6, ?7)`;
    const values = [
      account,
      taskId,
      runId,
      phase,
      from ?? null,
      alsoFrom ?? null,
      thirdFrom ?? null,
      "summary" in update ? (update.summary ?? null) : null,
      deployment?.deploymentUrl ?? null,
      deployment?.reason ?? null,
    ];
    // Compare the visible fields before writing the renewal in the same batch.
    const [version, updated] = await db.batch<{ expiresAt: number }>([
      incrementTaskVersion(
        db,
        `EXISTS (SELECT 1 FROM task_runs WHERE ${eligible}
         AND (phase IS NOT ?4 OR summary IS NOT COALESCE(?8, summary)
           OR deployment_url IS NOT COALESCE(?9, deployment_url)
           OR reason IS NOT COALESCE(?10, reason)))`,
      ).bind(...values),
      db
        .prepare(
          `UPDATE task_runs SET phase = ?4, updated_at = MAX(updated_at, ?11),
           expires_at = MAX(expires_at, ?12),
           summary = COALESCE(?8, summary), deployment_url = COALESCE(?9, deployment_url),
           reason = COALESCE(?10, reason)
         WHERE ${eligible} RETURNING expires_at AS expiresAt`,
        )
        .bind(...values, now, now + taskRunLeaseMs),
    ]);
    const row = updated!.results[0];
    if (!row) return { status: "stale" };
    return version!.meta.changes === 1
      ? { status: "updated" }
      : {
          status: "updated",
          lease: { taskId, runId, expiresAt: row.expiresAt },
        };
  }

  // Record the outcome even after an edit. Task changes require the claim revision.
  const revision = crypto.randomUUID();
  const deployed =
    update.outcome === "deployed" || update.outcome === "project-deployed";
  const published = update.outcome === "published";
  const {
    attempt = "implementation",
    confirmedFailure,
    ...evidence
  } = update.delivery ?? {};
  const { summary, previewUrl } = previewDetails({
    id: runId,
    summary: update.summary ?? null,
  });
  const destination = published ? update.reviewUrl : update.deploymentUrl;
  const safeUrl =
    destination && Schema.is(DeliveryDetails)({ liveUrl: destination })
      ? destination
      : undefined;
  const deliveryOutcome = published
    ? "branch-review"
    : deployed
      ? "deployed"
      : !confirmedFailure &&
          (update.outcome === "publish-failed" ||
            update.outcome === "deployment-failed")
        ? "release-unconfirmed"
        : "failed";
  const otherPhase =
    update.outcome === "publish-failed" ? "implementation" : null;
  const held =
    update.outcome === "deployment-failed" &&
    confirmedFailure === true &&
    evidence.approvalRequired === true;
  const results = await db.batch<{ reason: string | null }>([
    db
      .prepare(
        `UPDATE items SET revision = ?4, updated_at = ?5
       WHERE account_id = ?1 AND id = ?2 AND ?9
         AND revision = (SELECT claim_revision FROM task_runs
           WHERE ${match} AND phase IN (?6, ?8) AND (?7 OR assignment_request_revision IS NOT NULL))
         AND EXISTS (SELECT 1 FROM tasks
           WHERE account_id = ?1 AND item_id = ?2 AND status = 'in-progress'
             AND (?7 OR assignee = 'oru'))`,
      )
      .bind(
        account,
        taskId,
        runId,
        revision,
        now,
        outcomePhase[update.outcome],
        Number(deployed),
        otherPhase,
        Number(!published),
      ),
    db
      .prepare(
        `UPDATE tasks SET status = CASE WHEN ?4 THEN 'completed' ELSE 'not-started' END,
           assignee = CASE WHEN ?4 THEN assignee ELSE 'owner' END
       WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
      )
      .bind(account, taskId, revision, Number(deployed)),
    db
      .prepare(
        `UPDATE task_runs SET phase = 'finished', updated_at = ?4, expires_at = NULL,
         finished_at = ?4, outcome = ?5, deployment_url = COALESCE(?6, deployment_url),
         summary = COALESCE(?9, summary),
         reason = CASE
           WHEN ?5 IN ('deployed', 'project-deployed') AND NOT ${taskIsCompleted} THEN 'The task changed after it was claimed.'
           WHEN ?5 = 'deployment-failed' THEN COALESCE(?7, reason, 'No successful production deployment was confirmed.')
           ELSE ?7 END
       WHERE ${match} AND phase IN (?8, ?10)`,
      )
      .bind(
        account,
        taskId,
        runId,
        now,
        update.outcome,
        published ? update.reviewUrl : (update.deploymentUrl ?? null),
        published ? null : (update.reason ?? null),
        outcomePhase[update.outcome],
        update.summary ?? null,
        otherPhase,
      ),
    incrementTaskVersion(db, "changes() = 1").bind(account),
    writeDeliveryEvidence(
      db,
      target,
      attempt,
      now,
      {
        ...(summary ? { summary } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        ...(safeUrl
          ? published
            ? { branchUrl: safeUrl }
            : { deploymentDetailsUrl: safeUrl }
          : {}),
        ...(!published && update.reason ? { reason: update.reason } : {}),
        ...evidence,
      },
      deliveryOutcome,
      "changes() = 1 AND finished_at = ?5 AND outcome = ?8",
      update.outcome,
    ),
    ...(deployed || held
      ? [productionReview(db, target, revision, now, held)]
      : []),
    db
      .prepare(`SELECT reason FROM task_runs WHERE ${match} AND outcome = ?4`)
      .bind(account, taskId, runId, update.outcome),
  ]);
  const row = results.at(-1)!.results[0];
  if (!row) return { status: "stale" };
  return { status: deployed && row.reason ? "completion-skipped" : "updated" };
};
