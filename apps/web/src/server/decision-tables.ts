import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { taskProjects } from "./task-tables.ts";
import { accounts } from "./database.ts";

// The owning account and its private initial workspace come from the original
// project, never a workspace copy. No planning rows enter the shared item feed.
const project = () =>
  text("project_id")
    .notNull()
    .references(() => taskProjects.id, { onDelete: "cascade" });
const version = () => ({
  revision: text().notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const planningGoals = sqliteTable(
  "planning_goals",
  {
    id: text().primaryKey(),
    projectId: project(),
    fields: text().notNull(),
    ...version(),
  },
  (t) => [index("planning_goals_project").on(t.projectId)],
);

const goal = () =>
  text("goal_id")
    .notNull()
    .references(() => planningGoals.id, { onDelete: "cascade" });

export const decisions = sqliteTable(
  "decisions",
  {
    id: text().primaryKey(),
    goalId: goal(),
    proposal: text().notNull(),
    implementation: text(),
    commit: text("commit_sha"),
    status: text().notNull(),
    deferredUntil: integer("deferred_until"),
    ...version(),
  },
  (t) => [index("decisions_goal").on(t.goalId)],
);

// Keep accepted commands and Oru replies immutable, including superseded
// answers. The request key doubles as a receipt for lost browser responses.
export const planningHistory = sqliteTable(
  "planning_history",
  {
    requestId: text("request_id").primaryKey(),
    projectId: project(),
    decisionId: text("decision_id"),
    action: text().notNull(),
    payload: text().notNull(),
    at: integer().notNull(),
  },
  (t) => [
    index("planning_history_project").on(t.projectId, t.at),
    index("planning_history_decision").on(t.decisionId),
  ],
);

export const planningJobs = sqliteTable(
  "planning_jobs",
  {
    requestId: text("request_id").primaryKey(),
    projectId: project(),
    goalId: goal(),
    decisionId: text("decision_id").references(() => decisions.id, {
      onDelete: "cascade",
    }),
    createdAt: integer("created_at").notNull(),
    status: text().notNull(),
    leaseId: text("lease_id"),
    leaseTokenId: text("lease_token_id"),
    leaseUntil: integer("lease_until"),
    repositoryUrl: text("repository_url").notNull(),
    baseBranch: text("base_branch").notNull(),
    goalRevision: text("goal_revision").notNull(),
    implementation: integer({ mode: "boolean" }).notNull().default(false),
    proposalContext: text("proposal_context"),
    decisionRevision: text("decision_revision"),
    error: text(),
  },
  (t) => [
    index("planning_jobs_queue").on(t.status, t.createdAt),
    uniqueIndex("planning_jobs_active")
      .on(t.projectId)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex("planning_jobs_goal")
      .on(t.goalId)
      .where(
        sql`${t.decisionId} IS NULL AND ${t.status} IN ('queued', 'active')`,
      ),
    uniqueIndex("planning_jobs_reply")
      .on(t.decisionId)
      .where(sql`${t.status} IN ('queued', 'active')`),
  ],
);

export const automaticPlanningSettings = sqliteTable(
  "automatic_planning_settings",
  {
    projectId: project().primaryKey(),
    enabled: integer({ mode: "boolean" }).notNull(),
    revision: text().notNull(),
  },
);

// The reservation survives failures, expired leases, and restarts. A turn's
// request ID is also the ID of the proposal it produces, if any.
export const automaticPlanningTurns = sqliteTable(
  "automatic_planning_turns",
  {
    requestId: text("request_id").primaryKey(),
    projectId: project(),
    day: integer().notNull(), // UTC day for reporting. Multiple turns can share it.
    startedAt: integer("started_at").notNull(),
    leaseId: text("lease_id").notNull(),
    tokenId: text("token_id").notNull(),
    settingsRevision: text("settings_revision").notNull(),
    repositoryUrl: text("repository_url").notNull(),
    baseBranch: text("base_branch").notNull(),
    commit: text("commit_sha").notNull(),
    evidence: text().notNull(),
    outcome: text(),
    subjectId: text("subject_id"),
    subjectEvidence: text("subject_evidence"),
    inspections: text(),
  },
  (t) => [
    index("automatic_planning_turns_started").on(t.projectId, t.startedAt),
  ],
);

// The approval is retained when the task is removed. An old offer can never
// create a second task, and a reused task ID cannot inherit its authority.
export const taskApprovals = sqliteTable("task_approvals", {
  taskId: text("task_id").primaryKey(),
  decisionId: text("decision_id").notNull().unique(),
  projectId: text("project_id").notNull(),
  taskRevision: text("task_revision").notNull(),
  decisionRevision: text("decision_revision").notNull(),
  repositoryUrl: text("repository_url").notNull(),
  baseBranch: text("base_branch").notNull(),
  releaseMode: text("release_mode", { enum: ["review", "deploy"] }).notNull(),
  prerequisiteIds: text("prerequisite_ids").notNull(),
  approvedAt: integer("approved_at").notNull(),
  actorId: text("actor_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
});

// Keep delivery evidence with the decision even if the task is replaced or removed.
export const decisionDeliveryAttempts = sqliteTable(
  "decision_delivery_attempts",
  {
    decisionId: text("decision_id")
      .notNull()
      .references(() => decisions.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    attempt: text().notNull(),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    outcome: text(),
    evidence: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.decisionId, t.runId, t.attempt] })],
);
