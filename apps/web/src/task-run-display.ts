import { circleXIconPaths, cloudIconPaths, linkIconPaths } from "@orumai/ui";
import { previewDetails } from "./task-run-preview.ts";
import { isTaskRunInterrupted, type TaskRun } from "./task-run-contract.ts";

const runPhaseLabels = {
  setup: "Setting up",
  implementation: "Agent working",
  "waiting-to-publish": "Waiting to publish",
  checks: "Running checks",
  deployment: "Waiting for deploy",
} satisfies Record<Exclude<TaskRun["phase"], "finished">, string>;
const runOutcomeLabels = {
  deployed: "Deployed",
  "project-deployed": "Deployed",
  published: "Published for review",
  "setup-failed": "Setup failed",
  "implementation-failed": "Implementation failed",
  "publish-failed": "Publish failed",
  "checks-failed": "Checks failed",
  "deployment-failed": "Deployment failed",
  interrupted: "Run interrupted",
} satisfies Record<NonNullable<TaskRun["outcome"]> | "interrupted", string>;

export const runReason = (run: TaskRun, now: number) =>
  run.reason ??
  (isTaskRunInterrupted(run, now)
    ? "The runner stopped reporting activity."
    : null);

export const runDisplay = (run: TaskRun, now: number) => {
  const outcome = isTaskRunInterrupted(run, now) ? "interrupted" : run.outcome;
  const { phase } = run;
  const label = outcome
    ? runOutcomeLabels[outcome]
    : phase === "finished"
      ? null
      : runPhaseLabels[phase];
  if (!label) return null;
  const iconPaths =
    outcome === "published"
      ? linkIconPaths
      : outcome === "deployed" || outcome === "project-deployed"
        ? cloudIconPaths
        : circleXIconPaths;
  const dataAttributes: Record<`data-${string}`, string> = outcome
    ? { "data-outcome": outcome }
    : { "data-activity": phase };
  return {
    label,
    iconPaths,
    spinning: !outcome,
    dataAttributes,
    description: [runReason(run, now), previewDetails(run).summary]
      .filter(Boolean)
      .join(" · "),
  };
};
