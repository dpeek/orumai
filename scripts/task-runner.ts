import { defaultServerUrl } from "@orumai/core";
import { CliTokenSecret, taskRunnerScopes } from "@orumai/core/cli-auth";
import { serverOrigin } from "../apps/cli/src/credentials.ts";
import { browserLogin } from "../apps/cli/src/login.ts";
import { ItemId } from "../apps/web/src/items-contract.ts";
import type { Project } from "../apps/web/src/task-projects-contract.ts";
import { taskPath } from "../apps/web/src/tasks-contract.ts";
import { Effect, Redacted, Schema } from "effect";
import { mkdir, open, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cloudflareBuilds } from "./task-runner/cloudflare.ts";
import {
  waitForDirectDeployments,
  watchDeployments,
} from "./task-runner/deployments.ts";
import { githubRepository } from "./task-runner/git.ts";
import { productionDeployer } from "./task-runner/production.ts";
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

const usage = `Usage: bun --no-env-file run tasks:runner [--server <origin>] [--project <id>] [--once | --dry-run]
       bun --no-env-file run tasks:runner --deploy-main
       bun --no-env-file run tasks:runner --login [--no-browser] [--server <origin>]
       bun --no-env-file run tasks:runner --configure-browser <executable>

Runs up to two not-started tasks in parallel. Tasks tagged ready take priority,
followed by tasks assigned to Oru. A successful run pushes to origin/main
and deploys the verified commit to production. --once attempts one task and
follows pending deployments. --dry-run lists the next eligible task.
--project selects a project matching this Orumai checkout and its main branch.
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
    const remote = await gitOrigin(source, signal);
    const repository = githubRepository(remote);
    const baseBranch = project?.baseBranch ?? "main";
    // The existing publish and release workflow targets this checkout's main.
    if (
      project &&
      (baseBranch !== "main" ||
        githubRepository(project.repositoryUrl) !== repository)
    )
      throw new Error(
        "The selected project must match this Orumai checkout's GitHub repository and use the main branch.",
      );
    return { remote, repository, baseBranch };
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

  const { remote, repository, baseBranch } = await readTarget();
  const directory = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "orumai-task-runner",
  );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(directory, ".lock");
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
    const production = await productionDeployer({
      source,
      directory,
      remote,
      signal,
    });
    if (!token) {
      const { sha, versionId } = await production.deployMain();
      console.log(
        `Production is serving ${sha} (Worker version ${versionId}).`,
      );
      return;
    }

    if (!Bun.which("codex"))
      throw new Error("Install the Codex CLI on the runner.");
    const browser = await resolveBrowser();
    const bunCache = await resolveBunCache(source, signal);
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
          browser,
          bunCache,
          publishQueue,
          deployPrivatePaths: production.privatePaths,
          waitForProduction: (_sha, signal) =>
            waitForDirectDeployments(directory, origin, repository, signal),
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
      checks: () => {
        let check:
          | ReturnType<Awaited<ReturnType<typeof cloudflareBuilds>>["checks"]>
          | undefined;
        return async (sha) => {
          legacyBuilds ??= await cloudflareBuilds(source, signal);
          check ??= legacyBuilds.checks(signal);
          return check.deployed(sha);
        };
      },
      release: production.observe,
      recover: (deployment, run, failure, recoverySignal) =>
        withQueue((queue) =>
          recoverDeployment(queue, deployment, run, failure, {
            source,
            directory,
            bunCache,
            signal: recoverySignal,
            publishQueue,
            deployPrivatePaths: production.privatePaths,
          }),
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
      await production.close();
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
