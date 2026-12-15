import { expect, it } from "@effect/vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  projectScriptArgs,
  projectScripts,
} from "../../../scripts/task-runner/project-scripts.ts";
import { dependencies, version } from "../package.json";

function run(cwd: string, cmd: string[], success = true) {
  // The consumer is local even if Vitest itself is running in a managed session.
  const { PATH, HOME, TMPDIR, LANG, BUN_INSTALL_CACHE_DIR } = process.env;
  const result = Bun.spawnSync(cmd, {
    cwd,
    env: { PATH, HOME, TMPDIR, LANG, BUN_INSTALL_CACHE_DIR, NO_COLOR: "1" },
  });
  const stdout = result.stdout.toString();
  const log = stdout + result.stderr.toString();
  expect(result.signalCode, log).toBeFalsy();
  expect(result.success, log).toBe(success);
  return { log, stdout };
}

function bun(cwd: string, args: readonly string[], success = true) {
  return run(cwd, [process.execPath, ...args], success);
}

function pack(root: string) {
  // Exercise only the published files, with no implicit access to our workspace.
  bun(fileURLToPath(new URL("../", import.meta.url)), [
    "--no-env-file",
    "pm",
    "pack",
    "--ignore-scripts",
    "--filename",
    join(root, "devtools.tgz"),
  ]);
}

function launcher(root: string) {
  const dir = join(root, "launcher");
  mkdirSync(dir);
  pack(dir);
  bun(dir, [
    "--no-env-file",
    "add",
    "--dev",
    "--prefer-offline",
    "--ignore-scripts",
    "./devtools.tgz",
  ]);
  const exe = Bun.which("oru", { PATH: join(dir, "node_modules/.bin") });
  if (!exe) throw new Error("The installed package has no oru executable.");
  return (cwd: string, ...args: string[]) => run(cwd, [exe, ...args]);
}

async function setupForRunner(root: string) {
  const scripts = await projectScripts(root);
  expect(scripts.setup).toBe("orumai:setup");
  expect(scripts.deploy).toBeUndefined();
  bun(root, [
    "--no-env-file",
    "install",
    "--prefer-offline",
    "--lockfile-only",
    "--ignore-scripts",
  ]);
  bun(root, projectScriptArgs(scripts.setup!));
  return projectScriptArgs(scripts.verify);
}

