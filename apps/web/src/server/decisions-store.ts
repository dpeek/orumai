import type {
  D1Database,
  D1PreparedStatement,
} from "@cloudflare/workers-types";
import { Schema } from "effect";
import { instanceOwnerId } from "../auth-contract.ts";
import {
  GoalFields,
  Implementation,
  PlanningNote,
  Proposal,
  StoredProposal,
  ReviewedRequirements,
  automaticPlanningPilot,
  goalTaskLimit,
  implementationDescription,
  type Decision,
  type DecisionCommand,
  type DecisionEvent,
  type DecisionsSnapshot,
  type Goal,
  type PlanningJob,
} from "../decisions-contract.ts";
import { DeliveryAttempt } from "../task-run-contract.ts";
import { runnerRepositoryName } from "../project-chat-contract.ts";
import { Project } from "../task-projects-contract.ts";
import { hasNewForeignTaskImages } from "../task-image-markdown.ts";
import { resolveCreation } from "./creation-destination.ts";
import { dependencyStatements } from "./item-relations-store.ts";
import { validItemId } from "./items-store.ts";
import {
  readInspections,
  inspectionsByGoal,
  type InspectionRow,
} from "./requirement-inspections.ts";
import { initialWorkspace } from "./soup-scope.ts";
import {
  currentDirections,
  taskApprovalMatches,
} from "./task-authorization.ts";
import { runnerProject } from "./task-projects-store.ts";
import {
  latestRunExpression,
  runnerTaskIsUnblocked,
  taskCreation,
} from "./tasks-store.ts";
import {
  activeWorkspaceActor,
  workspaceContentAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

// ?1 is always the instance owner. An item or project mirrored into another
// workspace has no bearing on the owner's private planning records.
export const ownsPlanningProject = (id: string) =>
  `${runnerProject(id)} AND ${workspaceContentAccess(`(${initialWorkspace})`, "?1", false)}`;

// A missing state is an existing active goal. Only an owner edit can resume
// a parked goal. A planner's no-task result pauses just idle planning until
// that revision changes or a newer owner-requested plan completes.
export const activeGoal = `coalesce(json_extract(g.fields, '$.state'), 'active') = 'active'`;
const planningNote = `(SELECT json_extract(j.proposal_context, '$.noTask')
  FROM planning_jobs j JOIN task_projects p ON p.id = j.project_id
  WHERE j.project_id = g.project_id AND j.goal_id = g.id AND j.goal_revision = g.revision
    AND j.status = 'completed' AND j.decision_id IS NULL
    AND j.repository_url = p.repository_url AND j.base_branch = p.base_branch
  ORDER BY j.created_at DESC, j.rowid DESC LIMIT 1)`;
export const automaticGoal = `${activeGoal} AND ${planningNote} IS NULL
  AND NOT EXISTS (SELECT 1 FROM decisions review WHERE review.goal_id = g.id
    AND review.status IN ('open', 'deferred') AND review.implementation IS NULL
    AND ((review.commit_sha IS NOT NULL AND review.created_at >= g.updated_at)
      OR json_extract(review.proposal, '$.productionReview') IS NOT NULL))`;

export const outstandingAutomaticDecision = (
  projectId: string,
  exclude = "''",
) => `EXISTS (
  SELECT 1 FROM automatic_planning_turns turn JOIN decisions pending ON pending.id = turn.request_id
  JOIN planning_goals g ON g.id = pending.goal_id AND ${activeGoal}
  WHERE turn.project_id = ${projectId} AND pending.id <> ${exclude}
    AND pending.status IN ('open', 'deferred')
)`;

// Parking a goal frees the project's single routine question slot without
// discarding its question. Reopening it must respect the same limit.
const canReactivate = `(${activeGoal} OR NOT EXISTS (
  SELECT 1 FROM decisions d JOIN automatic_planning_turns turn ON turn.request_id = d.id
  WHERE d.goal_id = g.id AND d.status IN ('open','deferred')
) OR NOT ${outstandingAutomaticDecision("?2")})`;

// A task can move after a goal was saved. Use the current project for
// both rendering the links and validating them on the next edit.
const linkedTask = (project: string) => `EXISTS (
  SELECT 1 FROM workspace_tasks t
  JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
  WHERE t.workspace_id = (${initialWorkspace}) AND t.item_id = selected.value AND t.project_id = ${project}
)`;
const linkedTaskIds = `(SELECT json_group_array(selected.value)
  FROM json_each(g.fields, '$.taskIds') selected WHERE ${linkedTask("g.project_id")})`;

// Compare with the complete project at both review and approval. A sampled
// planning context can omit prerequisites or older answers.
export const draftIssue = (repository: string, branch: string) => `CASE
  WHEN d.commit_sha IS NULL THEN 'source'
  WHEN json_extract(d.implementation, '$.repositoryUrl') IS NOT ${repository}
    OR json_extract(d.implementation, '$.baseBranch') IS NOT ${branch} THEN 'target'
  WHEN json_array_length(${linkedTaskIds}) >= ${goalTaskLimit} THEN 'limit'
  WHEN json_extract(d.implementation, '$.goalRevision') IS NOT g.revision THEN 'goal'
  WHEN json_array_length(d.implementation, '$.directions') IS NOT (
    SELECT count(*) FROM decisions a WHERE a.goal_id = g.id
      AND a.status = 'answered' AND a.implementation IS NULL)
    OR NOT (${currentDirections}) THEN 'directions'
  WHEN EXISTS (
    SELECT 1 FROM json_each(d.implementation, '$.prerequisites') ref
    WHERE NOT EXISTS (
      SELECT 1 FROM tasks t JOIN items i ON i.account_id = t.account_id AND i.id = t.item_id
      JOIN workspace_tasks w ON w.workspace_id = (${initialWorkspace}) AND w.item_id = t.item_id
      JOIN workspace_items m ON m.workspace_id = w.workspace_id AND m.id = w.item_id
      WHERE t.account_id = ?1 AND i.kind = 'task' AND m.kind = 'task'
        AND t.project_id = ?2 AND w.project_id = ?2 AND w.status = t.status
        AND t.item_id = json_extract(ref.value, '$.id')
        AND i.revision = json_extract(ref.value, '$.revision') AND m.revision = i.revision
        AND i.title = json_extract(ref.value, '$.title') AND m.title = i.title
    )
  ) THEN 'prerequisites'
END`;

type TaskRow = Omit<
  DecisionsSnapshot["tasks"][number],
  "latestRun" | "hold" | "claimFailure"
> & {
  claimFailure: string | null;
  hold: "approval" | "prerequisites" | null;
  latestRun: string | null;
};
type GoalRow = Omit<
  Goal,
  keyof GoalFields | "requirementVersions" | "planningNote"
> & {
  fields: string;
  requirementVersions: string | null;
  note: string | null;
};
type QuestionRow = Omit<
  Decision,
  | keyof Proposal
  | "events"
  | "implementation"
  | "approvedTaskId"
  | "deliveryAttempts"
> & {
  proposal: string;
  implementation: string | null;
  approvedTaskId: string | null;
};
type EventRow = DecisionEvent & { decisionId: string };
type AttemptRow = Pick<
  DeliveryAttempt,
  "runId" | "attempt" | "startedAt" | "finishedAt" | "outcome"
> & {
  decisionId: string;
  evidence: string;
};

const decodeGoal = Schema.decodeUnknownSync(Schema.fromJsonString(GoalFields));
const decodeProposal = Schema.decodeUnknownSync(
  Schema.fromJsonString(StoredProposal),
);
const decodeImplementation = Schema.decodeUnknownSync(
  Schema.fromJsonString(Implementation),
);
const decodeRequirements = Schema.decodeUnknownSync(
  Schema.fromJsonString(ReviewedRequirements),
);
const decodeNote = Schema.decodeUnknownSync(
  Schema.fromJsonString(PlanningNote),
);

// Requirements are entered as unique lines. Preserve each continuously present
// line's version across reorders and unrelated edits. A restored line is new.
const requirementVersions = `(SELECT json_group_array(json_object('text', line.value, 'version',
  COALESCE((SELECT json_extract(prior.value, '$.version')
    FROM json_each(g.fields, '$.requirementVersions') prior
    WHERE json_extract(prior.value, '$.text') = line.value),
    CASE WHEN EXISTS (SELECT 1 FROM json_each(g.fields, '$.requirements') old WHERE old.value = line.value)
      THEN g.id ELSE ?1 END))) FROM json_each(?2, '$.requirements') line)`;
const deferMs = 24 * 60 * 60 * 1000;
const expired = "Planning timed out. Try again.";
const changedProject =
  "The project repository or branch changed. Review it before retrying.";
// A follow-up shares its request ID with the owner's answer. Manually
// requested plans and explicit retries have their own receipts.
const answerDraft = `EXISTS (SELECT 1 FROM planning_history origin
  WHERE origin.request_id = planning_jobs.request_id AND origin.action = 'answer')`;

// The runner uses the same committed goal and discussion as the browser,
// restricted to its claimed goal. It loads bounded task/file context separately.
export async function readDecisions(
  db: D1Database,
  source: WorkspaceActor | { goalId: string },
): Promise<DecisionsSnapshot> {
  const runner = "goalId" in source;
  if (!runner && source.accountId !== instanceOwnerId)
    throw new Error("Decisions require the owner account.");
  const active = runner ? null : activeWorkspaceActor(source);
  const now = Date.now();
  const query = (sql: string) =>
    db
      .prepare(
        `WITH projects AS (
      SELECT src.id, src.name, src.description, src.repository_url AS repositoryUrl, src.base_branch AS baseBranch
      FROM task_projects src WHERE ${ownsPlanningProject("src.id")}
      AND ${active ? `EXISTS (${active.sql})` : "src.id = (SELECT project_id FROM planning_goals WHERE id = ?2)"}
    ), goals AS (
      SELECT g.* FROM planning_goals g JOIN projects p ON p.id = g.project_id
      ${runner ? "WHERE g.id = ?2" : ""}
    ) ${sql}`,
      )
      .bind(instanceOwnerId, ...(runner ? [source.goalId] : active!.bindings));
  const [
    catalog,
    goals,
    decisions,
    history,
    attempts,
    inspections,
    jobs,
    tasks,
    settings,
  ] = await db.batch([
    query("SELECT * FROM projects ORDER BY name COLLATE NOCASE, id"),
    query(`SELECT id, project_id AS projectId, revision, created_at AS createdAt, updated_at AS updatedAt,
             json_set(fields, '$.taskIds', ${linkedTaskIds}) AS fields,
             json_extract(fields, '$.requirementVersions') AS requirementVersions,
             ${planningNote} AS note
           FROM goals g ORDER BY updated_at DESC, id`),
    query(`SELECT d.id, g.project_id AS projectId, d.goal_id AS goalId, d.revision, d.proposal,
             d.created_at AS createdAt, d.updated_at AS updatedAt, d.status, d.deferred_until AS deferredUntil,
             d.commit_sha AS "commit", d.implementation, a.task_id AS approvedTaskId
           FROM decisions d JOIN goals g ON g.id = d.goal_id
           LEFT JOIN task_approvals a ON a.decision_id = d.id AND a.project_id = g.project_id
           ORDER BY d.updated_at DESC, d.id`),
    query(`SELECT h.decision_id AS decisionId, h.at, h.action AS kind,
             json_extract(h.payload, '$.choice') AS choice, coalesce(json_extract(h.payload, '$.text'), '') AS text
           FROM planning_history h JOIN decisions d ON d.id = h.decision_id
           JOIN goals g ON g.id = d.goal_id AND g.project_id = h.project_id
           ORDER BY h.rowid`),
    query(`SELECT a.decision_id AS decisionId, a.run_id AS runId, a.attempt,
             a.started_at AS startedAt, a.finished_at AS finishedAt, a.outcome, a.evidence
           FROM decision_delivery_attempts a JOIN decisions d ON d.id = a.decision_id
           JOIN goals g ON g.id = d.goal_id ORDER BY a.started_at, a.run_id, a.attempt`),
    query(readInspections),
    ...(runner
      ? []
      : [
          query(`SELECT j.request_id AS requestId, j.goal_id AS goalId, j.decision_id AS decisionId,
                j.status, j.error, j.implementation, j.lease_until AS leaseUntil,
                (p.repositoryUrl <> j.repository_url OR p.baseBranch <> j.base_branch) AS changed
             FROM planning_jobs j JOIN projects p ON p.id = j.project_id
             WHERE j.status IN ('queued','active','failed') ORDER BY j.created_at, j.request_id`),
          query(`, linked_tasks AS MATERIALIZED (
                SELECT g.project_id, linked.value AS id FROM goals g, json_each(g.fields, '$.taskIds') linked
                GROUP BY g.project_id, linked.value
              )
              SELECT t.project_id AS projectId, i.id, i.title, t.status, i.revision,
                CASE WHEN (approval.task_id IS NOT NULL OR linked.id IS NOT NULL) AND t.status = 'not-started' THEN
                  CASE WHEN approval.task_id IS NOT NULL AND (approval.task_revision <> i.revision OR NOT (${taskApprovalMatches})) THEN 'approval'
                    WHEN NOT (${runnerTaskIsUnblocked}) THEN 'prerequisites'
                  END
                END AS hold,
                CASE WHEN f.task_id IS NOT NULL THEN json_object(
                  'kind', f.kind, 'reference', f.reference, 'attempts', f.attempts, 'at', f.at)
                END AS claimFailure,
                ${latestRunExpression} AS latestRun
             FROM workspace_tasks t JOIN projects p ON p.id = t.project_id
             JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
             LEFT JOIN linked_tasks linked ON linked.id = t.item_id AND linked.project_id = p.id
             LEFT JOIN task_approvals approval ON approval.task_id = t.item_id AND approval.project_id = p.id
             LEFT JOIN task_claim_failures f ON f.task_id = approval.task_id AND f.account_id = ?1
               AND f.revision = i.revision AND t.status = 'not-started'
               AND (f.kind = 'depth' OR f.attempts >= 3)
             LEFT JOIN workspace_task_runs r ON r.workspace_id = t.workspace_id AND r.task_id = t.item_id
               AND (approval.task_id IS NOT NULL OR linked.id IS NOT NULL)
             WHERE t.workspace_id = (${initialWorkspace}) AND ${validItemId("i.id")}
             ORDER BY i.updated_at DESC, i.id`),
          query(`SELECT p.id AS projectId, coalesce(s.enabled, 0) AS enabled, s.revision
            FROM projects p LEFT JOIN automatic_planning_settings s ON s.project_id = p.id`),
        ]),
  ]);
  const projects = catalog!.results
    .filter(Schema.is(Project))
    .filter((p) => runnerRepositoryName(p.repositoryUrl));
  const projectIds = new Set(projects.map((p) => p.id));
  const visibleGoals = (goals!.results as GoalRow[]).filter((g) =>
    projectIds.has(g.projectId),
  );
  const goalIds = new Set(visibleGoals.map((g) => g.id));
  const events = new Map<string, DecisionEvent[]>();
  for (const { decisionId, ...event } of history!.results as EventRow[]) {
    const thread = events.get(decisionId) ?? [];
    thread.push(event);
    events.set(decisionId, thread);
  }
  const observations = inspectionsByGoal(
    inspections!.results as InspectionRow[],
  );
  const delivery = new Map<string, DeliveryAttempt[]>();
  for (const { decisionId, evidence, ...attempt } of attempts!
    .results as AttemptRow[]) {
    const runs = delivery.get(decisionId) ?? [];
    runs.push(DeliveryAttempt.make({ ...JSON.parse(evidence), ...attempt }));
    delivery.set(decisionId, runs);
  }
  type JobRow = Omit<PlanningJob, "implementation"> & {
    implementation: number;
    leaseUntil: number | null;
    changed: number;
  };
  const pilotIds = new Set(
    projects.filter(automaticPlanningPilot).map((p) => p.id),
  );
  const automaticPlanning = (
    settings?.results as
      | {
          projectId: string;
          enabled: number;
          revision: string | null;
        }[]
      | undefined
  )
    ?.filter((s) => pilotIds.has(s.projectId))
    .map(({ enabled, ...s }) => ({ ...s, enabled: !!enabled }));
  return {
    projects,
    ...(automaticPlanning?.length ? { automaticPlanning } : {}),
    goals: visibleGoals.map(({ fields, requirementVersions, note, ...g }) => {
      const current = decodeGoal(fields);
      return {
        ...g,
        ...current,
        ...(note ? { planningNote: decodeNote(note) } : {}),
        ...(observations.has(g.id)
          ? { inspections: observations.get(g.id)! }
          : {}),
        requirementVersions: requirementVersions
          ? decodeRequirements(requirementVersions)
          : current.requirements.map((text) => ({ text, version: g.id })),
      };
    }),
    decisions: (decisions!.results as QuestionRow[])
      .filter((d) => goalIds.has(d.goalId))
      .map(({ proposal, implementation, approvedTaskId, ...d }) => ({
        ...d,
        ...decodeProposal(proposal),
        ...(implementation
          ? { implementation: decodeImplementation(implementation) }
          : {}),
        ...(approvedTaskId ? { approvedTaskId } : {}),
        ...(delivery.has(d.id)
          ? { deliveryAttempts: delivery.get(d.id)! }
          : {}),
        events: events.get(d.id) ?? [],
        ...(d.deferredUntil !== null && d.deferredUntil <= now
          ? { status: "open" as const, deferredUntil: null }
          : {}),
      })),
    tasks: ((tasks?.results ?? []) as TaskRow[])
      .filter((t) => projectIds.has(t.projectId))
      .map(({ latestRun, hold, claimFailure, ...task }) => ({
        ...task,
        ...(hold ? { hold } : {}),
        ...(claimFailure && !hold
          ? { claimFailure: JSON.parse(claimFailure) }
          : {}),
        ...(latestRun ? { latestRun: JSON.parse(latestRun) } : {}),
      })),
    planning: ((jobs?.results ?? []) as JobRow[])
      .filter((j) => goalIds.has(j.goalId))
      .map(({ leaseUntil, changed, implementation, ...row }) => {
        const job = implementation ? { ...row, implementation: true } : row;
        if (changed) return { ...job, status: "failed", error: changedProject };
        if (leaseUntil !== null && leaseUntil <= now)
          return { ...job, status: "failed", error: expired };
        return job;
      }),
  };
}

export const expirePlanningJobs = (db: D1Database, now: number) =>
  db
    .prepare(
      `UPDATE planning_jobs SET status = 'failed', lease_until = NULL,
      error = CASE WHEN lease_until <= ?1 THEN ?2 ELSE ?3 END
    WHERE status IN ('active','queued') AND (lease_until <= ?1 OR NOT EXISTS (
      SELECT 1 FROM task_projects p WHERE p.id = planning_jobs.project_id
      AND p.repository_url = planning_jobs.repository_url AND p.base_branch = planning_jobs.base_branch
    ))`,
    )
    .bind(now, expired, changedProject);

export const insertDecision = (
  db: D1Database,
  id: string,
  input: Proposal,
  now: number,
  target:
    | { goalId: string; commit?: string }
    | { goalId?: string; commit: string; implementation?: Implementation },
) =>
  db
    .prepare(
      `INSERT INTO decisions (id, goal_id, revision, proposal, status, created_at, updated_at, commit_sha, implementation)
  SELECT ?1, coalesce(?2, (SELECT goal_id FROM planning_jobs WHERE request_id = ?1)),
    ?3, ?4, 'open', ?5, ?5, ?6, ?7 WHERE changes() = 1`,
    )
    .bind(
      id,
      target.goalId ?? null,
      crypto.randomUUID(),
      JSON.stringify(Schema.decodeUnknownSync(Proposal)(input)),
      now,
      target.commit ?? null,
      "implementation" in target ? JSON.stringify(target.implementation) : null,
    );

// Resolve identity first, then recheck the session, project and exact
// revisions in the transaction that accepts the command.
async function projectFor(db: D1Database, command: DecisionCommand) {
  const target =
    "projectId" in command
      ? (["?2", command.projectId] as const)
      : "goalId" in command
        ? ([
            "(SELECT project_id FROM planning_goals WHERE id = ?2)",
            command.goalId,
          ] as const)
        : "decisionId" in command
          ? ([
              "(SELECT g.project_id FROM planning_goals g JOIN decisions d ON d.goal_id = g.id WHERE d.id = ?2)",
              command.decisionId,
            ] as const)
          : ([
              "(SELECT project_id FROM planning_jobs WHERE request_id = ?2)",
              command.jobId,
            ] as const);
  const project = await db
    .prepare(
      `SELECT source.id, source.name, source.description,
         source.repository_url AS repositoryUrl, source.base_branch AS baseBranch
      FROM task_projects source WHERE source.id = ${target[0]} AND ${ownsPlanningProject("source.id")}`,
    )
    .bind(instanceOwnerId, target[1])
    .first();
  return Schema.is(Project)(project) &&
    runnerRepositoryName(project.repositoryUrl)
    ? project
    : null;
}

// Running a proposal turns a private choice into a runnable Task. Read its
// exact text from the stored offer, then compare the offer and every binding
// again in the same transaction that creates and assigns the Task.
async function approveTask(
  db: D1Database,
  actor: WorkspaceActor,
  project: Project,
  cmd: Extract<DecisionCommand, { action: "approve" }>,
  now: number,
  accept: (
    condition: string,
    ...values: (string | number | null)[]
  ) => D1PreparedStatement,
): Promise<"saved" | "approved" | "conflict"> {
  const { decisionId } = cmd;
  const row = await db
    .prepare(
      `SELECT d.implementation, g.id AS goalId FROM decisions d
     JOIN planning_goals g ON g.id = d.goal_id
     WHERE d.id = ? AND g.project_id = ? AND d.implementation IS NOT NULL`,
    )
    .bind(decisionId, project.id)
    .first<{ implementation: string; goalId: string }>();
  if (!row) return "conflict";
  const offer = decodeImplementation(row.implementation);
  const destination = await resolveCreation(db, actor, {
    initialOnly: true,
    parents: [{ kind: "project", id: project.id }],
  });
  if ("error" in destination) return "conflict";
  const privateWorkspace = destination.guard();
  const account = actor.accountId;
  const id = crypto.randomUUID();
  const next = crypto.randomUUID();
  const prerequisites = offer.prerequisites.map((t) => t.id);
  const description = implementationDescription(offer);
  if (hasNewForeignTaskImages(description, id)) return "conflict";
  const task = taskCreation(
    db,
    { accountId: account, kind: "oru" },
    {
      id,
      projectId: project.id,
      title: offer.title,
      description,
      assignee: "oru",
    },
    now,
    destination,
    { sql: "changes() = 1", bindings: [] },
  );
  if (!task) return "conflict";
  const active = activeWorkspaceActor(actor);
  const result = await db.batch([
    accept(
      `EXISTS (
        SELECT 1 FROM decisions d JOIN planning_goals g ON d.goal_id = g.id
        WHERE d.id = ?6 AND g.project_id = ?2 AND d.revision = ? AND ${activeGoal}
          AND (d.status = 'open' OR (d.status = 'deferred' AND d.deferred_until <= ?9))
          AND d.implementation = ? AND (${draftIssue("?3", "?4")}) IS NULL
      ) AND ${privateWorkspace.sql}`,
      cmd.revision,
      row.implementation,
      ...privateWorkspace.bindings,
    ),
    db
      .prepare(
        `UPDATE decisions SET revision = ?, status = 'answered', updated_at = ?, deferred_until = NULL
      WHERE id = ? AND changes() = 1`,
      )
      .bind(next, now, decisionId),
    ...task.statements,
    ...(prerequisites.length
      ? dependencyStatements(
          db,
          account,
          id,
          task.revision,
          JSON.stringify({ add: prerequisites, remove: [] }),
          true,
        )
      : []),
    // task_revision is NOT NULL. A missed task write or partial edge insert
    // must roll back the approval, including the history entry.
    db
      .prepare(
        `INSERT INTO task_approvals (actor_id, task_id, decision_id, project_id, decision_revision,
        repository_url, base_branch, release_mode, approved_at, prerequisite_ids, task_revision)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, (
         SELECT i.revision FROM items i JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
         WHERE i.account_id = ?1 AND i.id = ?2 AND i.revision = ?11
           AND json_array_length(?10) = (SELECT count(*) FROM item_edges
             WHERE account_id = ?1 AND source_id = ?2 AND kind = 'dependency')
       ) FROM decisions WHERE id = ?3 AND revision = ?12`,
      )
      .bind(
        account,
        id,
        decisionId,
        project.id,
        cmd.revision,
        offer.repositoryUrl,
        offer.baseBranch,
        offer.releaseMode,
        now,
        JSON.stringify(prerequisites),
        task.revision,
        next,
      ),
    db
      .prepare(
        `UPDATE planning_goals AS g SET revision = ?3, updated_at = ?4,
        fields = json_set(fields, '$.taskIds', json_insert(${linkedTaskIds}, '$[#]', ?5))
       WHERE g.id = ?2 AND changes() = 1`,
      )
      .bind(account, row.goalId, crypto.randomUUID(), now, id),
    db
      .prepare(
        `UPDATE planning_jobs SET status = 'superseded', lease_until = NULL
       WHERE goal_id = ? AND status IN ('active','queued','failed') AND changes() = 1`,
      )
      .bind(row.goalId),
    // A second tab can submit the same approved version with a new request
    // ID. Both see one receipt. Never treat an unrelated ID reuse as success.
    db
      .prepare(
        `SELECT 1 FROM task_approvals WHERE actor_id = ? AND decision_id = ?
        AND decision_revision = ? AND project_id = ?
        AND NOT EXISTS (SELECT 1 FROM planning_history WHERE request_id = ? AND payload <> ?)
        AND EXISTS (${active.sql})`,
      )
      .bind(
        account,
        decisionId,
        cmd.revision,
        project.id,
        cmd.requestId,
        JSON.stringify(cmd),
        ...active.bindings,
      ),
  ]);
  if (!result.at(-1)!.results.length) return "conflict";
  return result[0]!.results.length ? "approved" : "saved";
}

export async function applyDecision(
  db: D1Database,
  actor: WorkspaceActor,
  cmd: DecisionCommand,
): Promise<"saved" | "queued" | "approved" | "conflict"> {
  if (actor.accountId !== instanceOwnerId) return "conflict";
  const project = await projectFor(db, cmd);
  if (!project) return "conflict";
  const now = Date.now();
  const revision = crypto.randomUUID();
  const { action, requestId } = cmd;
  const payload = JSON.stringify(cmd);
  const active = activeWorkspaceActor(actor);
  const draftAfterAnswer =
    action === "answer" &&
    cmd.draftTask === true &&
    automaticPlanningPilot(project);
  const enqueue =
    action === "discuss" ||
    action === "plan" ||
    action === "implement" ||
    action === "retry";
  // The history insert is the compare-and-swap. Follow-up writes use either
  // changes() or this command's new revision to exclude retries and conflicts.
  const accept = (condition: string, ...values: (string | number | null)[]) =>
    db
      .prepare(
        `INSERT INTO planning_history (request_id, project_id, decision_id, action, payload, at)
      SELECT ?5, ?2, ?6, ?7, ?8, ?9
      WHERE ${ownsPlanningProject("?2")}
        AND EXISTS (SELECT 1 FROM task_projects p WHERE p.id = ?2 AND p.repository_url = ?3 AND p.base_branch = ?4)
        AND (${condition}) AND EXISTS (${active.sql})
      ON CONFLICT(request_id) DO NOTHING RETURNING request_id`,
      )
      .bind(
        actor.accountId,
        project.id,
        project.repositoryUrl,
        project.baseBranch,
        requestId,
        "decisionId" in cmd ? cmd.decisionId : null,
        action,
        payload,
        now,
        ...values,
        ...active.bindings,
      );
  if (action === "approve")
    return approveTask(db, actor, project, cmd, now, accept);
  const writes: D1PreparedStatement[] = [expirePlanningJobs(db, now)];
  if (action === "setAutomaticPlanning") {
    if (!automaticPlanningPilot(project)) return "conflict";
    writes.push(
      accept(
        `(SELECT revision FROM automatic_planning_settings WHERE project_id = ?2) IS ?`,
        cmd.revision,
      ),
      db
        .prepare(
          `INSERT INTO automatic_planning_settings (project_id, enabled, revision)
        SELECT ?, ?, ? WHERE changes() = 1
        ON CONFLICT(project_id) DO UPDATE SET enabled = excluded.enabled, revision = excluded.revision`,
        )
        .bind(project.id, Number(cmd.enabled), revision),
    );
    if (!cmd.enabled)
      writes.push(
        db
          .prepare(
            `UPDATE planning_jobs SET status = 'superseded', lease_until = NULL
             WHERE changes() = 1 AND project_id = ? AND status IN ('queued','active')
               AND ${answerDraft}`,
          )
          .bind(project.id),
      );
  } else if (action === "createGoal" || action === "updateGoal") {
    const fields = JSON.stringify(Schema.decodeUnknownSync(GoalFields)(cmd));
    const taskCheck = `NOT EXISTS (
      SELECT 1 FROM json_each(?) selected WHERE NOT ${linkedTask("?2")})`;
    const tasks = JSON.stringify(cmd.taskIds);
    if (action === "createGoal") {
      writes.push(
        accept(taskCheck, tasks),
        db
          .prepare(
            `INSERT INTO planning_goals (id, project_id, fields, revision, created_at, updated_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE changes() = 1`,
          )
          .bind(requestId, project.id, fields, revision, now),
      );
    } else {
      // Older clients omit state. Don't silently reopen a parked goal on edit.
      const stateGuard =
        cmd.state === undefined
          ? activeGoal
          : cmd.state === "active"
            ? canReactivate
            : "1";
      writes.push(
        accept(
          `${taskCheck} AND EXISTS (SELECT 1 FROM planning_goals g
            WHERE project_id = ?2 AND id = ? AND revision = ? AND ${stateGuard})`,
          tasks,
          cmd.goalId,
          cmd.revision,
        ),
        db
          .prepare(
            `UPDATE planning_goals AS g SET revision = ?1,
             fields = json_set(?2, '$.requirementVersions', json(${requirementVersions})), updated_at = ?3
          WHERE id = ?4 AND changes() = 1`,
          )
          .bind(revision, fields, now, cmd.goalId),
        db
          .prepare(
            `UPDATE planning_jobs SET status = 'superseded', lease_until = NULL
          WHERE goal_id = ? AND status IN ('active','queued','failed') AND changes() = 1`,
          )
          .bind(cmd.goalId),
      );
    }
  } else if (action === "propose") {
    writes.push(
      accept(
        `EXISTS (SELECT 1 FROM planning_goals g WHERE id = ? AND project_id = ?2 AND ${activeGoal})`,
        cmd.goalId,
      ),
      insertDecision(db, requestId, cmd, now, { goalId: cmd.goalId }),
    );
  } else if (action === "plan" || action === "implement") {
    // An automatic result can arrive between opening Plan and clicking
    // the button without changing the goal revision. Let stale offers
    // be replaced, but don't spend a second turn on a current one.
    writes.push(
      accept(
        `EXISTS (WITH offers AS MATERIALIZED (
        SELECT d.implementation, d.created_at, ${draftIssue("?3", "?4")} AS problem
        FROM decisions d JOIN automatic_planning_turns turn ON turn.request_id = d.id
        JOIN planning_goals g ON g.id = d.goal_id
        WHERE d.goal_id = ?10 AND (d.status = 'open' OR (d.status = 'deferred' AND d.deferred_until <= ?9))
      )
      SELECT 1 FROM planning_goals g
      WHERE g.id = ?10 AND g.revision = ?11 AND g.project_id = ?2 AND ${activeGoal} AND NOT EXISTS (
        SELECT 1 FROM planning_jobs j WHERE j.goal_id = g.id AND j.decision_id IS NULL
          AND j.status IN ('queued','active')
      ) AND NOT EXISTS (
        SELECT 1 FROM offers WHERE problem IS NULL
          OR (implementation IS NULL AND created_at >= g.updated_at)
      ))`,
        cmd.goalId,
        cmd.revision,
      ),
    );
  } else if (action === "retry") {
    writes.push(
      accept(
        `EXISTS (SELECT 1 FROM planning_jobs j JOIN planning_goals g ON g.id = j.goal_id
      WHERE j.request_id = ? AND j.project_id = ?2 AND j.status = 'failed' AND ${activeGoal})`,
        cmd.jobId,
      ),
    );
  } else {
    const open =
      "(d.status = 'open' OR (d.status = 'deferred' AND d.deferred_until <= ?9))";
    const state =
      action === "reconsider"
        ? `NOT ${open} AND NOT EXISTS (SELECT 1 FROM task_approvals WHERE decision_id = d.id)
          AND (NOT EXISTS (SELECT 1 FROM automatic_planning_turns WHERE request_id = d.id)
            OR NOT ${outstandingAutomaticDecision("?2", "d.id")})`
        : open;
    const check =
      action === "answer" && cmd.choice !== null
        ? "AND json_array_length(d.proposal, '$.options') > ?"
        : action === "discuss"
          ? `AND NOT EXISTS (SELECT 1 FROM planning_jobs j
          WHERE j.decision_id = d.id AND j.status IN ('queued','active'))`
          : "";
    const status = {
      answer: "answered",
      decline: "declined",
      defer: "deferred",
      reconsider: "open",
      discuss: "open",
    }[action];
    writes.push(
      accept(
        `EXISTS (SELECT 1 FROM decisions d JOIN planning_goals g ON g.id = d.goal_id
        WHERE d.id = ?6 AND d.revision = ? AND g.project_id = ?2 AND ${state} ${check}
        ${action === "decline" || action === "defer" ? "" : `AND ${activeGoal}`}
        ${action === "answer" ? "AND d.implementation IS NULL" : ""})`,
        cmd.revision,
        ...(action === "answer" && cmd.choice !== null ? [cmd.choice] : []),
      ),
      db
        .prepare(
          `UPDATE decisions SET revision = ?, status = ?, updated_at = ?, deferred_until = ?
        WHERE id = ? AND changes() = 1`,
        )
        .bind(
          revision,
          status,
          now,
          action === "defer" ? now + deferMs : null,
          cmd.decisionId,
        ),
    );
    if (action !== "discuss")
      writes.push(
        db
          .prepare(
            `UPDATE planning_jobs SET status = 'superseded', lease_until = NULL
        WHERE decision_id = ? AND status IN ('active','queued','failed') AND changes() = 1`,
          )
          .bind(cmd.decisionId),
      );
    // A draft includes every saved direction on the goal. Fence old leases
    // as soon as that set changes, even if the new answer requests no draft.
    // Unclaimed manual drafts will read the new direction when claimed.
    if (action === "answer" || action === "reconsider")
      writes.push(
        db
          .prepare(
            `UPDATE planning_jobs SET status = 'superseded', lease_until = NULL
             WHERE implementation = 1 AND (status = 'active'
               OR (status IN ('queued','failed') AND ${answerDraft}))
               AND goal_id = (SELECT d.goal_id FROM decisions d
                 WHERE d.id = ?1 AND d.revision = ?2 AND d.implementation IS NULL
                 ${
                   action === "reconsider"
                     ? `AND (SELECT h.action FROM planning_history h
                   WHERE h.decision_id = d.id AND h.request_id <> ?3
                   ORDER BY h.rowid DESC LIMIT 1) = 'answer'`
                     : ""
                 })`,
          )
          .bind(
            cmd.decisionId,
            revision,
            ...(action === "reconsider" ? [requestId] : []),
          ),
      );
  }
  // An opted-in answer is itself the receipt for one goal-level draft.
  // Match its new revision instead of changes(): superseding a prior job
  // often updates zero rows. A concurrent plan must not roll back the answer.
  const jobIndex = writes.length;
  if (draftAfterAnswer) {
    writes.push(
      db
        .prepare(
          `INSERT INTO planning_jobs (request_id, project_id, goal_id, created_at,
          status, repository_url, base_branch, goal_revision, implementation)
         SELECT ?2, g.project_id, g.id, ?3, 'queued', ?4, ?5, g.revision, 1
         FROM decisions d JOIN planning_goals g ON g.id = d.goal_id
         JOIN automatic_planning_settings s ON s.project_id = g.project_id
         WHERE d.id = ?6 AND d.revision = ?7 AND s.enabled = 1
           AND json_extract(d.proposal, '$.productionReview') IS NULL
           AND json_array_length(${linkedTaskIds}) < ${goalTaskLimit}
           AND NOT EXISTS (SELECT 1 FROM planning_jobs busy WHERE busy.goal_id = g.id
             AND busy.decision_id IS NULL AND busy.status IN ('queued','active'))`,
        )
        .bind(
          actor.accountId,
          requestId,
          now,
          project.repositoryUrl,
          project.baseBranch,
          cmd.decisionId,
          revision,
        ),
    );
  } else if (enqueue) {
    const [source, id] =
      action === "plan" || action === "implement"
        ? [
            "FROM planning_goals g LEFT JOIN decisions d ON 0 WHERE g.id = ?5",
            cmd.goalId,
          ]
        : action === "discuss"
          ? [
              "FROM decisions d JOIN planning_goals g ON g.id = d.goal_id WHERE d.id = ?5",
              cmd.decisionId,
            ]
          : [
              `FROM planning_jobs j JOIN planning_goals g ON g.id = j.goal_id
           LEFT JOIN decisions d ON d.id = j.decision_id WHERE j.request_id = ?5`,
              cmd.jobId,
            ];
    writes.push(
      db
        .prepare(
          `INSERT INTO planning_jobs (request_id, project_id, goal_id, decision_id, created_at,
        status, repository_url, base_branch, goal_revision, decision_revision, implementation)
        SELECT ?1, g.project_id, g.id, d.id, ?2, 'queued', ?3, ?4, g.revision, d.revision,
          ${action === "retry" ? "j.implementation" : action === "implement" ? 1 : 0}
        ${source} AND changes() = 1`,
        )
        .bind(requestId, now, project.repositoryUrl, project.baseBranch, id),
    );
  }
  if (enqueue || draftAfterAnswer) {
    writes.push(
      db
        .prepare(
          `UPDATE planning_jobs SET status = 'superseded'
        WHERE status = 'failed' AND changes() = 1 AND EXISTS (
          SELECT 1 FROM planning_jobs new WHERE new.request_id = ?1
          AND new.goal_id = planning_jobs.goal_id AND new.decision_id IS planning_jobs.decision_id
        )`,
        )
        .bind(requestId),
    );
  }
  writes.push(
    db
      .prepare(
        `SELECT 1 FROM planning_history WHERE request_id = ? AND project_id = ? AND payload = ?
    AND EXISTS (${active.sql})`,
      )
      .bind(requestId, project.id, payload, ...active.bindings),
  );
  const result = await db.batch(writes);
  if (!result.at(-1)!.results.length) return "conflict";
  return (enqueue || draftAfterAnswer) && result[jobIndex]!.meta.changes === 1
    ? "queued"
    : "saved";
}
