import { expect, it } from "@effect/vitest";
import { reviewGoal } from "./backlog-review.ts";
import { requirementEvidence } from "./requirement-evidence.ts";
import type {
  Decision,
  DecisionsSnapshot,
  Goal,
  RequirementInspection,
} from "./decisions-contract.ts";
import type { DeliveryAttempt, TaskRun } from "./task-run-contract.ts";

const id = () => crypto.randomUUID();
const project = {
  id: id(),
  name: "Library",
  repositoryUrl: "https://github.com/example/library",
  baseBranch: "main",
};
const task = {
  id: id(),
  projectId: project.id,
  title: "Include linked files",
  status: "not-started",
};
const requirement = { text: "Show each file once", version: id() };
const goal: Goal = {
  id: id(),
  projectId: project.id,
  revision: id(),
  createdAt: 1,
  updatedAt: 1,
  title: "Find files",
  brief: "",
  horizon: "now",
  taskIds: [task.id],
  requirements: [requirement.text],
  requirementVersions: [requirement],
};
const draft: Decision = {
  id: id(),
  goalId: goal.id,
  projectId: project.id,
  revision: id(),
  createdAt: 2,
  updatedAt: 2,
  question: "Include linked files?",
  options: ["Include", "Skip"],
  recommended: 0,
  rationale: "Find relevant files.",
  sources: [],
  status: "open",
  deferredUntil: null,
  events: [],
  commit: "a".repeat(40),
  implementation: {
    title: task.title,
    scope: "Search linked files.",
    exclusions: "Leave saved searches alone.",
    checks: [requirement.text],
    goalRevision: goal.revision,
    repositoryUrl: project.repositoryUrl,
    baseBranch: project.baseBranch,
    releaseMode: "deploy",
    directions: [],
    prerequisites: [],
    requirementIndices: [0],
    reviewedRequirements: [requirement],
  },
};
const approved: Decision = {
  ...draft,
  status: "answered",
  approvedTaskId: task.id,
};
const receipt = (...deliveryAttempts: DeliveryAttempt[]): Decision => ({
  ...approved,
  deliveryAttempts,
});
const delivered: DeliveryAttempt = {
  runId: id(),
  attempt: "implementation",
  startedAt: 3,
  finishedAt: 4,
  outcome: "deployed",
};
const done = { ...task, status: "completed" };
const run: TaskRun = {
  id: id(),
  phase: "implementation",
  startedAt: 10,
  updatedAt: 20,
  expiresAt: 100,
  finishedAt: null,
  outcome: null,
  summary: null,
  reason: null,
  deploymentUrl: null,
};
const review = (
  tasks: DecisionsSnapshot["tasks"],
  decisions: readonly Decision[] = [],
  current = goal,
) =>
  reviewGoal(
    { projects: [project], goals: [current], tasks, decisions, planning: [] },
    current,
    100,
  );

it("reports one blocker per linked task for holds, failed claims and failed runs", () => {
  const latestRun: TaskRun = {
    ...run,
    phase: "finished",
    expiresAt: null,
    finishedAt: 20,
    outcome: "checks-failed",
    reason: "Duplicate matches",
  };
  const claimFailure = {
    kind: "depth",
    attempts: 1,
    at: 5,
    reference: id(),
  } as const;
  const blocked: DecisionsSnapshot["tasks"] = [
    { ...task, hold: "approval" },
    { ...task, hold: "prerequisites", latestRun },
    { ...task, claimFailure },
    { ...task, latestRun },
  ];
  for (const item of blocked) {
    expect(review([item], [approved])).toMatchObject([
      { kind: "blocker", taskId: task.id },
    ]);
  }
  expect(review([{ ...done, latestRun }])).toEqual([]);
});

it("only flags an in-progress run once its lease expires", () => {
  const active = { ...task, status: "in-progress" };
  expect(review([active])).toEqual([]);
  expect(
    review([{ ...active, latestRun: { ...run, expiresAt: 101 } }]),
  ).toEqual([]);
  expect(review([{ ...active, latestRun: run }])).toMatchObject([
    { kind: "blocker", taskId: task.id },
  ]);
});

it("excludes unlinked tasks and records belonging to another goal or project", () => {
  const blocked = { ...task, hold: "approval" } as const;
  expect(
    review(
      [
        { ...blocked, id: id() },
        { ...blocked, projectId: id() },
      ],
      [
        { ...draft, projectId: id() },
        { ...draft, goalId: id() },
      ],
      { ...goal, revision: id() },
    ),
  ).toEqual([]);
});

it("only flags a stale draft while the owner can review it", () => {
  const changed = { ...goal, revision: id() };
  const deferred = {
    ...draft,
    status: "deferred",
    deferredUntil: 101,
  } as const;
  expect(review([], [draft])).toEqual([]);
  expect(
    review([], [deferred, { ...draft, id: id(), status: "declined" }], changed),
  ).toEqual([]);
  expect(
    review([], [{ ...deferred, deferredUntil: 100 }], changed),
  ).toMatchObject([{ kind: "stale", decisionId: draft.id }]);
});

it("waits for completed work then requires a receipt for the exact requirement version", () => {
  expect(review([task], [approved])).toEqual([]);
  expect(review([done], [approved])).toMatchObject([{ kind: "evidence" }]);
  const recorded = receipt(delivered);
  expect(review([done], [recorded])).toEqual([]);
  const restored = {
    ...goal,
    requirementVersions: [{ ...requirement, version: id() }],
  };
  expect(review([done], [recorded], restored)).toMatchObject([
    { kind: "evidence" },
  ]);
  const branch = receipt({ ...delivered, outcome: "branch-review" });
  expect(review([done], [branch])).toEqual([]);
});

