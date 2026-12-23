import {
  goalTaskLimit,
  isActiveGoal,
  type Decision,
  type DecisionsSnapshot,
  type Goal,
  type ReviewFinding,
} from "./decisions-contract.ts";
import {
  hasCurrentSupport,
  requirementEvidence,
} from "./requirement-evidence.ts";
import type { TaskRun, DeliveryAttempt } from "./task-run-contract.ts";

export type { ReviewFinding };

export const effectiveStatus = (d: Decision, now: number) =>
  d.status === "deferred" && d.deferredUntil !== null && d.deferredUntil <= now
    ? "open"
    : d.status;

export const draftProblems = {
  source: "The proposal has no verified source.",
  target: "The repository or base branch changed.",
  limit: "Unlink a task in Edit goal, then ask Oru for a new proposal.",
  goal: "The goal changed.",
  directions: "A saved direction changed.",
  prerequisites: "A prerequisite changed or left the project.",
} as const;

export const proposalLimit = (goal: Goal) =>
  goal.taskIds.length >= goalTaskLimit ? draftProblems.limit : null;

// Explain drift before the owner clicks. The Worker checks again when it
// accepts the approval. Labels and the selected filters confer no authority.
export function approvalIssue(data: DecisionsSnapshot, d: Decision) {
  const proposal = d.implementation;
  if (!proposal || !d.commit) return draftProblems.source;
  const project = data.projects.find((p) => p.id === d.projectId);
  if (
    proposal.repositoryUrl !== project?.repositoryUrl ||
    proposal.baseBranch !== project.baseBranch
  )
    return draftProblems.target;
  const goal = data.goals.find(
    (g) => g.id === d.goalId && g.projectId === d.projectId,
  );
  if (goal && !isActiveGoal(goal))
    return "Reactivate this goal in Plan before approving new work.";
  const limit = goal && proposalLimit(goal);
  if (limit) return limit;
  if (goal?.revision !== proposal.goalRevision) return draftProblems.goal;
  const answers = data.decisions.filter(
    (item) =>
      item.goalId === goal.id &&
      !item.implementation &&
      item.status === "answered",
  );
  if (
    answers.length !== proposal.directions.length ||
    proposal.directions.some(
      ({ id, revision }) =>
        !answers.some((item) => item.id === id && item.revision === revision),
    )
  )
    return draftProblems.directions;
  if (
    proposal.prerequisites.some(
      ({ id, revision }) =>
        !data.tasks.some(
          (task) =>
            task.projectId === d.projectId &&
            task.id === id &&
            task.revision === revision,
        ),
    )
  )
    return draftProblems.prerequisites;
  return null;
}

type ReviewTask = {
  id: string;
  title: string;
  status: string;
  hold?: string | null;
  latestRun?: TaskRun | null;
};

const releaseWarning =
  "The release is unconfirmed. Check the published state before retrying.";

export function taskBlocker(
  task: ReviewTask,
  now: number,
  failure?: string | null,
  unconfirmed = false,
): ReviewFinding | undefined {
  if (task.status !== "not-started" && task.status !== "in-progress") return;
  const run = task.latestRun;
  let detail: string;
  if (unconfirmed) detail = releaseWarning;
  else if (task.hold === "approval")
    detail =
      "The task no longer matches its approval. Review the scope and prerequisites before requeuing.";
  else if (task.hold === "prerequisites")
    detail = "A prerequisite is unfinished or unavailable.";
  else if (failure)
    detail =
      failure === "depth"
        ? "The runner could not claim this task because a database query exceeded the expression depth limit."
        : "The runner repeatedly failed to claim this task.";
  else if (run?.outcome?.endsWith("-failed"))
    detail = [
      `The last run failed during ${run.outcome.slice(0, -7)}.`,
      (run.reason || run.summary)?.slice(0, 300),
    ]
      .join(" ")
      .trim();
  else if (
    run &&
    !run.outcome &&
    run.expiresAt !== null &&
    run.expiresAt <= now
  )
    detail =
      "The runner lease expired. Check the last run and any published changes before retrying.";
  else return;
  return { kind: "blocker", taskId: task.id, title: task.title, detail };
}

