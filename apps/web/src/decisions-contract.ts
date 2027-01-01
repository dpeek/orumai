import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { McpDiagnostic } from "./mcp-diagnostic.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import {
  requirementCheckIds,
  requirementChecks,
} from "./requirement-checks.ts";
import { Project } from "./task-projects-contract.ts";
import {
  DeliveryAttempt,
  TaskComplexity,
  TaskReleaseMode,
  TaskRun,
} from "./task-run-contract.ts";
import { TaskTitle } from "./tasks-contract.ts";

export const decisionsApi = "/api/decisions";
export const planningClaimApi = `${decisionsApi}/runner/claim` as const;
export const planningResultApi = `${decisionsApi}/runner/result` as const;
export const automaticPlanningApi = `${decisionsApi}/runner/automatic` as const;
export const planningQueued = "planning-queued";
export const decisionsChanged = "decisions.changed";
export const planningLeaseMs = 8 * 60_000;
export const planningVersionHeader = "x-orumai-planning-version";
export const goalTaskLimit = 50;

const text = (limit: number) =>
  Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(limit));
const unique = (values: readonly string[]) =>
  new Set(values).size === values.length;
const commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));
export const automaticPlanningPilot = (
  project: Pick<Project, "repositoryUrl">,
) => runnerRepositoryName(project.repositoryUrl) === "dpeek/orumai";
const record = {
  id: ItemId,
  projectId: ItemId,
  revision: ItemId,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
};
export const Horizon = Schema.Literals(["now", "next", "later"]);
export const GoalState = Schema.Literals([
  "active",
  "blocked",
  "achieved",
  "abandoned",
  "superseded",
]);
export type GoalState = typeof GoalState.Type;
export const isActiveGoal = (goal: {
  readonly state?: GoalState | undefined;
}) => !goal.state || goal.state === "active";
const noTask = Schema.Struct({
  reason: Schema.Literals(["satisfied", "blocked", "no-progress"]),
  summary: text(1000),
});
export const PlanningNote = Schema.Struct({ ...noTask.fields, commit });
export type PlanningNote = typeof PlanningNote.Type;
export const GoalFields = Schema.Struct({
  title: TaskTitle,
  brief: Schema.String.check(Schema.isMaxLength(8_000)),
  horizon: Horizon,
  state: Schema.optionalKey(GoalState),
  stateReason: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(1000)),
  ),
  requirements: Schema.Array(text(500)).check(
    Schema.isMaxLength(30),
    Schema.makeFilter(unique),
  ),
  taskIds: Schema.Array(ItemId).check(
    Schema.isMaxLength(goalTaskLimit),
    Schema.makeFilter(unique),
  ),
});
export type GoalFields = typeof GoalFields.Type;
const requirementTarget = {
  text: text(500),
  version: ItemId,
};
export const ReviewedRequirements = Schema.Array(
  Schema.Struct(requirementTarget),
).check(Schema.isMaxLength(30));
export type ReviewedRequirements = typeof ReviewedRequirements.Type;
// Codex can only inspect source. Only the runner may supply a fixture result,
// after matching the cited assertion to a case it ran on this commit.
const lineNumber = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 256_000 }),
);
const sourceLine = Schema.Struct({ path: text(500), line: lineNumber });
const fixtureCheck = Schema.Struct({
  id: Schema.Literals(requirementCheckIds),
  result: Schema.Literals(["passed", "failed", "unavailable"]),
});
const checkedCase = Schema.Struct({
  ...fixtureCheck.fields,
  firstLine: lineNumber,
  lastLine: lineNumber,
});
export type CheckedCase = typeof checkedCase.Type;
const inspection = {
  status: Schema.Literals(["supported", "gap", "uncertain"]),
  summary: text(500),
  code: sourceLine,
  test: Schema.NullOr(sourceLine),
};
export const inspectionLimit = 5;
const inspectionResult = Schema.Struct({
  target: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: inspectionLimit - 1 }),
  ),
  ...inspection,
});
const inspectionResults = Schema.Array(inspectionResult).check(
  Schema.isMaxLength(inspectionLimit),
);
const runnerInspections = Schema.Array(
  Schema.Struct({
    ...inspectionResult.fields,
    check: Schema.optionalKey(checkedCase),
  }),
).check(Schema.isMaxLength(inspectionLimit));
const inspectionTarget = Schema.Struct({
  goalId: ItemId,
  ...requirementTarget,
});
export type InspectionTarget = typeof inspectionTarget.Type;
export const RequirementInspection = Schema.Struct({
  ...requirementTarget,
  ...inspection,
  check: Schema.optionalKey(fixtureCheck),
  commit,
  at: Schema.Int,
  current: Schema.Boolean,
});
export type RequirementInspection = typeof RequirementInspection.Type;
export const validInspectionCheck = ({
  check,
  test,
}: Pick<RequirementInspection, "check" | "test">) =>
  !check || (test !== null && requirementChecks[check.id]?.file === test.path);
