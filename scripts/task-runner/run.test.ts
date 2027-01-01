import { expect, it } from "@effect/vitest";
import { codexExec } from "./run.ts";

const sandbox = ["-c", 'default_permissions="orumai-runner"'];

it.each([
  [undefined, undefined, "medium", false],
  ["routine", null, "medium", false],
  ["routine", "published", "medium", false],
  ["routine", "implementation-failed", "high", true],
  [undefined, "checks-failed", "high", true],
  ["complex", "deployed", "high", false],
  ["complex", "publish-failed", "xhigh", true],
  ["exceptional", null, "xhigh", false],
  ["exceptional", "deployment-failed", "xhigh", true],
] as const)(
  "sets the implementation profile for complexity %s following %s",
  (complexity, previous, effort, retry) => {
    const invocation = codexExec(
      { kind: "implementation", complexity, previous },
      sandbox,
      "schema.json",
      "result.json",
    );
    expect(invocation.retry).toBe(retry);
    expect(invocation.profile).toEqual({
      kind: "implementation",
      model: "gpt-6.3-astra",
      serviceTier: "priority",
      effort,
    });
    expect(invocation.command).toEqual([
      "codex",
      "-a",
      "never",
      "exec",
      "--json",
      "--model",
      "gpt-6.3-astra",
      "-c",
      `model_reasoning_effort="${effort}"`,
      "-c",
      'service_tier="priority"',
      ...sandbox,
      "-c",
      'shell_environment_policy.filters={CODEX_API_KEY="exclude"}',
      "--ignore-user-config",
      "--output-schema",
      "schema.json",
      "--output-last-message",
      "result.json",
    ]);
  },
);

it("requests high reasoning and Fast explicitly for a resumed deployment repair", () => {
  const { profile, command, retry } = codexExec(
    { kind: "recovery" },
    sandbox,
    "repair.json",
    "result.json",
  );
  expect(retry).toBe(true);
  expect(profile).toEqual({
    kind: "recovery",
    model: "gpt-6.3-astra",
    serviceTier: "priority",
    effort: "high",
  });
  expect(command).toContain('model_reasoning_effort="high"');
  expect(command).toContain('service_tier="priority"');
  expect(command).toContain("--ignore-user-config");
});
