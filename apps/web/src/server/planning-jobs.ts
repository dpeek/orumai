import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { taskRunnerScope } from "@orumai/core/cli-auth";
import { Schema } from "effect";
import { instanceOwnerId } from "../auth-contract.ts";
import {
  Implementation,
  Proposal,
  planningLeaseMs,
  type PlanningClaim,
  type PlanningResult,
} from "../decisions-contract.ts";
import {
  activeGoal,
  expirePlanningJobs,
  insertDecision,
  ownsPlanningProject,
  readDecisions,
} from "./decisions-store.ts";
import { planningContext } from "./planning-context.ts";

// ?1 is the owner, ?2 is the authenticated CLI token and ?3 is now.
// Recheck even after loading linked documents or waiting for a Codex turn.
const authorized = `EXISTS (
  SELECT 1 FROM cli_tokens token JOIN json_each(token.scopes) scope
  WHERE token.owner_id = ?1 AND token.id = ?2 AND scope.value = '${taskRunnerScope}'
    AND (token.expires_at IS NULL OR token.expires_at > ?3)
) AND ${ownsPlanningProject("j.project_id")}`;
const available = `${authorized}
  AND EXISTS (SELECT 1 FROM task_projects src WHERE src.id = j.project_id
    AND src.repository_url = j.repository_url AND src.base_branch = j.base_branch)
  AND EXISTS (SELECT 1 FROM planning_goals g WHERE g.id = j.goal_id
    AND g.project_id = j.project_id AND g.revision = j.goal_revision AND ${activeGoal})
  AND (j.decision_id IS NULL OR EXISTS (SELECT 1 FROM decisions d
    WHERE d.id = j.decision_id AND d.goal_id = j.goal_id AND d.revision = j.decision_revision))`;
const leased = `j.request_id = ?4 AND j.lease_id = ?5 AND j.lease_token_id = ?2
  AND j.status = 'active' AND j.lease_until > ?3 AND ${available}`;

// Keep the exact inputs used by this turn. The planner may name a
// prerequisite, but cannot supply its title, revision or project.
const ProposalContext = Schema.Struct({
  directions: Implementation.fields.directions,
  tasks: Schema.Array(Implementation.fields.prerequisites.value),
  reviewedRequirements: Implementation.fields.reviewedRequirements,
});

type Draft = NonNullable<
  Extract<PlanningResult, { outcome: "completed" }>["implementation"]
>;

// Both planners can only offer work against the versions they were given.
// Resolving the references here keeps the owner approval path identical.
export function taskProposal(
  { prerequisiteIds, rationale, sources, ...work }: Draft,
  { tasks, directions, reviewedRequirements }: typeof ProposalContext.Type,
  source: Pick<Implementation, "goalRevision" | "repositoryUrl" | "baseBranch">,
) {
  const selected = work.requirementIndices.flatMap(
    (index) => reviewedRequirements?.[index] ?? [],
  );
  if (selected.length !== work.requirementIndices.length) return null;
  const prerequisites = prerequisiteIds.flatMap((id) =>
    tasks.filter((t) => t.id === id),
  );
  if (prerequisites.length !== prerequisiteIds.length) return null;
  const implementation = Implementation.make({
    ...source,
    ...work,
    directions,
    prerequisites,
    reviewedRequirements: selected,
  });
  const proposal = Proposal.make({
    question: work.title,
    rationale,
    sources,
    options: [
      work.releaseMode === "deploy"
        ? "Queue and deploy after checks"
        : "Queue for branch review",
      "Decline",
    ],
    recommended: 0,
  });
  return { implementation, proposal };
}

export async function claimPlanning(
  db: D1Database,
  files: R2Bucket,
  tokenId: string,
  supportsImplementation = false,
): Promise<PlanningClaim | null> {
  const leaseId = crypto.randomUUID();
  const now = Date.now();
  const [, claimed] = await db.batch<{
    requestId: string;
    goalId: string;
    decisionId: string | null;
    implementation: number;
  }>([
    expirePlanningJobs(db, now),
    db
      .prepare(
        `UPDATE planning_jobs SET status = 'active', lease_id = ?4, lease_token_id = ?2, lease_until = ?5
        WHERE request_id = (SELECT j.request_id FROM planning_jobs j
          WHERE j.status = 'queued' AND ${available}
          AND (?6 = 1 OR (j.implementation = 0 AND NOT EXISTS (
            SELECT 1 FROM decisions d WHERE d.id = j.decision_id AND d.implementation IS NOT NULL)))
          AND NOT EXISTS (SELECT 1 FROM planning_jobs active
            WHERE active.project_id = j.project_id AND active.status = 'active')
          ORDER BY j.created_at, j.rowid LIMIT 1)
        RETURNING request_id AS requestId, goal_id AS goalId, decision_id AS decisionId, implementation`,
      )
      .bind(
        instanceOwnerId,
        tokenId,
        now,
        leaseId,
        now + planningLeaseMs,
        Number(supportsImplementation),
      ),
  ]);
  const job = claimed!.results[0];
  if (!job) return null;
  const { requestId, goalId, decisionId } = job;
  try {
    const { goals, projects, decisions } = await readDecisions(db, { goalId });
    const [project] = projects,
      [goal] = goals;
    if (!project || !goal) return null;
    const context = await planningContext(
      db,
      files,
      instanceOwnerId,
      project.id,
      goal.taskIds,
    );
    const args = [
      instanceOwnerId,
      tokenId,
      Date.now(),
      requestId,
      leaseId,
    ] as const;
    const valid = job.implementation
      ? await db
          .prepare(
            `UPDATE planning_jobs AS j SET proposal_context = ?6 WHERE ${leased} RETURNING 1`,
          )
          .bind(
            ...args,
            JSON.stringify({
              directions: decisions
                .filter((d) => !d.implementation && d.status === "answered")
                .map(({ id, revision }) => ({ id, revision })),
              tasks: context.tasks
                .filter((t) => t.status !== "canceled")
                .map(({ id, title, revision }) => ({ id, title, revision })),
              reviewedRequirements: goal.requirementVersions,
            }),
          )
          .first()
      : await db
          .prepare(`SELECT 1 FROM planning_jobs j WHERE ${leased}`)
          .bind(...args)
          .first();
    return valid
      ? {
          requestId,
          leaseId,
          project,
          goal,
          decisionId,
          ...(job.implementation ? { implementation: true } : {}),
          decisions: supportsImplementation
            ? decisions
            : decisions.filter((d) => !d.implementation),
          ...context,
        }
      : null;
  } catch (error) {
    await finishPlanning(db, tokenId, {
      requestId,
      leaseId,
      outcome: "failed",
      error: "Could not load planning context. Try again.",
    });
    throw error;
  }
}

