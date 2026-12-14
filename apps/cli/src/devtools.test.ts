import { expect, it } from "@effect/vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./index.ts", import.meta.url));
const launcher =
  process.platform === "win32"
    ? [process.execPath, "--no-env-file", entry]
    : [entry];
const manifest = JSON.stringify({
  devDependencies: { "@orumai/devtools": "1.0.0" },
});

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oru project-")));
  const cwd = join(root, "apps/web");
  const local = join(root, "node_modules/@orumai/devtools");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(local, { recursive: true });
  writeFileSync(join(root, "package.json"), manifest);
  writeFileSync(
    join(local, "package.json"),
    JSON.stringify({ bin: { oru: "./local.ts" } }),
  );
  writeFileSync(join(root, ".env"), "ORU_DEVTOOLS_TEST=loaded");
  writeFileSync(join(cwd, ".env"), "ORU_DEVTOOLS_TEST=loaded");
  writeFileSync(join(cwd, "package.json"), "{}");
  writeFileSync(
    join(local, "local.ts"),
    `
    console.log(JSON.stringify({ root: process.cwd(), args: Bun.argv.slice(2), env: process.env.ORU_DEVTOOLS_TEST }));
    console.error("from local DevTools");
    process.exitCode = 42;
  `,
  );
  return {
    root,
    cwd,
    run: (...args: string[]) =>
      Bun.spawnSync([...launcher, ...args], {
        cwd,
        env: { ...process.env, ORU_DEVTOOLS_TEST: undefined },
        stderr: "pipe",
      }),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

it.each([
  { args: ["format"] },
  { args: ["format", "--check"] },
  { args: ["commands"] },
  { args: ["commands", "--json"] },
  {
    args: [
      "deploy",
      "--platform",
      "https://void.example.com",
      "--project",
      "demo",
    ],
  },
  { args: ["preview", "branch-name", "--ttl", "2h", "--json"] },
  { args: ["preview", "close", "oru-pv-branch-123456abcdef"] },
  { args: ["browser"] },
  { args: ["desktop", "--help"] },
  { args: ["browser", "fill", "@e2", "text with spaces", "--", "-i", ""] },
  { args: ["desktop", "snapshot", "--json", "--version"] },
])(
  "forwards $args verbatim from the project root without loading dotenv",
  ({ args }) => {
    using project = workspace();
    const result = project.run(...args);
    expect(result.exitCode, result.stderr.toString()).toBe(42);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      root: project.root,
      args,
    });
    expect(result.stderr.toString()).toContain("from local DevTools");
  },
);

it("stops at the nearest declaration and respects nested Git worktrees", () => {
  using project = workspace();
  writeFileSync(join(project.cwd, "package.json"), manifest);
  const missing = project.run("verify");
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr.toString()).toContain(`bun install in ${project.cwd}`);

  writeFileSync(join(project.cwd, "package.json"), "{}");
  writeFileSync(join(project.cwd, ".git"), "gitdir: elsewhere");
  const outside = project.run("verify");
  expect(outside.exitCode).toBe(1);
  expect(outside.stderr.toString()).toContain(
    "@orumai/devtools in devDependencies",
  );
});

it("advertises the browser and desktop tools in the global help", () => {
  using project = workspace();
  const result = project.run("--help");
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("init");
  expect(result.stdout.toString()).toContain("agent-browser");
  expect(result.stdout.toString()).toContain("agent-desktop");
});

it("initialises relative to the caller without dispatching to a parent project", () => {
  using project = workspace();
  const result = project.run("init", "new app", "--no-install");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const path = join(project.cwd, "new app", "package.json");
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    name: "new-app",
    scripts: { "orumai:verify": "oru verify" },
  });
});
