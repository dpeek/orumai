import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { init } from "../../../packages/devtools/src/init.ts";
import { findProject } from "../../../packages/devtools/src/project.ts";
import { CliError } from "./errors.ts";

const run = (...args: string[]) =>
  Effect.tryPromise({
    try: async (signal) => {
      if (args[0] === "init") return init(args.slice(1));
      const project = findProject();
      if (!project)
        throw new Error(
          "Run oru init or use a project with @orumai/devtools in devDependencies.",
        );
      const { root, entry } = project;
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

const passthrough = (
  [
    ["init", "Create a Bun workspace or add DevTools to a project"],
    ["deploy", "Deploy a private Void app"],
    ["preview", "Share a local server or deploy a private Cloudflare preview"],
    ["browser", "Run the project's agent-browser commands"],
    ["desktop", "Run the project's agent-desktop commands"],
  ] as const
).map(([name, description]) =>
  Command.make(
    name,
    { args: Argument.variadic(Argument.String("args")) },
    ({ args }) => run(name, ...args),
  ).pipe(Command.withDescription(description)),
);

// Stop Effect parsing flags after the tool name, including --help and --version.
export function cliArgs(args: string[]) {
  const tool = passthrough.find(({ name }) => name === args[0]);
  return tool ? [tool.name, "--", ...args.slice(1)] : args;
}

export const devtools = [
  ...passthrough,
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
