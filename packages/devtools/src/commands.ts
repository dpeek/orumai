import { isAbsolute } from "node:path";
import type { ProjectConfig } from "./config.ts";
import { tools } from "./tools.ts";
import { version, dependencies } from "../package.json";

const checks = ["check", "lint", "test"] as const;
const ignored = ["node_modules", "dist", "coverage"].map(
  (dir) => `--ignore-pattern=**/${dir}/**`,
);

function keys(value: unknown, known: readonly string[], label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Expected an object for ${label}.`);
  for (const name of Object.keys(value))
    if (!known.includes(name))
      throw new Error(`Unknown ${label} option "${name}".`);
}

export function voidAppPaths(config: ProjectConfig) {
  if (config?.void === undefined) return ["apps/web", "."];
  if (config.void === false) return [];
  keys(config.void, ["app"], "void");
  const { app } = config.void;
  if (
    typeof app !== "string" ||
    !app.trim() ||
    app !== app.trim() ||
    /^[-!]/.test(app) ||
    /[\\:]/.test(app) ||
    app.includes("\0") ||
    isAbsolute(app) ||
    app.split("/").includes("..")
  )
    throw new Error("Set void.app to a project-relative directory.");
  return [app];
}

export function resolveCommands(
  config: ProjectConfig,
  scripts: Record<string, string>,
  detectedApp?: string,
) {
  keys(
    config,
    ["files", "scripts", "verify", "preview", "void"],
    "oru.config.ts",
  );
  const paths = voidAppPaths(config);
  if (config.preview !== undefined) {
    keys(
      config.preview,
      ["origin", "allow", "target", "assets", "entry"],
      "preview",
    );
    for (const [name, value] of Object.entries(config.preview)) {
      const values = name === "allow" ? value : [value];
      if (
        !Array.isArray(values) ||
        !values.length ||
        values.some((v) => typeof v !== "string" || !v.trim())
      )
        throw new Error("Invalid preview." + name);
    }
  }
  const app =
    detectedApp && paths.includes(detectedApp) ? detectedApp : undefined;
  if (config.scripts !== undefined) keys(config.scripts, checks, "scripts");
  if (config.verify !== undefined)
    keys(config.verify, ["prepend", "append"], "verify");

  const { files = ["."], scripts: overrides = {} } = config;
  if (
    !Array.isArray(files) ||
    !files.length ||
    files.some(
      (file) =>
        typeof file !== "string" ||
        !file.trim() ||
        /^[-!]/.test(file) ||
        isAbsolute(file) ||
        file.split(/[\\/]/).includes(".."),
    )
  )
    throw new Error("Set files to a non-empty list of project-relative paths.");

  const { prepend = [], append = [] } = config.verify ?? {};
  if (!Array.isArray(prepend) || !Array.isArray(append))
    throw new Error(
      "Set verify.prepend and verify.append to lists of script names.",
    );
  for (const name of [...Object.values(overrides), ...prepend, ...append]) {
    if (
      typeof name !== "string" ||
      !name ||
      name.startsWith("-") ||
      !Object.hasOwn(scripts, name) ||
      typeof scripts[name] !== "string" ||
      !scripts[name].trim()
    )
      throw new Error(`Expected a package.json script named "${name}".`);
  }

  const fmt = ["fmt", "--no-script", ...ignored];
  const defaults = {
    check: ["check", "--no-script"],
    lint: ["oxlint", "--deny-warnings", ...ignored, ...files],
    test: ["test"],
  };
  const standard = [
    { name: "format --check", args: [...fmt, "--check", ...files] },
    ...checks.map((name) => {
      const script = overrides[name];
      return { name, args: script ? ["run", script] : defaults[name] };
    }),
  ];
  const scriptStep = (name: string) => ({
    name: "bun run " + name,
    args: ["run", name],
  });
  const verify = [
    ...prepend.map(scriptStep),
    ...standard,
    ...append.map(scriptStep),
  ];
  const single = [{ name: "format", args: [...fmt, ...files] }, ...standard];
  const ui = tools(process.env);
  const available = Object.entries(ui).filter(
    ([, tool]) => tool.mode !== "unavailable",
  );

  return {
    description: {
      version: 1,
      devtools: version,
      bun: Bun.version,
      oxlint: dependencies.oxlint,
      files,
      commands: [
        "init",
        ...single.map((step) => step.name),
        "verify",
        ...(app ? ["deploy"] : []),
        "preview",
        ...available.map(([name]) => name),
      ],
      preview: {
        modes: ["live", "deploy"],
        actions: ["list", "close", "clean"],
        guide: "oru preview --help",
        ...(config.preview?.target && { target: config.preview.target }),
      },
      ...(app && { void: { app } }),
      tools: ui,
      scripts: overrides,
      verify: verify.map((step) => step.name),
    },
    plan(command: string) {
      if (command === "verify") return verify;
      const step = single.find((step) => step.name === command);
      if (!step)
        throw new Error(`Unknown command "${command}". Run oru commands.`);
      return [step];
    },
  };
}