it(
  "initialises a Void app and verifies its production build without deploying",
  { timeout: 120_000 },
  async () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "oru-init-"));
    const oru = launcher(temp.path);
    oru(temp.path, "init", "starter", "--no-install");
    const root = join(temp.path, "starter");
    expect(existsSync(join(root, "node_modules"))).toBe(false);
    expect(existsSync(join(root, "bun.lock"))).toBe(false);
    const path = join(root, "package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    expect(manifest.workspaces).toEqual(["apps/*", "packages/*"]);
    expect(manifest.devDependencies).toEqual({ "@orumai/devtools": version });
    expect(manifest.scripts).toMatchObject({
      dev: expect.any(String),
      build: expect.any(String),
      preview: expect.any(String),
      deploy: expect.stringContaining("void deploy --platform void"),
      "orumai:verify": "oru verify",
    });
    const web = join(root, "apps/web");
    const app = JSON.parse(readFileSync(join(web, "package.json"), "utf8"));
    expect(app.devDependencies).toMatchObject({
      void: "1.14.0",
      vite: "8.4.2",
    });
    for (const file of [
      "index.html",
      "vite.config.ts",
      "void.config.ts",
      "void.lock.json",
      "routes/api/hello.ts",
    ])
      expect(existsSync(join(web, file)), file).toBe(true);
    expect(existsSync(join(root, "packages/shared/package.json"))).toBe(true);

    // Test the exact version under development without fetching it from npm.
    manifest.devDependencies["@orumai/devtools"] =
      "file:../launcher/devtools.tgz";
    writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
    const verify = await setupForRunner(root);
    const cli = bun(root, ["--no-env-file", "run", "void", "--version"]);
    expect(cli.stdout.trim()).toBe(app.devDependencies.void);
    const discovery = JSON.parse(oru(web, "commands", "--json").stdout);
    expect(discovery.void).toEqual({ app: "apps/web" });
    for (const command of ["deploy", "preview"]) {
      expect(discovery.commands).toContain(command);
      expect(oru(web, command, "--help").log).toContain("oru " + command);
    }
    expect(existsSync(join(web, ".void/project.json"))).toBe(false);
    const { log } = bun(root, verify);
    expect(log).toContain("[oru] test");
    expect(log).toContain("[oru] bun run build");
    expect(existsSync(join(web, "dist/client/index.html"))).toBe(true);
    expect(existsSync(join(web, "dist/ssr/index.js"))).toBe(true);
    // Void generates code and connection metadata under the app directory.
    // The next verification must still pass after a production build.
    bun(root, ["--no-env-file", "run", "oru", "format", "--check"]);
    bun(root, ["--no-env-file", "run", "oru", "lint"]);
  },
);

it(
  "delegates from a nested workspace to the project's own oru executable",
  { timeout: 30_000 },
  () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "oru-delegate-"));
    const oru = launcher(temp.path);
    const root = join(temp.path, "project");
    const app = join(root, "apps/web");
    const local = join(root, "node_modules/@orumai/devtools");
    mkdirSync(app, { recursive: true });
    mkdirSync(local, { recursive: true });
    writeFileSync(join(app, "package.json"), "{}");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        workspaces: ["apps/*"],
        devDependencies: { "@orumai/devtools": "1.0.0" },
      }),
    );
    writeFileSync(
      join(local, "package.json"),
      JSON.stringify({ bin: { oru: "local.ts" } }),
    );
    writeFileSync(
      join(local, "local.ts"),
      "console.log(JSON.stringify({ cwd: process.cwd(), args: Bun.argv.slice(2) }));",
    );
    const args = ["commands", "--json"];
    expect(JSON.parse(oru(app, ...args).stdout)).toEqual({
      cwd: realpathSync(root),
      args,
    });
  },
);

function checkLocalTools(local: (...args: string[]) => string) {
  expect(local("browser", "guide")).toContain("# Browser testing");
  expect(local("desktop", "guide")).toContain("# Desktop testing");
  expect(local("browser", "--version").trim()).toBe(
    "agent-browser " + dependencies["agent-browser"],
  );
  expect(JSON.parse(local("desktop", "version"))).toMatchObject({
    ok: true,
    data: { version: dependencies["agent-desktop"] },
  });
  expect(local("browser", "skills", "list")).toMatch(/^\s*core\s+/m);
  expect(
    JSON.parse(local("desktop", "skills", "list")).data.skills,
  ).toContainEqual(expect.objectContaining({ name: "agent-desktop" }));
}

const valid = 'export const message: string = "hello";\n';

function workspace(root: string) {
  mkdirSync(join(root, "apps/web"), { recursive: true });
  mkdirSync(join(root, "packages/shared"), { recursive: true });
  const json = (path: string, value: object) =>
    writeFileSync(join(root, path), JSON.stringify(value));
  json("package.json", {
    name: "consumer",
    private: true,
    packageManager: "bun@" + Bun.version,
    workspaces: ["apps/*", "packages/*"],
    devDependencies: { "@orumai/devtools": "file:./devtools.tgz" },
    scripts: {
      "orumai:setup":
        "bun --no-env-file install --frozen-lockfile --prefer-offline",
      "orumai:verify": "oru verify",
    },
  });
  json("tsconfig.json", { extends: "@orumai/devtools/base.json" });
  json("apps/web/package.json", {
    name: "@sample/web",
    dependencies: { "@sample/shared": "workspace:*" },
  });
  json("packages/shared/package.json", {
    name: "@sample/shared",
    exports: "./index.ts",
  });
  writeFileSync(join(root, "packages/shared/index.ts"), valid);
  writeFileSync(
    join(root, "apps/web/index.test.ts"),
    `
    import { expect, test } from "bun:test";
    import { message } from "@sample/shared";
    test("workspace import", () => expect(message).toBe("hello"));
  `,
  );
  bun(root, ["--no-env-file", "fmt", "--no-script"]);
}

it(
  "checks a packed DevTools consumer through the runner without fixing defects",
  { timeout: 30_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "oru-consumer-"));
    try {
      workspace(root);
      pack(root);
      const verify = await setupForRunner(root);
      const bin = join(root, "node_modules/.bin");
      expect(Bun.which("oru", { PATH: bin })).toBeTruthy();
      const local = (...args: string[]) =>
        bun(root, ["--no-env-file", "run", "oru", ...args]).stdout;
      const steps = ["format --check", "check", "lint", "test"];
      expect(JSON.parse(local("commands", "--json"))).toMatchObject({
        version: 1,
        commands: [
          "init",
          "format",
          ...steps,
          "verify",
          "preview",
          "browser",
          "desktop",
        ],
        tools: {
          browser: {
            package: "agent-browser",
            version: dependencies["agent-browser"],
            mode: "local",
            guide: "oru browser guide",
          },
          desktop: {
            package: "agent-desktop",
            version: dependencies["agent-desktop"],
            mode: "local",
            guide: "oru desktop guide",
          },
        },
        verify: steps,
      });
      checkLocalTools(local);
      expect(local("preview", "--help")).toContain("--live");
      expect(local("preview", "--help")).toContain("--deploy");
      expect(
        bun(root, ["--no-env-file", "run", "oru", "deploy", "--help"], false)
          .log,
      ).toContain("Unknown command");
      const pass = bun(root, verify);
      const labels = steps.map((name) => "[oru] " + name);
      expect(pass.log.match(/^\[oru\] .+$/gm)).toEqual(labels);

      const source = join(root, "packages/shared/index.ts");
      for (const [command, defect, diagnostic] of [
        [
          "format --check",
          'export const message:string="hello"\n',
          "needs formatting",
        ],
        ["check", "export const message: string = 1;\n", "TS2322"],
        [
          "lint",
          valid +
            "export function count() {\n  for (let i = 0; i < 10; i--) {\n    console.log(i);\n  }\n}\n",
          "for-direction",
        ],
        [
          "test",
          'export const message: string = "oops";\n',
          "workspace import",
        ],
      ] as const) {
        writeFileSync(source, defect);
        const { log } = bun(root, verify, false);
        expect(log.match(/^\[oru\] .+$/gm)).toEqual(
          labels.slice(0, steps.indexOf(command) + 1),
        );
        expect(log).toContain(diagnostic);
        if (command === "lint")
          expect(log.match(/for-direction/g)).toHaveLength(1);
        expect(readFileSync(source, "utf8")).toBe(defect);
        if (command === "format --check") {
          local("format");
          expect(readFileSync(source, "utf8")).toBe(valid);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
