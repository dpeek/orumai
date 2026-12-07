import { defaultServerUrl } from "@orumai/core";
import { CliTokenSecret, taskRunnerScopes } from "@orumai/core/cli-auth";
import { serverOrigin } from "../apps/cli/src/credentials.ts";
import { browserLogin } from "../apps/cli/src/login.ts";
import { ItemId } from "../apps/web/src/items-contract.ts";
import type { Project } from "../apps/web/src/task-projects-contract.ts";
import { taskPath } from "../apps/web/src/tasks-contract.ts";
import { Effect, Redacted, Schema } from "effect";
import { mkdir, open, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cloudflareBuilds } from "./task-runner/cloudflare.ts";
import {
  waitForDirectDeployments,
  watchDeployments,
} from "./task-runner/deployments.ts";
import { githubRepository } from "./task-runner/git.ts";
import {
  productionDeployer,
  productionEnvFile,
} from "./task-runner/production.ts";
import { PublishQueue } from "./task-runner/publish-queue.ts";
import { TaskQueue } from "./task-runner/queue.ts";
import {
  gitOrigin,
  recoverDeployment,
  resolveBunCache,
  runNext,
} from "./task-runner/run.ts";
import { configureBrowser, resolveBrowser } from "./task-runner/settings.ts";
import { watchTaskQueue } from "./task-runner/watch-queue.ts";
import { remoteBranchMatches } from "./task-runner/workflow.ts";

const usage = `Usage: bun --no-env-file run tasks:runner [--server <origin>] [--project <id> [--checkout <path>] [--deploy]] [--once | --dry-run]
       bun --no-env-file run tasks:runner --deploy-main
       bun --no-env-file run tasks:runner --login [--no-browser] [--server <origin>]
       bun --no-env-file run tasks:runner --configure-browser <executable>

Runs up to two not-started tasks in parallel. Tasks tagged ready take priority,
followed by tasks assigned to Oru. Orumai main runs deploy to production.
Other project runs publish a branch for review. --once attempts one task and
follows pending publications. --dry-run lists the next eligible task.
--checkout supplies a Git remote for a project in another repository.
--deploy pushes to the selected project's base branch and runs orumai:deploy.
Omit --project to run projectless tasks.
--deploy-main verifies and deploys the current origin/main without claiming tasks.`;
const credentialService = "orumai-task-runner";

async function runnerToken(origin: string) {
  const token =
    process.env.ORUMAI_RUNNER_TOKEN ??
    (await Bun.secrets.get({ service: credentialService, name: origin }));
  if (!Schema.is(CliTokenSecret)(token))
    throw new Error(
      "No valid runner credential. Run tasks:runner --login first.",
    );
  return token;
}