export const citesCheckedCase = (
  test: RequirementInspection["test"],
  check: CheckedCase,
) =>
  test !== null &&
  validInspectionCheck({ test, check }) &&
  test.line > check.firstLine &&
  test.line < check.lastLine;

const sourcePath = (path: string) =>
  path
    .split("/")
    .every(
      (part) =>
        !!part &&
        part !== "." &&
        part !== ".." &&
        !/[\\:#?\p{Cc}\p{Cs}]/u.test(part),
    ) && /\.(?:[cm]?[jt]sx?|swift|css|html|sql)$/iu.test(path);
const testPath = (path: string) =>
  /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^.]+$/iu.test(path) ||
  /Tests?\.swift$/u.test(path);
export const validInspectionSources = ({
  code,
  test,
  status,
}: Pick<RequirementInspection, "code" | "test" | "status">) =>
  sourcePath(code.path) &&
  !testPath(code.path) &&
  (test
    ? sourcePath(test.path) && testPath(test.path) && test.path !== code.path
    : status !== "supported");

export const Goal = Schema.Struct({
  ...record,
  ...GoalFields.fields,
  planningNote: Schema.optionalKey(PlanningNote),
  requirementVersions: Schema.optionalKey(ReviewedRequirements),
  inspections: Schema.optionalKey(Schema.Array(RequirementInspection)),
});
export type Goal = typeof Goal.Type;

const optionIndex = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 4 }),
);
const proposal = {
  question: text(300),
  rationale: text(2_000),
  options: Schema.Array(text(400)).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(5),
    Schema.makeFilter(unique),
  ),
  recommended: optionIndex,
  sources: Schema.Array(text(300)).check(Schema.isMaxLength(8)),
};
const validRecommendation = Schema.makeFilter(
  (p: { options: readonly string[]; recommended: number }) =>
    p.recommended < p.options.length,
);
export const Proposal = Schema.Struct(proposal).check(validRecommendation);
export type Proposal = typeof Proposal.Type;
// Only the Worker can tie a production review to an approved implementation.
export const StoredProposal = Schema.Struct({
  ...proposal,
  productionReview: Schema.optionalKey(ItemId),
}).check(validRecommendation);

const work = {
  title: TaskTitle,
  // Older runners and saved proposals can omit the estimate.
  complexity: Schema.optionalKey(TaskComplexity),
  scope: text(8000),
  productionChange: Schema.optionalKey(text(500)),
  exclusions: text(2000),
  checks: Schema.Array(text(500)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(12),
    Schema.makeFilter(unique),
  ),
};
// The model may suggest work. Only the runner reports the release mode and
// the Worker resolves IDs, revisions and the repository for the owner.
const requirementIndices = Schema.Array(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 29 })),
).check(
  Schema.isMaxLength(30),
  Schema.makeFilter(
    (values: readonly number[]) => new Set(values).size === values.length,
  ),
);
export const ImplementationDraft = Schema.Struct({
  ...work,
  requirementIndices,
  rationale: proposal.rationale,
  sources: proposal.sources,
  prerequisiteIds: Schema.Array(ItemId).check(
    Schema.isMaxLength(8),
    Schema.makeFilter(unique),
  ),
});
export type ImplementationDraft = typeof ImplementationDraft.Type;
const modelDraft = {
  ...ImplementationDraft.fields,
  complexity: TaskComplexity,
  productionChange: Schema.NullOr(text(500)),
};
const runnerDraft = {
  ...ImplementationDraft.fields,
  releaseMode: TaskReleaseMode,
};
type NextStep = {
  proposal: unknown;
  implementation?: unknown;
  noTask?: unknown;
};
const stepCount = ({ proposal, implementation, noTask }: NextStep) =>
  [proposal, implementation, noTask].filter(Boolean).length;
