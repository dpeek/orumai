import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "./errors.ts";

const dependency = "@orumai/devtools";

function readManifest(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(
      `Could not read ${path}. Check that it contains valid JSON.`,
    );
  }
}

function project() {
  let root = process.cwd();
  while (true) {
    const manifest = join(root, "package.json");
    if (existsSync(manifest)) {
      const pkg = readManifest(manifest);
      if (typeof pkg?.devDependencies?.[dependency] === "string") {
        // The project owns both the version and the location of the binary.
        const installed = join(root, "node_modules", dependency);
        const file = join(installed, "package.json");
        const bin = existsSync(file) && readManifest(file)?.bin?.["oru-dev"];
        if (
          typeof bin !== "string" ||
          !bin ||
          !existsSync(join(installed, bin))
        )
          throw new Error(
            `Run bun install in ${root} to install ${dependency}.`,
          );
        return { root, entry: join(installed, bin) };
      }
    }
    const parent = dirname(root);
    if (parent === root || existsSync(join(root, ".git"))) break;
    root = parent;
  }
  throw new Error(
    `Run this command in a project with ${dependency} in devDependencies.`,
  );
}

const run = (...args: string[]) =>
  Effect.tryPromise({
    try: async (signal) => {
      const { root, entry } = project();
      // In a compiled CLI process.execPath points back to oru.
      const bun = Bun.which("bun");
      if (!bun) throw new Error("Install Bun to run project commands.");
      const cmd = [bun, "--no-env-file", "--no-install", entry, ...args];
      const env = { ...process.env, PWD: root };
      // Replace this process where possible to preserve signals and exit status.
      if (process.execve && process.platform !== "win32") {
        process.chdir(root);
        process.execve(bun, cmd, env);
      }
      const child = Bun.spawn(cmd, {
        cwd: root,
        env,
        signal,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      process.exitCode = await child.exited;
    },
    catch: (error) =>
      new CliError({
        message: error instanceof Error ? error.message : String(error),
      }),
  });

const command = <Name extends string>(name: Name, description: string) =>
  Command.make(name, {}, () => run(name)).pipe(
    Command.withDescription(description),
  );

const tools = ["browser", "desktop"].map((name) =>
  Command.make(
    name,
    { args: Argument.variadic(Argument.String("args")) },
    ({ args }) => run(name, ...args),
  ).pipe(Command.withDescription(`Run the project's agent-${name} commands`)),
);

// Stop Effect parsing flags after the tool name, including --help and --version.
export function cliArgs(args: string[]) {
  const tool = tools.find(({ name }) => name === args[0]);
  return tool ? [tool.name, "--", ...args.slice(1)] : args;
}

export const devtools = [
  ...tools,
  Command.make(
    "format",
    {
      check: Flag.Boolean("check").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Check formatting without writing files"),
      ),
    },
    ({ check }) => (check ? run("format", "--check") : run("format")),
  ).pipe(Command.withDescription("Format project files")),
  command("check", "Type-check the project"),
  command("lint", "Lint the project"),
  command("test", "Run project tests"),
  command("verify", "Run the project's verification checks"),
  Command.make(
    "commands",
    {
      json: Flag.Boolean("json").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Print machine-readable output"),
      ),
    },
    ({ json }) => (json ? run("commands", "--json") : run("commands")),
  ).pipe(Command.withDescription("List project commands")),
] as const;
