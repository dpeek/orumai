import { defaultServerUrl } from "@orumai/core";
import { CliTokenSecret } from "@orumai/core/cli-auth";
import { Console, Effect, Option, Redacted, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { runTaskRunner } from "../../../scripts/task-runner.ts";
import { runLocalPreviews } from "../../../scripts/task-runner/preview.ts";
import { runnerStateDirectory as state } from "../../../scripts/task-runner/project-runner.ts";
import {
  attach,
  describeRunner,
  requestRelease,
  runnerStatus,
  showLogs,
  showStatus,
} from "../../../scripts/task-runner/service-client.ts";
import { manageRunner } from "../../../scripts/task-runner/service-manager.ts";
import { configureBrowser } from "../../../scripts/task-runner/settings.ts";
import { credentialsFor, serverOrigin } from "./credentials.ts";
import { CliError } from "./errors.ts";

const runnerEffect = <A>(tryRun: () => Promise<A>) =>
  Effect.tryPromise({
    try: tryRun,
    catch: (error) =>
      new CliError({
        message: error instanceof Error ? error.message : String(error),
      }),
  });

// Let the runner finish closing workers and releasing its locks on shutdown.
const run = (options: Parameters<typeof runTaskRunner>[0]) =>
  runnerEffect(() => runTaskRunner(options)).pipe(Effect.uninterruptible);

const preview = Command.make(
  "preview",
  {
    projects: Argument.String("name=directory").pipe(
      Argument.variadic({ min: 1 }),
    ),
    access: Flag.String("access-config").pipe(
      Flag.optional,
      Flag.withDescription(
        "Serve HTTPS preview hosts through Cloudflare Access using a local JSON config",
      ),
    ),
    port: Flag.Int("port").pipe(
      Flag.withDefault(18374),
      Flag.withDescription("Loopback port for all previews (default 18374)"),
    ),
    idleSeconds: Flag.Int("idle-seconds").pipe(
      Flag.withDefault(900),
      Flag.withDescription(
        "Stop unused sessions after this many seconds (default 900)",
      ),
    ),
  },
  ({ access, ...options }) =>
    runnerEffect(() =>
      runLocalPreviews({
        ...options,
        accessConfig: Option.getOrUndefined(access),
      }),
    ).pipe(Effect.uninterruptible),
).pipe(
  Command.withDescription(
    "Serve trusted checkouts at <name>.localhost and Git revisions at <name>--<branch-or-sha>.localhost",
  ),
);

async function login(origin?: string) {
  const token = process.env.ORUMAI_RUNNER_TOKEN;
  if (token !== undefined) {
    if (!Schema.is(CliTokenSecret)(token))
      throw new Error("ORUMAI_RUNNER_TOKEN is invalid.");
    return { origin: origin ?? defaultServerUrl, token };
  }
  const result = await Effect.runPromise(credentialsFor(origin));
  return { origin: result.origin, token: Redacted.value(result.token) };
}

function assertOperator() {
  if (process.env.ORUMAI_WORKFLOW || process.env.ORUMAI_SESSION_DIR)
    throw new Error("Managed task sessions cannot control the host runner.");
}

function manage(action: "start" | "restart" | "stop", origin?: string) {
  return runnerEffect(async () => {
    assertOperator();
    const status = await manageRunner(state, action, login, origin);
    if (status) console.log(describeRunner(status));
    return status?.pid;
  }).pipe(Effect.uninterruptible);
}

const status = Command.make("status", {}, () =>
  runnerEffect(() => showStatus(state)),
).pipe(
  Command.withDescription("Show runner version, uptime, tasks and deployments"),
);
const logs = Command.make("logs", {}, () =>
  runnerEffect(() => showLogs(state)),
).pipe(Command.withDescription("Show recent runner logs"));
const serverFlag = Flag.String("server").pipe(
  Flag.optional,
  Flag.withDescription("Use a specific Orumai server origin"),
);
function parseOrigin(server: Option.Option<string>) {
  return Effect.try({
    try: () => (Option.isSome(server) ? serverOrigin(server.value) : undefined),
    catch: () =>
      new CliError({
        message: "Use an HTTPS server origin, or HTTP for localhost.",
      }),
  });
}
const start = Command.make("start", { server: serverFlag }, ({ server }) =>
  parseOrigin(server).pipe(Effect.flatMap((origin) => manage("start", origin))),
).pipe(Command.withDescription("Start the managed runner without attaching"));
const stop = Command.make("stop", {}, () => manage("stop")).pipe(
  Command.withDescription("Stop claiming tasks and wait for active work"),
);
const restart = Command.make("restart", {}, () => manage("restart")).pipe(
  Command.withDescription("Rebuild, drain and restart the managed runner"),
);

export const runner = Command.make(
  "runner",
  {
    server: serverFlag,
    once: Flag.Boolean("once").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Attempt one task and wait for pending publications",
      ),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Show the next eligible task per project"),
    ),
    deployMain: Flag.Boolean("deploy-main").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Verify and deploy Orumai's current origin/main"),
    ),
    browserPath: Flag.String("configure-browser").pipe(
      Flag.optional,
      Flag.withDescription("Save the path to Chrome Headless Shell"),
    ),
  },
  Effect.fnUntraced(function* ({
    server,
    once,
    dryRun,
    deployMain,
    browserPath,
  }) {
    const origin = yield* parseOrigin(server);
    if (
      deployMain &&
      (once ||
        dryRun ||
        Option.isSome(browserPath) ||
        (origin && origin !== defaultServerUrl))
    )
      return yield* new CliError({ message: "Use --deploy-main on its own." });
    if (deployMain) {
      return yield* runnerEffect(async () => {
        assertOperator();
        if (!(await runnerStatus(state)))
          return runTaskRunner({ mode: "deploy-main" });
        console.log("Requesting deployment through the managed runner…");
        const { sha, versionId } = await requestRelease(state);
        console.log(
          `Production is serving ${sha}${versionId ? ` (Worker version ${versionId})` : ""}.`,
        );
      }).pipe(Effect.uninterruptible);
    }
    if (Option.isSome(browserPath)) {
      if (once || dryRun)
        return yield* new CliError({
          message: "Use --configure-browser on its own.",
        });
      const executable = yield* runnerEffect(() =>
        configureBrowser(browserPath.value),
      );
      return yield* Console.log(
        `Saved Chrome Headless Shell at ${executable}.`,
      );
    }

    if (once || dryRun) {
      const credential = yield* runnerEffect(() => {
        if (!dryRun) assertOperator();
        return login(origin);
      });
      return yield* run({ mode: dryRun ? "dry-run" : "once", ...credential });
    }
    // Codex can run probes in a pseudo-terminal, so check both signals.
    if (
      process.env.CODEX_THREAD_ID ||
      !process.stdin.isTTY ||
      !process.stdout.isTTY
    )
      return yield* runnerEffect(() => showStatus(state));
    const pid = yield* manage("start", origin);
    if (!pid) return;
    yield* Effect.tryPromise({
      try: (signal) => attach(state, pid, signal),
      catch: (error) =>
        new CliError({
          message: error instanceof Error ? error.message : String(error),
        }),
    });
  }),
).pipe(
  Command.withDescription(
    "Start or attach in a terminal. Ctrl+C detaches. In Codex or with redirected I/O, show status.",
  ),
  Command.withSubcommands([start, status, logs, stop, restart, preview]),
);