export const ImplementationAnswer = Schema.Struct({
  implementation: Schema.NullOr(Schema.Struct(modelDraft)),
  proposal: Schema.NullOr(Proposal),
  noTask: Schema.NullOr(noTask),
}).check(Schema.makeFilter((step) => stepCount(step) === 1));
export type ImplementationAnswer = typeof ImplementationAnswer.Type;
export const DirectionReference = Schema.Struct({
  id: ItemId,
  revision: ItemId,
});
export const Implementation = Schema.Struct({
  ...work,
  prerequisites: Schema.Array(
    Schema.Struct({ ...DirectionReference.fields, title: TaskTitle }),
  ).check(Schema.isMaxLength(8)),
  directions: Schema.Array(DirectionReference),
  goalRevision: ItemId,
  repositoryUrl: Schema.NonEmptyString,
  baseBranch: Schema.NonEmptyString,
  releaseMode: TaskReleaseMode,
  // Earlier approvals archived the entire goal for context. Only explicit
  // selection identifies versioned requirements included in the task.
  requirementIndices: Schema.optionalKey(requirementIndices),
  reviewedRequirements: Schema.optionalKey(ReviewedRequirements),
});
export type Implementation = typeof Implementation.Type;

export const implementationDescription = ({
  scope,
  exclusions,
  checks,
  productionChange,
}: Pick<
  Implementation,
  "scope" | "exclusions" | "checks" | "productionChange"
>) =>
  [
    scope,
    ...(productionChange
      ? [
          "## Separate production approval required",
          "Stage this change outside automatic deployment and leave it unapplied.",
          productionChange,
        ]
      : []),
    "## Out of scope",
    exclusions,
    "## Acceptance checks",
    checks.map((check) => "- " + check).join("\n"),
  ].join("\n\n");

export const DecisionEvent = Schema.Struct({
  kind: Schema.Literals([
    "approve",
    "answer",
    "decline",
    "defer",
    "reconsider",
    "discuss",
    "reply",
  ]),
  at: Schema.Int,
  choice: Schema.NullOr(optionIndex),
  text: Schema.String.check(Schema.isMaxLength(4_000)),
});
export type DecisionEvent = typeof DecisionEvent.Type;
export const Decision = Schema.Struct({
  ...record,
  ...StoredProposal.fields,
  goalId: ItemId,
  status: Schema.Literals(["open", "answered", "declined", "deferred"]),
  deferredUntil: Schema.NullOr(Schema.Int),
  events: Schema.Array(DecisionEvent),
  commit: Schema.NullOr(commit),
  implementation: Schema.optionalKey(Implementation),
  approvedTaskId: Schema.optionalKey(ItemId),
  deliveryAttempts: Schema.optionalKey(Schema.Array(DeliveryAttempt)),
}).check(validRecommendation);
export type Decision = typeof Decision.Type;

