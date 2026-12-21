import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";

export const taskRunHeartbeatMs = 20_000;
export const taskRunLeaseMs = 90_000;
export const latestTaskDeploymentPath = "/api/tasks/latest-deployment";
export const taskRunLeasesPath = "/api/tasks/run-leases";
export const TaskRunLease = Schema.Struct({
  taskId: ItemId,
  runId: ItemId,
  expiresAt: Schema.Int,
});
export type TaskRunLease = typeof TaskRunLease.Type;
export const TaskRunLeases = Schema.Array(TaskRunLease);
export const TaskRunLeaseChanged = Schema.Struct({
  kind: Schema.Literal("task-run-lease"),
  lease: TaskRunLease,
});
export const TaskDeployment = Schema.Struct({
  id: ItemId,
  finishedAt: Schema.Int,
  title: Schema.String,
});
export type TaskDeployment = typeof TaskDeployment.Type;

const activePhases = [
  "setup",
  "implementation",
  "waiting-to-publish",
  "checks",
  "deployment",
] as const;
export const taskRunPhases = [...activePhases, "finished"] as const;
const outcomes = [
  "deployed",
  "project-deployed",
  "setup-failed",
  "implementation-failed",
  "publish-failed",
  "checks-failed",
  "deployment-failed",
] as const;
export const TaskRunOutcome = Schema.Literals([...outcomes, "published"]);
export const TaskRunSummary = Schema.String.check(Schema.isMaxLength(2_000));
const DeploymentUrl = Schema.String.check(
  Schema.isMaxLength(2_048),
  Schema.makeFilter(
    (url) => URL.canParse(url) && new URL(url).protocol === "https:",
  ),
);

export const TaskRun = Schema.Struct({
  id: ItemId,
  phase: Schema.Literals(taskRunPhases),
  startedAt: Schema.Number,
  updatedAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  finishedAt: Schema.NullOr(Schema.Number),
  outcome: Schema.NullOr(TaskRunOutcome),
  summary: Schema.NullOr(TaskRunSummary),
  reason: Schema.NullOr(TaskRunSummary),
  deploymentUrl: Schema.NullOr(DeploymentUrl),
  reviewUrl: Schema.optionalKey(Schema.NullOr(DeploymentUrl)),
});
export type TaskRun = typeof TaskRun.Type;

export const taskRunClaimSources = ["ready-tag", "assignment"] as const;
// A runner must explicitly support the approval protocol. Older runners
// infer their release mode from the checkout and cannot enforce this limit.
export const TaskReleaseMode = Schema.Literals(["review", "deploy"]);
export const approvalProtocol = Schema.optionalKey(Schema.Literal(1));
export const TaskRunClaim = Schema.Struct({
  taskId: ItemId,
  revision: ItemId,
  runId: ItemId,
  projectId: Schema.optionalKey(Schema.NullOr(ItemId)),
  approvalProtocol,
  source: Schema.optionalKey(Schema.Literals(taskRunClaimSources)),
  repository: Schema.optionalKey(
    Schema.Struct({
      url: Schema.String.check(Schema.isMaxLength(2048)),
      baseBranch: Schema.String.check(Schema.isMaxLength(255)),
    }),
  ),
});
export const TaskRunClaimReceipt = Schema.Struct({
  revision: Schema.NullOr(ItemId),
  approvedRelease: Schema.optionalKey(TaskReleaseMode),
});
export const TaskApprovalCheck = Schema.Struct({
  taskId: ItemId,
  runId: ItemId,
  revision: ItemId,
  releaseMode: TaskReleaseMode,
});
export type TaskApprovalCheck = typeof TaskApprovalCheck.Type;
export const TaskApprovalResult = Schema.Struct({ allowed: Schema.Boolean });
export const TaskRunUpdate = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("implementation"),
    summary: Schema.optionalKey(TaskRunSummary),
  }),
  Schema.Struct({ phase: Schema.Literal("waiting-to-publish") }),
  Schema.Struct({
    phase: Schema.Literal("checks"),
    summary: Schema.optionalKey(TaskRunSummary),
  }),
  Schema.Struct({
    phase: Schema.Literal("deployment"),
    summary: Schema.optionalKey(TaskRunSummary),
  }),
  Schema.Struct({
    phase: Schema.Literal("heartbeat"),
    activePhase: Schema.Literals(activePhases),
    deploymentUrl: Schema.optional(DeploymentUrl),
    reason: Schema.optional(TaskRunSummary),
  }),
  Schema.Struct({
    phase: Schema.Literal("finished"),
    outcome: Schema.Literals(outcomes),
    summary: Schema.optional(TaskRunSummary),
    reason: Schema.optional(TaskRunSummary),
    deploymentUrl: Schema.optional(DeploymentUrl),
  }),
  Schema.Struct({
    phase: Schema.Literal("finished"),
    outcome: Schema.Literal("published"),
    summary: Schema.optionalKey(TaskRunSummary),
    reviewUrl: DeploymentUrl,
  }),
]);
export type TaskRunUpdate = typeof TaskRunUpdate.Type;
export const TaskRunUpdateReceipt = Schema.Struct({
  status: Schema.Literals(["updated", "stale", "completion-skipped"]),
});

export const isTaskRunInterrupted = (run: TaskRun, now: number) =>
  run.expiresAt !== null && run.expiresAt <= now;