export async function finishPlanning(
  db: D1Database,
  tokenId: string,
  input: PlanningResult,
) {
  const { requestId, leaseId, outcome } = input;
  const now = Date.now();
  const args = [instanceOwnerId, tokenId, now, requestId, leaseId] as const;
  const kind =
    outcome === "failed"
      ? "1"
      : input.implementation || input.noTask
        ? "j.implementation = 1 AND j.decision_id IS NULL"
        : input.proposal
          ? "j.decision_id IS NULL"
          : "j.decision_id IS NOT NULL";
  // An advisory stop is a successful, revision-scoped planning result.
  // It never closes a goal for the owner or creates an approval.
  const note =
    outcome === "completed" && input.noTask
      ? JSON.stringify({ ...input.noTask, commit: input.commit })
      : null;
  const writes = [
    note
      ? db
          .prepare(
            `UPDATE planning_jobs AS j SET status = 'completed', error = NULL, lease_until = NULL,
       proposal_context = json_set(proposal_context, '$.noTask', json(?6))
       WHERE ${leased} AND ${kind} AND proposal_context IS NOT NULL`,
          )
          .bind(...args, note)
      : db
          .prepare(
            `UPDATE planning_jobs AS j SET status = ?6, error = ?7, lease_until = NULL
         WHERE ${leased} AND ${kind}`,
          )
          .bind(...args, outcome, outcome === "failed" ? input.error : null),
  ];

  // A lost response can lead to concurrent redelivery. Compare the persisted
  // result in the same transaction, after advancing any decision revision.
  const receipt = (match: string, ...values: string[]) =>
    db
      .prepare(
        `SELECT 1 FROM planning_jobs j
          WHERE j.request_id = ?4 AND j.lease_id = ?5 AND j.lease_token_id = ?2
            AND j.status = ?6 AND ${kind} AND ${authorized} AND ${match}`,
      )
      .bind(...args, outcome, ...values);

  if (outcome === "failed") {
    writes.push(receipt("j.error = ?", input.error));
  } else if (note) {
    writes.push(
      receipt("json_extract(j.proposal_context, '$.noTask') = ?", note),
    );
  } else if (input.implementation) {
    const job = await db
      .prepare(
        `SELECT j.proposal_context AS context, j.goal_revision AS goalRevision,
        j.repository_url AS repositoryUrl, j.base_branch AS baseBranch
       FROM planning_jobs j WHERE j.request_id = ?4 AND j.lease_id = ?5
         AND j.lease_token_id = ?2 AND ${authorized} AND ${kind}`,
      )
      .bind(...args)
      .first<{
        context: string;
        goalRevision: string;
        repositoryUrl: string;
        baseBranch: string;
      }>();
    if (!job?.context) return false;
    const { context, ...source } = job;
    const offer = taskProposal(
      input.implementation,
      Schema.decodeUnknownSync(Schema.fromJsonString(ProposalContext))(context),
      source,
    );
    if (!offer) return false;
    const { implementation, proposal } = offer;
    writes.push(
      insertDecision(db, requestId, proposal, now, {
        commit: input.commit,
        implementation,
      }),
      receipt(
        `EXISTS (SELECT 1 FROM decisions WHERE id = j.request_id AND proposal = ? AND commit_sha = ? AND implementation = ?)`,
        JSON.stringify(proposal),
        input.commit,
        JSON.stringify(implementation),
      ),
    );
  } else if (input.proposal) {
    writes.push(
      insertDecision(db, requestId, input.proposal, now, {
        commit: input.commit,
      }),
      receipt(
        `EXISTS (SELECT 1 FROM decisions WHERE id = j.request_id AND proposal = ? AND commit_sha = ? AND implementation IS NULL)`,
        JSON.stringify(input.proposal),
        input.commit,
      ),
    );
  } else {
    const payload = JSON.stringify({ text: input.reply, commit: input.commit });
    writes.push(
      db
        .prepare(
          `INSERT INTO planning_history (request_id, project_id, decision_id, action, payload, at)
           SELECT lease_id, project_id, decision_id, 'reply', ?1, ?2 FROM planning_jobs
           WHERE request_id = ?3 AND changes() = 1`,
        )
        .bind(payload, now, requestId),
      db
        .prepare(
          `UPDATE decisions SET revision = ?, updated_at = ?
           WHERE id = (SELECT decision_id FROM planning_jobs WHERE request_id = ?) AND changes() = 1`,
        )
        .bind(crypto.randomUUID(), now, requestId),
      receipt(
        `EXISTS (SELECT 1 FROM planning_history WHERE request_id = j.lease_id AND action = 'reply' AND payload = ?)`,
        payload,
      ),
    );
  }
  const result = await db.batch(writes);
  return result.at(-1)!.results.length === 1;
}
