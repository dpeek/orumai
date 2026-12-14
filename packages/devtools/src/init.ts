import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readManifest } from "./project.ts";
import { name, version } from "../package.json";

const usage = "oru init [directory] [--no-install]";
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

const starter = {
  ".gitignore":
    "node_modules/\ndist/\ncoverage/\n.env\n.env.*\n!.env.example\n",
  "AGENTS.md": `# Development

- Use Bun at the workspace root. Keep apps in apps/ and shared code in packages/.
- Run \`bun run oru commands --json\` for available commands and \`bun run oru verify\` before handing off.
- For UI testing, read \`bun run oru browser guide\` or \`bun run oru desktop guide\`.
`,
  "apps/hello/package.json": json({
    name: "@example/hello",
    private: true,
    dependencies: { "@example/shared": "workspace:*" },
  }),
  "apps/hello/index.ts": `import { greet } from "@example/shared";

console.log(greet("world"));
`,
  "apps/hello/index.test.ts": `import { expect, test } from "bun:test";
import { greet } from "@example/shared";

test("greets a visitor", () => {
  expect(greet("world")).toBe("Hello, world!");
});
`,
  "packages/shared/package.json": json({
    name: "@example/shared",
    private: true,
    exports: "./index.ts",
  }),
  "packages/shared/index.ts":
    'export const greet = (name: string) => "Hello, " + name + "!";\n',
};

type Manifest = {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
};

function newWorkspace(root: string): Manifest {
  const metadata =
    /^(\.git|\.gitignore|\.DS_Store|README(\.md)?|LICENSE(\.md)?|AGENTS\.md)$/i;
  if (readdirSync(root).some((file) => !metadata.test(file)))
    throw new Error(
      "Choose an empty directory or a project with a package.json.",
    );
  return {
    name:
      basename(root)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-") || "project",
    private: true,
    packageManager: "bun@" + Bun.version,
    workspaces: ["apps/*", "packages/*"],
    scripts: { dev: "bun apps/hello/index.ts" },
  };
}

function existingProject(path: string): Manifest {
  if (!lstatSync(path).isFile())
    throw new Error("Expected a regular package.json file.");
  const pkg = readManifest(path);
  for (const key of ["package.json", "scripts", "devDependencies"]) {
    const value = key === "package.json" ? pkg : pkg[key];
    if (
      value !== undefined &&
      (!value || typeof value !== "object" || Array.isArray(value))
    )
      throw new Error(`Expected an object for ${key}.`);
  }
  return pkg;
}

export async function init(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "no-install": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: ${usage}

Create a Bun workspace or add DevTools to an existing package.json.
Defaults to the current directory. Use --no-install to skip bun install.`);
    return;
  }
  if (positionals.length > 1) throw new Error("Usage: " + usage);
  const root = resolve(positionals[0] ?? ".");
  mkdirSync(root, { recursive: true });
  const path = join(root, "package.json");
  const fresh = !existsSync(path);
  const pkg = fresh ? newWorkspace(root) : existingProject(path);
  const before = json(pkg);
  pkg.scripts ??= {};
  pkg.scripts["orumai:setup"] ??= "bun --no-env-file install --frozen-lockfile";
  pkg.scripts["orumai:verify"] ??= "oru verify";
  pkg.devDependencies ??= {};
  pkg.devDependencies[name] ??= version;
  const after = json(pkg);
  if (before !== after)
    writeFileSync(path, after, { flag: fresh ? "wx" : "w" });

  const files = {
    "tsconfig.json": json({ extends: name + "/base.json" }),
    ...(fresh ? starter : {}),
  };
  for (const [file, contents] of Object.entries(files)) {
    const target = join(root, file);
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents, { flag: "wx" });
  }

  if (!values["no-install"]) {
    const child = Bun.spawn(["bun", "--no-env-file", "install"], {
      cwd: root,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await child.exited) !== 0)
      throw new Error(`Files written. Retry bun install in ${root}.`);
  }
  console.log(`[oru] ${root}`);
  if (values["no-install"])
    console.log("Run bun install to create or update bun.lock.");
  console.log("Verify from the project root with `bun run oru verify`.");
}