export const PlanningJob = Schema.Struct({
  implementation: Schema.optionalKey(Schema.Boolean),
  requestId: ItemId,
  goalId: ItemId,
  decisionId: Schema.NullOr(ItemId),
  status: Schema.Literals(["queued", "active", "failed"]),
  error: Schema.NullOr(Schema.String),
});
export type PlanningJob = typeof PlanningJob.Type;
const task = { id: ItemId, title: Schema.String, status: Schema.String };
export const DecisionsSnapshot = Schema.Struct({
  automaticPlanning: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        projectId: ItemId,
        enabled: Schema.Boolean,
        revision: Schema.NullOr(ItemId),
      }),
    ),
  ),
  projects: Schema.Array(Project),
  goals: Schema.Array(Goal),
  decisions: Schema.Array(Decision),
  tasks: Schema.Array(
    Schema.Struct({
      ...task,
      projectId: ItemId,
      revision: Schema.optionalKey(ItemId),
      hold: Schema.optionalKey(Schema.Literals(["approval", "prerequisites"])),
      claimFailure: Schema.optionalKey(
        Schema.Struct({
          ...McpDiagnostic.fields,
          at: Schema.Int,
          attempts: Schema.Int,
        }),
      ),
      latestRun: Schema.optionalKey(TaskRun),
    }),
  ),
  planning: Schema.Array(PlanningJob),
});
export type DecisionsSnapshot = typeof DecisionsSnapshot.Type;

const request = { requestId: ItemId };
const goal = { ...request, goalId: ItemId, revision: ItemId };
const decision = { ...request, decisionId: ItemId, revision: ItemId };
export const DecisionCommand = Schema.Union([
  Schema.Struct({
    ...request,
    action: Schema.Literal("setAutomaticPlanning"),
    projectId: ItemId,
    revision: Schema.NullOr(ItemId),
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    ...request,
    action: Schema.Literal("createGoal"),
    projectId: ItemId,
    ...GoalFields.fields,
  }),
  Schema.Struct({
    ...goal,
    action: Schema.Literal("updateGoal"),
    ...GoalFields.fields,
  }),
  Schema.Struct({
    ...request,
    action: Schema.Literal("propose"),
    goalId: ItemId,
    ...proposal,
  }).check(validRecommendation),
  Schema.Struct({
    ...decision,
    action: Schema.Literal("answer"),
    draftTask: Schema.optionalKey(Schema.Boolean),
    choice: Schema.NullOr(optionIndex),
    text: Schema.String.check(Schema.isMaxLength(4_000)),
  }).check(
    Schema.makeFilter(({ choice, text }) => choice !== null || !!text.trim()),
  ),
  Schema.Struct({
    ...decision,
    action: Schema.Literals(["decline", "defer", "reconsider"]),
  }),
  Schema.Struct({
    ...decision,
    action: Schema.Literal("discuss"),
    text: text(4_000),
  }),
  Schema.Struct({ ...goal, action: Schema.Literal("plan") }),
  Schema.Struct({ ...goal, action: Schema.Literal("implement") }),
  Schema.Struct({ ...decision, action: Schema.Literal("approve") }),
  Schema.Struct({ ...request, action: Schema.Literal("retry"), jobId: ItemId }),
]);
export type DecisionCommand = typeof DecisionCommand.Type;

const lease = { ...request, leaseId: ItemId };
const AutomaticSubject = Schema.Struct({
  goalId: ItemId,
  taskId: Schema.NullOr(ItemId),
});
export const AutomaticProposal = Schema.Struct({
  ...AutomaticSubject.fields,
  question: proposal.question,
  rationale: proposal.rationale,
  options: proposal.options,
  recommended: proposal.recommended,
}).check(validRecommendation);
// An idle check may find nothing worth surfacing. An inspection can
// accompany a single next step, or be the only result of the turn.
const automaticStep = {
  proposal: Schema.NullOr(AutomaticProposal),
  implementation: Schema.NullOr(
    Schema.Struct({ ...AutomaticSubject.fields, ...modelDraft }),
  ),
  noTask: Schema.NullOr(
    Schema.Struct({ ...AutomaticSubject.fields, ...noTask.fields }),
  ),
};
const atMostOneStep = Schema.makeFilter(
  (step: NextStep) => stepCount(step) <= 1,
);
export const AutomaticAnswer =
  Schema.Struct(automaticStep).check(atMostOneStep);
