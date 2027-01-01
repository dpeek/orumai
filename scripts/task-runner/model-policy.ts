import type { TaskComplexity } from "../../apps/web/src/task-run-contract.ts";

type PlanningKind = "planning" | "architecture" | "review" | "diagnostic";
type Kind = PlanningKind | "chat" | "implementation" | "recovery";
export type ModelProfile = Readonly<{
  kind: Kind;
  model: "gpt-6.3-astra" | "gpt-6.2-sol";
  effort: "medium" | "high" | "xhigh";
  serviceTier: "priority" | "ultrafast";
}>;

// Codex calls Fast "priority" on both the CLI and app-server wire.
function astra(
  kind: Exclude<Kind, "chat">,
  effort: ModelProfile["effort"],
): ModelProfile {
  return { kind, model: "gpt-6.3-astra", effort, serviceTier: "priority" };
}

export const chatProfile: ModelProfile = {
  kind: "chat",
  model: "gpt-6.2-sol",
  effort: "medium",
  serviceTier: "ultrafast",
};

export const planningProfile = (kind: PlanningKind) =>
  astra(kind, kind === "planning" ? "medium" : "high");

// Only match an explicit request at the start. Mentions elsewhere (for
// example, in pasted code or project history) do not select a slower turn.
export function requestedWork(text: string) {
  const request = text
    .trimStart()
    .slice(0, 180)
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/iu, "");
  if (
    /^(?:code review\b|review (?:this |the |my |our )?(?:code|diff|changes|patch|pull request|pr|implementation|commit)\b)/iu.test(
      request,
    )
  )
    return "review";
  if (
    /^(?:architect\b|(?:design|choose|propose|plan|rethink|evaluate|define)\b[^.!?\n]*\b(?:architecture|data model|system design|roadmap)\b)/iu.test(
      request,
    )
  )
    return "architecture";
}

export const recoveryProfile = astra("recovery", "high");

export function implementationProfile(
  complexity: TaskComplexity = "routine",
  retry = false,
) {
  if (complexity === "exceptional" || (complexity === "complex" && retry))
    return astra("implementation", "xhigh");
  return astra(
    "implementation",
    complexity === "complex" || retry ? "high" : "medium",
  );
}

export const modelConfigArgs = ({ effort, serviceTier }: ModelProfile) => [
  "-c",
  `model_reasoning_effort="${effort}"`,
  "-c",
  `service_tier="${serviceTier}"`,
];

export const execModelArgs = (profile: ModelProfile) => [
  "--model",
  profile.model,
  ...modelConfigArgs(profile),
];
