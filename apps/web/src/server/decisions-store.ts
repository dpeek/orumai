import type {
  D1Database,
  D1PreparedStatement,
} from "@cloudflare/workers-types";
import { Schema } from "effect";
import { instanceOwnerId } from "../auth-contract.ts";
import {
  GoalFields,
  Proposal,
  type Decision,
  type DecisionCommand,
  type DecisionEvent,
  type DecisionsSnapshot,
  type Goal,
  type PlanningJob,
} from "../decisions-contract.ts";
import { runnerRepositoryName } from "../project-chat-contract.ts";
import { Project } from "../task-projects-contract.ts";
import { validItemId } from "./items-store.ts";
import { initialWorkspace } from "./soup-scope.ts";
import { runnerProject } from "./task-projects-store.ts";
import {
  activeWorkspaceActor,
  workspaceContentAccess,
  type WorkspaceActor,
} from "./workspace-access.ts";

// ?1 is always the instance owner. An item or project mirrored into another
// workspace has no bearing on the owner's private planning records.
export const ownsPlanningProject = (id: string) =>
  `${runnerProject(id)} AND ${workspaceContentAccess(`(${initialWorkspace})`, "?1", false)}`;

// A task can move after a goal was saved. Use the current project for
// both rendering the links and validating them on the next edit.
const linkedTask = (project: string) => `EXISTS (
  SELECT 1 FROM workspace_tasks t
  JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
  WHERE t.workspace_id = (${initialWorkspace}) AND t.item_id = selected.value AND t.project_id = ${project}
)`;

type Task = DecisionsSnapshot["tasks"][number];
type GoalRow = Omit<Goal, keyof GoalFields> & { fields: string };
type QuestionRow = Omit<Decision, keyof Proposal | "events"> & {
  proposal: string;
};
type EventRow = DecisionEvent & { decisionId: string };

