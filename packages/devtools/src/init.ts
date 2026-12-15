import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { starter, webScripts } from "./starter.ts";
import { readManifest } from "./project.ts";
import { name, version } from "../package.json";

const usage = "oru init [directory] [--local] [--no-install]";
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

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
    scripts: { ...webScripts },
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
      local: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: ${usage}

Create a Bun workspace with a Void web app or add DevTools to an existing package.json.
Defaults to the current directory. Use --no-install to skip bun install.
Use --local to link your DevTools checkout for local development.`);
    return;
  }
  if (positionals.length > 1) throw new Error("Usage: " + usage);
  const dir = resolve(positionals[0] ?? ".");
  mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  const path = join(root, "package.json");
  const fresh = !existsSync(path);
  const pkg = fresh ? newWorkspace(root) : existingProject(path);
  const before = json(pkg);
  pkg.scripts ??= {};
  pkg.scripts["orumai:setup"] ??= "bun --no-env-file install --frozen-lockfile";
  pkg.scripts["orumai:verify"] ??= "oru verify";
  pkg.devDependencies ??= {};
  if (values.local && !pkg.devDependencies[name]) {
    const source = resolve(fileURLToPath(new URL("../", import.meta.url)));
    if (!existsSync(join(source, "src/cli.ts")) || source === root)
      throw new Error(
        "Run --local from a DevTools checkout into a separate project.",
      );
    pkg.devDependencies[name] =
      "link:" + relative(root, source).split(sep).join("/");
  }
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
  if (fresh)
    console.log(
      "Start with `bun run dev`. Choose a team platform with `bun run void connect --platform void`.",
    );
}