export type DeliveryReview = {
  decisionId: string;
  title: string;
  outcome: DeliveryAttempt["outcome"];
  failedCheck: string | null;
  risk: string | null;
  missing: readonly string[];
};
export function deliveryFinding(
  review: DeliveryReview,
): ReviewFinding | undefined {
  const { decisionId, title, outcome, failedCheck, risk, missing } = review;
  const detail = [
    outcome === "release-unconfirmed" && releaseWarning,
    failedCheck && `Failed check · ${failedCheck}`,
    risk && `Unresolved risk · ${risk.slice(0, 300)}`,
    missing.length > 0 &&
      `No delivery evidence for the current wording of ${missing.length} requirement${missing.length === 1 ? "" : "s"}. ${missing.slice(0, 3).join(" · ")}`,
  ]
    .filter(Boolean)
    .join(" ");
  if (detail) return { kind: "evidence", decisionId, title, detail };
}

export function reviewGoal(
  data: DecisionsSnapshot,
  goal: Goal,
  now: number,
): readonly ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const decisions = data.decisions.filter(
    (d) => d.goalId === goal.id && d.projectId === goal.projectId,
  );
  const tasks = data.tasks.filter((t) => t.projectId === goal.projectId);
  for (const task of tasks) {
    if (!goal.taskIds.includes(task.id)) continue;
    const uncertain = decisions.some(
      (d) =>
        d.approvedTaskId === task.id &&
        d.deliveryAttempts?.at(-1)?.outcome === "release-unconfirmed",
    );
    const blocker = taskBlocker(task, now, task.claimFailure?.kind, uncertain);
    if (blocker) findings.push(blocker);
  }
  const deliveries: (Omit<DeliveryReview, "missing"> & {
    at: number;
    priority: number;
  })[] = [];
  for (const d of decisions) {
    if (!d.implementation) continue;
    const { title } = d.implementation;
    if (!d.approvedTaskId) {
      if (effectiveStatus(d, now) !== "open") continue;
      const detail = approvalIssue(data, d);
      if (detail)
        findings.push({ kind: "stale", decisionId: d.id, title, detail });
      continue;
    }
    const attempt = d.deliveryAttempts?.at(-1);
    const outcome = attempt?.outcome ?? null;
    if (
      outcome !== "deployed" &&
      outcome !== "branch-review" &&
      outcome !== "release-unconfirmed" &&
      !tasks.some((t) => t.id === d.approvedTaskId && t.status === "completed")
    )
      continue;
    const at = attempt?.startedAt ?? d.updatedAt;
    const failedCheck =
      attempt?.checks?.find((c) => c.result === "failed")?.name ?? null;
    const risk = attempt?.unresolvedRisks?.find((r) => r.trim()) ?? null;
    // An old caveat stays in History. Only an unconfirmed release
    // can displace newer evidence in the goal review.
    const priority = outcome === "release-unconfirmed" ? 0 : 1;
    deliveries.push({
      at,
      decisionId: d.id,
      title,
      outcome,
      failedCheck,
      risk,
      priority,
    });
  }
  const [latest] = deliveries.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.at - a.at ||
      a.decisionId.localeCompare(b.decisionId),
  );
  const evidence = requirementEvidence(goal, decisions);
  // A failed fixture is actionable even when a past delivery covers the wording.
  const failures = evidence.filter(
    ({ inspection }) =>
      inspection?.current && inspection.check?.result === "failed",
  );
  if (failures.length)
    findings.push({
      kind: "evidence",
      title:
        failures.length === 1
          ? "Worker test failed"
          : `Worker tests failed for ${failures.length} requirements`,
      detail: failures
        .slice(0, 3)
        .map(({ text }) => text)
        .join(" · "),
    });
  if (latest) {
    const missing = evidence
      .filter(
        ({ status, inspection }) =>
          status !== "delivered" && !hasCurrentSupport(inspection),
      )
      .map((r) => r.text);
    const finding = deliveryFinding({ ...latest, missing });
    if (finding) findings.push(finding);
  }
  return findings;
}
