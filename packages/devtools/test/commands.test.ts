import { expect, it } from "@effect/vitest";
import { resolveCommands } from "../src/commands.ts";
import { defineConfig } from "../src/config.ts";

it("only runs scripts explicitly selected by the project", () => {
  const { description, plan } = resolveCommands(
    {},
    {
      check: "oru check",
      lint: "oxlint --fix",
      test: "oru test",
      "orumai:deploy": "bun deploy",
    },
  );
  expect(description.files).toEqual(["."]);
  expect(plan("check")[0]?.args).toEqual(["check", "--no-script"]);
  expect(plan("test")[0]?.args).toEqual(["test"]);
  expect(plan("lint")[0]?.args).not.toContain("--fix");
  expect(plan("format")[0]?.args).not.toContain("--check");
  expect(plan("verify")[0]?.args).toContain("--check");
  expect(() => plan("orumai:deploy")).toThrow("Unknown command");
});

it("uses the same overrides and order for discovery and verification", () => {
  const config = defineConfig({
    files: ["apps/web", "packages/core"],
    scripts: { test: "test:unit" },
    verify: { prepend: ["doctor"], append: ["build", "test:browser"] },
  });
  const { description, plan } = resolveCommands(config, {
    doctor: "bun scripts/doctor.ts",
    "test:unit": "vitest run",
    "test:browser": "playwright test",
    build: "vite build",
  });
  const steps = plan("verify");
  expect(description.scripts).toEqual({ test: "test:unit" });
  expect(description.verify).toEqual(steps.map(({ name }) => name));
  expect(steps[0]?.args).toEqual(["run", "doctor"]);
  expect(steps.slice(4).map(({ args }) => args)).toEqual([
    ["run", "test:unit"],
    ["run", "build"],
    ["run", "test:browser"],
  ]);
  expect(plan("test")).toEqual([steps[4]]);
  for (const name of ["format", "format --check", "lint"])
    expect(plan(name)[0]?.args.slice(-2)).toEqual(config.files);
});

it("rejects missing scripts, unsupported options and invalid scopes before execution", () => {
  expect(() => resolveCommands({ scripts: { test: "typo" } }, {})).toThrow(
    "typo",
  );
  expect(() =>
    resolveCommands({ verify: { append: ["missing"] } }, {}),
  ).toThrow("missing");
  const malformed = { files: ["."], verfy: {} };
  expect(() => resolveCommands(malformed, {})).toThrow("verfy");
  for (const files of [[], ["../parent"], ["--write"], ["/"], [""]])
    expect(() => resolveCommands({ files }, {})).toThrow("project-relative");
});
