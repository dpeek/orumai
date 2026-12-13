import { expect, it } from "@effect/vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { dependencies } from "../package.json";

function bun(cwd: string, args: readonly string[], success = true) {
  // The consumer is local even if Vitest itself is running in a managed session.
  const { PATH, HOME, TMPDIR, LANG, BUN_INSTALL_CACHE_DIR } = process.env;
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd,
    env: { PATH, HOME, TMPDIR, LANG, BUN_INSTALL_CACHE_DIR, NO_COLOR: "1" },
  });
  const stdout = result.stdout.toString();
  const log = stdout + result.stderr.toString();
  expect(result.signalCode, log).toBeFalsy();
  expect(result.success, log).toBe(success);
  return { log, stdout };
}

const valid = 'export const message: string = "hello";\n';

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
      "orumai:verify": "oru-dev verify",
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
      const scripts = await projectScripts(root);
      expect(scripts.setup).toBe("orumai:setup");
      expect(scripts.deploy).toBeUndefined();

      // Exercise only the published files, with no implicit access to our workspace.
      bun(fileURLToPath(new URL("../", import.meta.url)), [
        "--no-env-file",
        "pm",
        "pack",
        "--ignore-scripts",
        "--filename",
        join(root, "devtools.tgz"),
      ]);
      bun(root, [
        "--no-env-file",
        "install",
        "--prefer-offline",
        "--lockfile-only",
        "--ignore-scripts",
      ]);
      bun(root, projectScriptArgs(scripts.setup!));
      const bin = join(root, "node_modules/.bin");
      expect(Bun.which("oru-dev", { PATH: bin })).toBeTruthy();
      const local = (...args: string[]) =>
        bun(root, ["--no-env-file", "run", "oru-dev", ...args]).stdout;
      const steps = ["format --check", "check", "lint", "test"];
      expect(JSON.parse(local("commands", "--json"))).toMatchObject({
        version: 1,
        commands: ["format", ...steps, "verify", "browser", "desktop"],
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
      const verify = projectScriptArgs(scripts.verify);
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