it("attributes delivery only to the selected subset and keeps older whole-goal approvals as context", () => {
  const extra = { text: "Preserve saved filters", version: id() };
  const current = {
    ...goal,
    requirements: [requirement.text, extra.text],
    requirementVersions: [requirement, extra],
  };
  const recorded = receipt(delivered);
  const { requirementIndices: _, ...oldDraft } = recorded.implementation!;
  const old = {
    ...recorded,
    implementation: { ...oldDraft, reviewedRequirements: [requirement, extra] },
  };
  const empty = {
    ...recorded,
    implementation: {
      ...oldDraft,
      requirementIndices: [],
      reviewedRequirements: [],
    },
  };
  for (const d of [old, empty]) {
    expect(requirementEvidence(current, [d]).map((e) => e.status)).toEqual([
      "unreviewed",
      "unreviewed",
    ]);
    expect(review([done], [d], current)[0]?.detail).toContain("2 requirements");
  }
  expect(
    requirementEvidence(current, [old, empty, recorded]).map((e) => e.status),
  ).toEqual(["delivered", "unreviewed"]);
  const [gap] = review([done], [recorded], current);
  expect(gap?.detail).toContain(extra.text);
  expect(gap?.detail).not.toContain(requirement.text);
});

it("prefers the latest delivery over stale risks but keeps unconfirmed releases visible", () => {
  const risk = receipt({ ...delivered, unresolvedRisks: ["Check mobile"] });
  const newer = {
    ...receipt({ ...delivered, startedAt: 6, finishedAt: 7 }),
    id: id(),
  };
  expect(review([done], [risk, newer])).toEqual([]);
  const open = receipt({ ...delivered, outcome: "release-unconfirmed" });
  expect(review([done], [open, newer])[0]?.detail).toContain("unconfirmed");
});

it("clears a gap only for current source and test evidence on the exact requirement", () => {
  const supported: RequirementInspection = {
    ...requirement,
    commit: "a".repeat(40),
    current: true,
    at: 6,
    status: "supported",
    summary: "Results are deduplicated by file ID.",
    code: { path: "search.ts", line: 8 },
    test: { path: "search.test.ts", line: 10 },
  };
  const inspected = { ...goal, inspections: [supported] };
  expect(review([done], [approved], inspected)).toEqual([]);
  for (const patch of [
    { current: false },
    { version: id() },
    { text: "Keep duplicate matches" },
    { status: "gap" },
    { status: "uncertain" },
    { test: null },
    { code: { path: "../search.ts", line: 8 } },
  ] as const) {
    expect(
      review([done], [approved], {
        ...goal,
        inspections: [{ ...supported, ...patch }],
      }),
    ).toMatchObject([{ kind: "evidence" }]);
  }
  const failed = receipt({ ...delivered, outcome: "release-unconfirmed" });
  expect(review([done], [failed], inspected)[0]?.detail).toContain(
    "unconfirmed",
  );
  const risk = receipt({ ...delivered, unresolvedRisks: ["Check mobile"] });
  expect(review([done], [risk], inspected)[0]?.detail).toContain(
    "Check mobile",
  );
});

it("keeps missing evidence open when a fixture fails or has no result", () => {
  const inspected: RequirementInspection = {
    ...requirement,
    commit: "a".repeat(40),
    current: true,
    at: 6,
    status: "supported",
    summary: "The source supports the requirement.",
    code: { path: "apps/web/src/server/automatic-planning.ts", line: 15 },
    test: { path: "apps/web/src/server/decisions.test.ts", line: 1684 },
    check: { id: "planning-race", result: "passed" },
  };
  const findings = (
    patch: Partial<RequirementInspection>,
    decision = approved,
  ) =>
    review([done], [decision], {
      ...goal,
      inspections: [{ ...inspected, ...patch }],
    });
  expect(findings({})).toEqual([]);
  const missing = { kind: "evidence", decisionId: approved.id };
  expect(findings({ current: false })).toMatchObject([missing]);
  expect(findings({ status: "gap" })).toMatchObject([missing]);
  expect(
    findings({ test: { path: "other.test.ts", line: 1684 } }),
  ).toMatchObject([missing]);
  expect(
    findings({ check: { id: "planning-race", result: "unavailable" } }),
  ).toMatchObject([missing]);
  const check = { id: "planning-race", result: "failed" } as const;
  const failure = {
    kind: "evidence",
    title: "Worker test failed",
    detail: requirement.text,
  };
  expect(findings({ check })).toMatchObject([failure, missing]);
  expect(findings({ check }, receipt(delivered))).toMatchObject([failure]);
  expect(findings({ check, current: false }, receipt(delivered))).toEqual([]);
  expect(findings({ check, version: id() }, receipt(delivered))).toEqual([]);
});

it("surfaces outstanding risks and clears them after a successful recovery", () => {
  const risk = "Mobile flow untested";
  const unresolved = { ...delivered, unresolvedRisks: [risk] };
  const finding = review([done], [receipt(unresolved)]);
  expect(finding).toMatchObject([
    { kind: "evidence", decisionId: approved.id },
  ]);
  expect(finding[0]?.detail).toContain(risk);
  const failed: DeliveryAttempt = {
    ...unresolved,
    outcome: "release-unconfirmed",
  };
  expect(review([], [receipt(failed)])).toMatchObject([{ kind: "evidence" }]);
  const recovery: DeliveryAttempt = {
    ...delivered,
    attempt: "recovery",
    startedAt: 5,
    finishedAt: 6,
  };
  expect(review([done], [receipt(failed, recovery)])).toEqual([]);
});
