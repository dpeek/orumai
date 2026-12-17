#!/usr/bin/env -S bun --no-env-file --no-install
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveCommands } from "./commands.ts";
import { init } from "./init.ts";
import { findProject } from "./project.ts";
import { launchTool, tools } from "./tools.ts";
import { findVoidApp } from "./void-app.ts";
import { version } from "../package.json";

async function run({ cmd, env }: { cmd: string[]; env: NodeJS.ProcessEnv }) {
  const child = Bun.spawn(cmd, {
    env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    return await child.exited;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

async function execute(args: string[]) {
  if (args[0] === "oxlint") {
    // Resolve inside this package. A consumer need not hoist or install Oxlint.
    const pkg = fileURLToPath(import.meta.resolve("oxlint/package.json"));
    args = [join(dirname(pkg), "bin/oxlint"), ...args.slice(1)];
  }
  return run({
    cmd: [process.execPath, "--no-env-file", "--no-install", ...args],
    env: process.env,
  });
}

async function main(args: string[]) {
  const [tool, ...rest] = args;
  // Initialise the requested directory relative to the caller, even inside
  // another project with its own (possibly uninstalled) DevTools.
  if (tool === "init") {
    await init(rest);
    return 0;
  }
  if (!tool || tool === "--help" || tool === "-h") {
    console.log(
      "Usage: oru init [directory] [--local] [--no-install] | commands [--json] | format [--check] | check | lint | test | verify | deploy [options] | preview [--live | --deploy | list | clean | close <id>] [options] | browser [guide | ...args] | desktop [guide | ...args]",
    );
    return 0;
  }
  const local = findProject();
  if (local) {
    process.chdir(local.root);
    process.env.PWD = local.root;
    // A global install and node_modules/.bin/oru can point to the same file.
    if (local.entry !== realpathSync(import.meta.path))
      return execute([local.entry, ...args]);
  }
  if (tool === "--version") {
    console.log(version);
    return 0;
  }
  if (tool === "browser" || tool === "desktop") {
    if (!rest.length || (rest.length === 1 && rest[0] === "guide")) {
      const ui = tools(process.env);
      console.log(`Mode  ${ui[tool].mode}\n`);
      if (tool === "browser" && ui.browser.sessions)
        console.log(
          "Managed sessions (default first)  " +
            ui.browser.sessions.join(", ") +
            "\n",
        );
      console.log(await Bun.file(join(import.meta.dir, tool + ".md")).text());
      return 0;
    }
    return run(launchTool(tool, rest, process.env));
  }
  const command = args.join(" ");
  if (!local && !existsSync("package.json"))
    throw new Error("Run oru init to set up a project first.");
  const manifest = await Bun.file("package.json").json();
  const path = resolve("oru.config.ts");
  const config = existsSync(path)
    ? (await import(pathToFileURL(path).href)).default
    : {};
  const { description: project, plan } = resolveCommands(
    config,
    manifest.scripts ?? {},
    tool === "commands" || tool === "deploy" || tool === "preview"
      ? findVoidApp(config)
      : undefined,
  );
  if (tool === "preview") {
    const { runPreview } = await import("./preview.ts");
    await runPreview(rest, config.preview, project.void?.app);
    return 0;
  }
  if (project.void && tool === "deploy") {
    const { runVoid } = await import("./void.ts");
    await runVoid(project.void.app, tool, rest);
    return 0;
  }
  if (command === "commands --json") {
    console.log(JSON.stringify(project));
    return 0;
  }
  if (command === "commands") {
    for (const name of project.commands) console.log("oru " + name);
    console.log("Previews  --live or --deploy (oru preview --help)");
    if (project.void) console.log("Void app  " + project.void.app);
    for (const info of Object.values(project.tools))
      console.log(
        `${info.guide}  (${info.package} ${info.version}, ${info.mode})`,
      );
    console.log("Verification order  " + project.verify.join(" → "));
    console.log("Format and lint paths  " + project.files.join(", "));
    for (const [name, script] of Object.entries(project.scripts))
      console.log(`oru ${name} runs bun run ${script}`);
    return 0;
  }
  for (const { name, args } of plan(command)) {
    console.error("[oru] " + name);
    const status = await execute(args);
    if (status !== 0) return status;
  }
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  console.error(
    "[oru]",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
}