export const InspectionAnswer = Schema.Struct({
  ...automaticStep,
  inspections: inspectionResults,
}).check(atMostOneStep);
const ReviewFinding = Schema.Struct({
  kind: Schema.Literals(["blocker", "stale", "evidence"]),
  title: Schema.String,
  detail: Schema.String,
  decisionId: Schema.optionalKey(ItemId),
  taskId: Schema.optionalKey(ItemId),
});
export type ReviewFinding = typeof ReviewFinding.Type;
export const AutomaticPlanningClaim = Schema.Struct({
  ...lease,
  project: Project,
  commit,
  goals: Schema.Array(Goal),
  inspectionTargets: Schema.optionalKey(
    Schema.Array(inspectionTarget).check(Schema.isMaxLength(inspectionLimit)),
  ),
  subjects: Schema.Array(
    Schema.Struct({
      ...AutomaticSubject.fields,
      canDraft: Schema.optionalKey(Schema.Boolean),
      review: Schema.optionalKey(ReviewFinding),
    }),
  ),
  directions: Schema.Array(
    Schema.Struct({
      ...DirectionReference.fields,
      goalId: ItemId,
      question: proposal.question,
      answer: Schema.NullOr(Schema.String),
      note: Schema.String,
    }),
  ),
  tasks: Schema.Array(
    Schema.Struct({
      ...task,
      revision: ItemId,
      description: Schema.String,
      hold: Schema.NullOr(Schema.Literals(["approval", "prerequisites"])),
      prerequisites: Schema.Array(
        Schema.Struct({ ...task, revision: Schema.NullOr(ItemId) }),
      ),
      latestRun: Schema.NullOr(TaskRun),
    }),
  ),
});
export type AutomaticPlanningClaim = typeof AutomaticPlanningClaim.Type;
export const AutomaticPlanningRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("check"),
    project: Project,
    commit: Schema.optionalKey(commit),
  }),
  Schema.Struct({ action: Schema.Literal("start"), project: Project, commit }),
  Schema.Struct({
    ...lease,
    action: Schema.Literal("finish"),
    commit,
    proposal: automaticStep.proposal,
    implementation: Schema.optionalKey(
      Schema.Struct({ ...AutomaticSubject.fields, ...runnerDraft }),
    ),
    noTask: Schema.optionalKey(
      Schema.Struct({
        ...AutomaticSubject.fields,
        reason: Schema.Literals(["satisfied", "blocked"]),
        summary: noTask.fields.summary,
      }),
    ),
    inspections: Schema.optionalKey(runnerInspections),
  }).check(atMostOneStep),
  Schema.Struct({ ...lease, action: Schema.Literal("failed") }),
]);
export type AutomaticPlanningRequest = typeof AutomaticPlanningRequest.Type;
export const PlanningClaim = Schema.Struct({
  ...lease,
  implementation: Schema.optionalKey(Schema.Boolean),
  project: Project,
  goal: Goal,
  decisions: Schema.Array(Decision),
  decisionId: Schema.NullOr(ItemId),
  tasks: Schema.Array(
    Schema.Struct({ ...task, revision: Schema.optionalKey(ItemId) }),
  ),
  documents: Schema.Array(
    Schema.Struct({ id: ItemId, title: Schema.String, excerpt: Schema.String }),
  ),
});
export type PlanningClaim = typeof PlanningClaim.Type;
export const PlanningResult = Schema.Union([
  Schema.Struct({
    ...lease,
    outcome: Schema.Literal("failed"),
    error: text(500),
  }),
  Schema.Struct({
    ...lease,
    outcome: Schema.Literal("completed"),
    commit,
    proposal: Schema.NullOr(Proposal),
    reply: Schema.NullOr(text(4000)),
    noTask: Schema.optionalKey(noTask),
    implementation: Schema.optionalKey(Schema.Struct(runnerDraft)),
  }).check(
    Schema.makeFilter(
      ({ proposal, reply, implementation, noTask }) =>
        [proposal, reply, implementation, noTask].filter(Boolean).length === 1,
    ),
  ),
]);
export type PlanningResult = typeof PlanningResult.Type;