async function main() {
  const { values } = parseArgs({
    options: {
      server: { type: "string", default: defaultServerUrl },
      project: { type: "string" },
      checkout: { type: "string" },
      deploy: { type: "boolean" },
      login: { type: "boolean" },
      "no-browser": { type: "boolean" },
      "dry-run": { type: "boolean" },
      "deploy-main": { type: "boolean" },
      once: { type: "boolean" },
      "configure-browser": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const projectId = values.project;
  if (
    (values.checkout !== undefined || values.deploy) &&
    projectId === undefined
  )
    throw new Error("--checkout and --deploy require --project.");
  if (projectId !== undefined) {
    if (
      values.login ||
      values["configure-browser"] !== undefined ||
      values["deploy-main"]
    )
      throw new Error(usage);
    if (!Schema.is(ItemId)(projectId))
      throw new Error("--project requires a project ID.");
  }
  if (
    values["deploy-main"] &&
    (values.login ||
      values["no-browser"] ||
      values.once ||
      values["dry-run"] ||
      values["configure-browser"] !== undefined ||
      values.server !== defaultServerUrl)
  )
    throw new Error(usage);
  if (values["configure-browser"] !== undefined) {
    if (
      values.login ||
      values["no-browser"] ||
      values.once ||
      values["dry-run"]
    )
      throw new Error(usage);
    const executable = await configureBrowser(values["configure-browser"]);
    console.log(`Saved Chrome Headless Shell at ${executable}.`);
    return;
  }
  const origin = serverOrigin(values.server);
  if (values.login) {
    if (values.once || values["dry-run"]) throw new Error(usage);
    const token = await Effect.runPromise(
      browserLogin(
        origin,
        !values["no-browser"],
        "Orumai task runner",
        taskRunnerScopes,
      ),
    );
    await Bun.secrets.set({
      service: credentialService,
      name: origin,
      value: Redacted.value(token),
      persist: "local",
    });
    console.log(`Saved runner access for ${origin}.`);
    return;
  }
  if (values["no-browser"]) throw new Error(usage);
  const shutdown = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => shutdown.abort());
  const { signal } = shutdown;
  const token = values["deploy-main"] ? null : await runnerToken(origin);
  const useTaskQueue = async <A>(
    token: string,
    project: Project | null,
    use: (queue: TaskQueue) => Promise<A>,
  ) => {
    const queue = new TaskQueue(origin, token, signal, project);
    try {
      await queue.connect();
      return await use(queue);
    } finally {
      await queue.close();
    }
  };
  const project =
    token && projectId
      ? await useTaskQueue(token, null, (queue) => queue.getProject(projectId))
      : null;
  const source = resolve(import.meta.dir, "..");
  const readTarget = async () => {
    const orumaiRemote = await gitOrigin(source, signal);
    const orumaiRepository = githubRepository(orumaiRemote);
    const baseBranch = project?.baseBranch ?? "main";
    const checkout =
      values.checkout === undefined
        ? source
        : await realpath(resolve(values.checkout));
    const remote =
      checkout === source ? orumaiRemote : await gitOrigin(checkout, signal);
    const repository = githubRepository(remote);
    if (project && githubRepository(project.repositoryUrl) !== repository)
      throw new Error(
        "The checkout's GitHub origin must match the selected project. Supply --checkout for a different repository.",
      );
    return {
      checkout,
      remote,
      repository,
      baseBranch,
      orumaiRelease: repository === orumaiRepository && baseBranch === "main",
    };
  };
  if (values["dry-run"] && token) {
    if (project) await readTarget();
    await useTaskQueue(token, project, async (queue) => {
      const next = await queue.next();
      console.log(
        next
          ? `Next eligible task: ${new URL(taskPath(next.id), origin)}`
          : "No eligible tasks.",
      );
    });
    return;
  }

  const { checkout, remote, repository, baseBranch, orumaiRelease } =
    await readTarget();
  const scripted = Boolean(values.deploy && !orumaiRelease);
  const stateDirectory = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "orumai-task-runner",
  );
  const repositoryDirectory = orumaiRelease
    ? stateDirectory
    : join(stateDirectory, "projects", encodeURIComponent(repository));
  const directory = orumaiRelease
    ? repositoryDirectory
    : scripted
      ? join(repositoryDirectory, "deploy", encodeURIComponent(baseBranch))
      : join(repositoryDirectory, "review");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(repositoryDirectory, ".lock");
  const lock = await open(lockPath, "wx", 0o600).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      throw new Error(
        `A runner holds ${lockPath}. Remove the lock only after confirming that runner has stopped.`,
      );
    },
  );
  try {
    await lock.writeFile(String(process.pid));
    const production =
      orumaiRelease || scripted
        ? await productionDeployer({
            source,
            directory,
            remote,
            signal,
            ...(scripted ? { scripted: { baseBranch } } : {}),
          })
        : undefined;
    if (!token) {
      if (!production)
        throw new Error("--deploy-main requires the Orumai release workflow.");
      const { sha, versionId } = await production.deployMain();
      console.log(
        `Production is serving ${sha} (Worker version ${versionId}).`,
      );
      return;
    }

    if (!Bun.which("codex"))
      throw new Error("Install the Codex CLI on the runner.");
    const bunCache = await resolveBunCache(source, signal);
    const productionRun = production && {
      browser: orumaiRelease ? await resolveBrowser() : undefined,
      scripted,
      waitForDeployment: (signal: AbortSignal) =>
        waitForDirectDeployments(directory, origin, repository, signal),
    };
    const deployPrivatePaths = [
      ...new Set([
        ...(production?.privatePaths ?? []),
        productionEnvFile(source),
        join(source, ".env"),
        join(source, ".alchemy"),
        join(stateDirectory, "deployments"),
        join(directory, "deployments"),
        ...(checkout === source ? [] : [checkout]),
      ]),
    ];
    let legacyBuilds: Awaited<ReturnType<typeof cloudflareBuilds>> | undefined;
    const implementationFinished = new AbortController();
    const publishQueue = new PublishQueue();
    const withQueue = <A>(use: (queue: TaskQueue) => Promise<A>) =>
      useTaskQueue(token, project, use);
    const run = (claimed?: () => void) =>
      withQueue((queue) =>
        runNext(queue, {
          origin,
          source,
          remote,
          repository,
          baseBranch,
          directory,
          signal,
          bunCache,
          publishQueue,
          deployPrivatePaths,
          production: productionRun,
          claimed,
        }),
      );
    const implement = async (claimed?: () => void) => {
      if (signal.aborted) return false;
      try {
        return Boolean(await run(claimed));
      } catch (error) {
        if (signal.aborted) return false;
        if (values.once) throw error;
        console.error(error instanceof Error ? error.message : String(error));
        return false;
      }
    };
    const start = async () => {
      if (publishQueue.blocked) return;
      const claimed = Promise.withResolvers<boolean>();
      const done = implement(() => claimed.resolve(true)).then(() => {
        claimed.resolve(false);
      });
      return (await claimed.promise) ? { done } : undefined;
    };
    const implementations = (
      values.once
        ? implement()
        : watchTaskQueue({ origin, token, signal, start })
    ).finally(() => implementationFinished.abort());
    const deployments = watchDeployments({
      directory,
      origin,
      repository,
      signal,
      implementationFinished: values.once
        ? implementationFinished.signal
        : undefined,
      projectDeployment: scripted,
      checks: orumaiRelease
        ? () => {
            let check:
              | ReturnType<
                  Awaited<ReturnType<typeof cloudflareBuilds>>["checks"]
                >
              | undefined;
            return async (sha) => {
              legacyBuilds ??= await cloudflareBuilds(source, signal);
              check ??= legacyBuilds.checks(signal);
              return check.deployed(sha);
            };
          }
        : undefined,
      release: production?.observe,
      recover:
        production && orumaiRelease
          ? (deployment, run, failure, recoverySignal) =>
              withQueue((queue) =>
                recoverDeployment(queue, deployment, run, failure, {
                  source,
                  directory,
                  bunCache,
                  signal: recoverySignal,
                  publishQueue,
                  deployPrivatePaths: production.privatePaths,
                }),
              )
          : undefined,
      review: production
        ? undefined
        : (branch, sha) =>
            remoteBranchMatches(
              checkout,
              remote,
              branch,
              sha,
              AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            ),
      complete: (id, revision) =>
        withQueue((queue) => queue.complete(id, revision)),
      report: (id, runId, update) =>
        withQueue((queue) => queue.report(id, runId, update)),
    });
    try {
      await Promise.all([implementations, deployments]);
    } finally {
      shutdown.abort();
      await Promise.allSettled([implementations, deployments]);
      await production?.close();
    }
  } finally {
    await lock.close();
    await rm(lockPath);
  }
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
