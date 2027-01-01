import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";

export const maxProjectSessions = 4;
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

const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));
export const DeliveryCheck = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  result: Schema.Literals(["passed", "failed"]),
  candidateCommit: Schema.optionalKey(Commit),
});
export type DeliveryCheck = typeof DeliveryCheck.Type;
export const DeliveryRisks = Schema.Array(TaskRunSummary).check(
  Schema.isMaxLength(12),
);
const EvidenceUrl = DeploymentUrl.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password;
  }),
);
export const DeliveryDetails = Schema.Struct({
  approvalRequired: Schema.optionalKey(Schema.Literal(true)),
  summary: Schema.optionalKey(TaskRunSummary),
  candidateCommit: Schema.optionalKey(Commit),
  resultCommit: Schema.optionalKey(Commit),
  checks: Schema.optionalKey(
    Schema.Array(DeliveryCheck).check(Schema.isMaxLength(64)),
  ),
  unresolvedRisks: Schema.optionalKey(DeliveryRisks),
  previewUrl: Schema.optionalKey(EvidenceUrl),
  branchUrl: Schema.optionalKey(EvidenceUrl),
  liveUrl: Schema.optionalKey(EvidenceUrl),
  deploymentDetailsUrl: Schema.optionalKey(EvidenceUrl),
  reason: Schema.optionalKey(TaskRunSummary),
  releaseUnconfirmed: Schema.optionalKey(Schema.Boolean),
});
export type DeliveryDetails = typeof DeliveryDetails.Type;
const DeliveryAttemptKind = Schema.Literals(["implementation", "recovery"]);
const DeliveryOutcome = Schema.Literals([
  "failed",
  "branch-review",
  "deployed",
  "release-unconfirmed",
  "interrupted",
]);
export const DeliveryAttempt = Schema.Struct({
  ...DeliveryDetails.fields,
  runId: ItemId,
  attempt: DeliveryAttemptKind,
  startedAt: Schema.Int,
  finishedAt: Schema.NullOr(Schema.Int),
  outcome: Schema.NullOr(DeliveryOutcome),
});
export type DeliveryAttempt = typeof DeliveryAttempt.Type;
const delivery = Schema.optionalKey(
  Schema.Struct({
    ...DeliveryDetails.fields,
    attempt: Schema.optionalKey(DeliveryAttemptKind),
    confirmedFailure: Schema.optionalKey(Schema.Boolean),
  }),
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
export const TaskComplexity = Schema.Literals([
  "routine",
  "complex",
  "exceptional",
]);
export type TaskComplexity = typeof TaskComplexity.Type;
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
  complexity: Schema.optionalKey(TaskComplexity),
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
    phase: Schema.Literal("delivery-evidence"),
    attempt: DeliveryAttemptKind,
    evidence: DeliveryDetails,
    outcome: Schema.optionalKey(Schema.Literal("failed")),
  }),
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
    delivery,
    summary: Schema.optional(TaskRunSummary),
    reason: Schema.optional(TaskRunSummary),
    deploymentUrl: Schema.optional(DeploymentUrl),
  }),
  Schema.Struct({
    phase: Schema.Literal("finished"),
    outcome: Schema.Literal("published"),
    delivery,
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
