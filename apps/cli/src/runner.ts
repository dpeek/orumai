import { defaultServerUrl } from "@orumai/core";
import { CliTokenSecret } from "@orumai/core/cli-auth";
import { Console, Effect, Option, Redacted, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { runTaskRunner } from "../../../scripts/task-runner.ts";
import { runLocalPreviews } from "../../../scripts/task-runner/preview.ts";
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

export const runner = Command.make(
  "runner",
  {
    server: Flag.String("server").pipe(
      Flag.optional,
      Flag.withDescription("Use a specific Orumai server origin"),
    ),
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
    const override = Option.getOrUndefined(server);
    const origin =
      override === undefined
        ? undefined
        : yield* Effect.try({
            try: () => serverOrigin(override),
            catch: () =>
              new CliError({
                message: "Use an HTTPS server origin, or HTTP for localhost.",
              }),
          });
    if (
      deployMain &&
      (once ||
        dryRun ||
        Option.isSome(browserPath) ||
        (origin && origin !== defaultServerUrl))
    )
      return yield* new CliError({ message: "Use --deploy-main on its own." });
    if (deployMain) return yield* run({ mode: "deploy-main" });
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

    const mode = dryRun ? "dry-run" : once ? "once" : "watch";
    const serviceToken = process.env.ORUMAI_RUNNER_TOKEN;
    if (serviceToken !== undefined && !Schema.is(CliTokenSecret)(serviceToken))
      return yield* new CliError({
        message: "ORUMAI_RUNNER_TOKEN is invalid.",
      });
    const credential =
      serviceToken === undefined
        ? yield* credentialsFor(origin)
        : {
            origin: origin ?? defaultServerUrl,
            token: Redacted.make(serviceToken),
          };
    return yield* run({
      mode,
      origin: credential.origin,
      token: Redacted.value(credential.token),
    });
  }),
).pipe(
  Command.withDescription("Run eligible Orumai tasks across projects"),
  Command.withSubcommands([preview]),
);
