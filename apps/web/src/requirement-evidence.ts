import {
  type Decision,
  type Goal,
  type RequirementInspection,
  validInspectionCheck,
  validInspectionSources,
} from "./decisions-contract.ts";

type Status = "delivered" | "awaiting" | "stale" | "unreviewed";

export const hasCurrentSupport = (inspection?: RequirementInspection) =>
  inspection?.current === true &&
  inspection.status === "supported" &&
  (!inspection.check || inspection.check.result === "passed");

// Older approvals captured the entire goal for context. Only explicit
// selections can link their particular wording and version to a delivery.
export const requirementEvidence = (
  goal: Goal,
  decisions: readonly Decision[],
): readonly {
  text: string;
  status: Status;
  inspection: RequirementInspection | undefined;
}[] => {
  if (!goal.requirements.length) return [];
  const versions = new Map(
    goal.requirementVersions?.map(({ text, version }) => [text, version]),
  );
  const evidence = new Map<string, Status>();
  const previouslyScoped = new Set<string>();
  for (const decision of decisions) {
    const requirements = decision.implementation?.reviewedRequirements;
    if (
      decision.goalId !== goal.id ||
      decision.projectId !== goal.projectId ||
      !decision.approvedTaskId ||
      !requirements?.length ||
      decision.implementation?.requirementIndices?.length !==
        requirements.length
    )
      continue;
    const delivered = decision.deliveryAttempts?.some(
      ({ outcome }) => outcome === "branch-review" || outcome === "deployed",
    );
    for (const { text, version } of requirements) {
      previouslyScoped.add(text);
      // Legacy goals use their own ID for each original requirement.
      if ((versions.get(text) ?? goal.id) !== version) continue;
      if (delivered) evidence.set(text, "delivered");
      else if (!evidence.has(text)) evidence.set(text, "awaiting");
    }
  }
  return goal.requirements.map((text) => ({
    text,
    status:
      evidence.get(text) ??
      (previouslyScoped.has(text) ? "stale" : "unreviewed"),
    // Keep source inspections separate from the archive of actual runs.
    inspection: goal.inspections?.find(
      (item) =>
        item.text === text &&
        item.version === (versions.get(text) ?? goal.id) &&
        validInspectionSources(item) &&
        validInspectionCheck(item),
    ),
  }));
};