const decodeGoal = Schema.decodeUnknownSync(Schema.fromJsonString(GoalFields));
const decodeProposal = Schema.decodeUnknownSync(
  Schema.fromJsonString(Proposal),
);
const deferMs = 24 * 60 * 60 * 1000;
const expired = "Planning timed out. Try again.";
const changedProject =
  "The project repository or branch changed. Review it before retrying.";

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
  const [catalog, goals, decisions, history, jobs, tasks] = await db.batch([
    query("SELECT * FROM projects ORDER BY name COLLATE NOCASE, id"),
    query(`SELECT id, project_id AS projectId, revision, created_at AS createdAt, updated_at AS updatedAt,
             json_set(fields, '$.taskIds', (SELECT json_group_array(selected.value)
               FROM json_each(g.fields, '$.taskIds') selected WHERE ${linkedTask("g.project_id")})) AS fields
           FROM goals g ORDER BY updated_at DESC, id`),
    query(`SELECT d.id, g.project_id AS projectId, d.goal_id AS goalId, d.revision, d.proposal,
             d.created_at AS createdAt, d.updated_at AS updatedAt, d.status, d.deferred_until AS deferredUntil,
             d.commit_sha AS "commit"
           FROM decisions d JOIN goals g ON g.id = d.goal_id ORDER BY d.updated_at DESC, d.id`),
    query(`SELECT h.decision_id AS decisionId, h.at, h.action AS kind,
             json_extract(h.payload, '$.choice') AS choice, coalesce(json_extract(h.payload, '$.text'), '') AS text
           FROM planning_history h JOIN decisions d ON d.id = h.decision_id
           JOIN goals g ON g.id = d.goal_id AND g.project_id = h.project_id
           ORDER BY h.rowid`),
    ...(runner
      ? []
      : [
          query(`SELECT j.request_id AS requestId, j.goal_id AS goalId, j.decision_id AS decisionId,
                j.status, j.error, j.lease_until AS leaseUntil,
                (p.repositoryUrl <> j.repository_url OR p.baseBranch <> j.base_branch) AS changed
             FROM planning_jobs j JOIN projects p ON p.id = j.project_id
             WHERE j.status IN ('queued','active','failed') ORDER BY j.created_at, j.request_id`),
          query(`SELECT t.project_id AS projectId, i.id, i.title, t.status
             FROM workspace_tasks t JOIN projects p ON p.id = t.project_id
             JOIN workspace_items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id AND i.kind = 'task'
             WHERE t.workspace_id = (${initialWorkspace}) AND ${validItemId("i.id")}
             ORDER BY i.updated_at DESC, i.id`),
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
  type JobRow = PlanningJob & { leaseUntil: number | null; changed: number };
  return {
    projects,
    goals: visibleGoals.map(({ fields, ...g }) => ({
      ...g,
      ...decodeGoal(fields),
    })),
    decisions: (decisions!.results as QuestionRow[])
      .filter((d) => goalIds.has(d.goalId))
      .map(({ proposal, ...d }) => ({
        ...d,
        ...decodeProposal(proposal),
        events: events.get(d.id) ?? [],
        ...(d.deferredUntil !== null && d.deferredUntil <= now
          ? { status: "open" as const, deferredUntil: null }
          : {}),
      })),
    tasks: ((tasks?.results ?? []) as Task[]).filter((t) =>
      projectIds.has(t.projectId),
    ),
    planning: ((jobs?.results ?? []) as JobRow[])
      .filter((j) => goalIds.has(j.goalId))
      .map(({ leaseUntil, changed, ...job }) => {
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
  target: { goalId: string } | { commit: string },
) =>
  db
    .prepare(
      `INSERT INTO decisions (id, goal_id, revision, proposal, status, created_at, updated_at, commit_sha)
  SELECT ?1, coalesce(?2, (SELECT goal_id FROM planning_jobs WHERE request_id = ?1)),
    ?3, ?4, 'open', ?5, ?5, ?6 WHERE changes() = 1`,
    )
    .bind(
      id,
      "goalId" in target ? target.goalId : null,
      crypto.randomUUID(),
      JSON.stringify(Schema.decodeUnknownSync(Proposal)(input)),
      now,
      "commit" in target ? target.commit : null,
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

export async function applyDecision(
  db: D1Database,
  actor: WorkspaceActor,
  cmd: DecisionCommand,
): Promise<"saved" | "queued" | "conflict"> {
  if (actor.accountId !== instanceOwnerId) return "conflict";
  const project = await projectFor(db, cmd);
  if (!project) return "conflict";
  const now = Date.now();
  const revision = crypto.randomUUID();
  const { action, requestId } = cmd;
  const payload = JSON.stringify(cmd);
  const active = activeWorkspaceActor(actor);
  const enqueue =
    action === "discuss" || action === "plan" || action === "retry";
  // The history insert is the compare-and-swap. All following writes are
  // conditional on the preceding statement having changed exactly one row.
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
  const writes: D1PreparedStatement[] = [expirePlanningJobs(db, now)];
  if (action === "createGoal" || action === "updateGoal") {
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
      writes.push(
        accept(
          `${taskCheck} AND EXISTS (SELECT 1 FROM planning_goals WHERE project_id = ?2 AND id = ? AND revision = ?)`,
          tasks,
          cmd.goalId,
          cmd.revision,
        ),
        db
          .prepare(
            `UPDATE planning_goals SET revision = ?, fields = ?, updated_at = ?
          WHERE id = ? AND changes() = 1`,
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
        "EXISTS (SELECT 1 FROM planning_goals WHERE id = ? AND project_id = ?2)",
        cmd.goalId,
      ),
      insertDecision(db, requestId, cmd, now, { goalId: cmd.goalId }),
    );
  } else if (action === "plan") {
    writes.push(
      accept(
        `EXISTS (SELECT 1 FROM planning_goals g
      WHERE g.id = ? AND g.revision = ? AND g.project_id = ?2 AND NOT EXISTS (
        SELECT 1 FROM planning_jobs j WHERE j.goal_id = g.id AND j.decision_id IS NULL
          AND j.status IN ('queued','active')
      ))`,
        cmd.goalId,
        cmd.revision,
      ),
    );
  } else if (action === "retry") {
    writes.push(
      accept(
        `EXISTS (SELECT 1 FROM planning_jobs j
      WHERE j.request_id = ? AND j.project_id = ?2 AND j.status = 'failed')`,
        cmd.jobId,
      ),
    );
  } else {
    const open =
      "(d.status = 'open' OR (d.status = 'deferred' AND d.deferred_until <= ?9))";
    const state = action === "reconsider" ? `NOT ${open}` : open;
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
        WHERE d.id = ?6 AND d.revision = ? AND g.project_id = ?2 AND ${state} ${check})`,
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
  }
  if (enqueue) {
    const [source, id] =
      action === "plan"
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
        status, repository_url, base_branch, goal_revision, decision_revision)
        SELECT ?1, g.project_id, g.id, d.id, ?2, 'queued', ?3, ?4, g.revision, d.revision
        ${source} AND changes() = 1`,
        )
        .bind(requestId, now, project.repositoryUrl, project.baseBranch, id),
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
  return enqueue && result[1]!.results.length ? "queued" : "saved";
}
