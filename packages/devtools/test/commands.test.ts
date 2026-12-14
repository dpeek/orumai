import { expect, it } from "@effect/vitest";
import {
  mkdirSync,
  mkdtempDisposableSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCommands } from "../src/commands.ts";
import { defineConfig } from "../src/config.ts";
import { findVoidApp } from "../src/void-app.ts";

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

it("discovers declared Void apps and keeps deployment separate from verify", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-void-"));
  const write = (dir: string, manifest: object) => {
    mkdirSync(join(root.path, dir), { recursive: true });
    writeFileSync(
      join(root.path, dir, "package.json"),
      JSON.stringify(manifest),
    );
  };
  write(".", { scripts: { deploy: "custom" } });
  write("apps/web", { devDependencies: { vite: "8.4.2" } });
  expect(findVoidApp({}, root.path)).toBeUndefined();
  write(".", { dependencies: { void: "1.14.0" } });
  expect(findVoidApp({}, root.path)).toBe(".");
  write("apps/web", { devDependencies: { void: "1.14.0" } });
  expect(findVoidApp({}, root.path)).toBe("apps/web");
  expect(findVoidApp({ void: false }, root.path)).toBeUndefined();
  const custom = defineConfig({ void: { app: "apps/docs" } });
  expect(() => findVoidApp(custom, root.path)).toThrow("void dependency");
  write("apps/docs", { dependencies: { void: "^1" } });
  const app = findVoidApp(custom, root.path);
  const { description, plan } = resolveCommands(custom, {}, app);
  expect(description.void).toEqual({ app: "apps/docs" });
  expect(description.commands).toEqual(
    expect.arrayContaining(["deploy", "preview"]),
  );
  expect(plan("verify")).toEqual(resolveCommands({}, {}).plan("verify"));
  expect(
    resolveCommands({ void: false }, {}, app).description.void,
  ).toBeUndefined();
});

it("rejects unsafe and misspelled Void app settings", () => {
  for (const app of [
    "",
    "..",
    "apps/../outside",
    "C:\\outside",
    "/absolute",
    "--help",
  ])
    expect(() => resolveCommands({ void: { app } }, {})).toThrow("void.app");
  const typo = { void: { app: ".", platform: "unexpected" } };
  expect(() => resolveCommands(typo, {})).toThrow("platform");
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-external-"));
  const root = join(temp.path, "repo");
  mkdirSync(root);
  writeFileSync(
    join(temp.path, "package.json"),
    '{"dependencies":{"void":"1"}}',
  );
  symlinkSync(temp.path, join(root, "linked"), "junction");
  expect(() => findVoidApp({ void: { app: "linked" } }, root)).toThrow(
    "inside",
  );
});
