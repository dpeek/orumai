import { mkdir, open, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Project } from "../../apps/web/src/task-projects-contract.ts";
import { cloudflareBuilds } from "./cloudflare.ts";
import { waitForDirectDeployments, watchDeployments } from "./deployments.ts";
import { githubRepository } from "./git.ts";
import { productionDeployer, productionEnvFile } from "./production.ts";
import type { PublishQueue } from "./publish-queue.ts";
import {
  withTaskQueue,
  type QueueConnection,
  type TaskQueue,
} from "./queue.ts";
import { gitOrigin, recoverDeployment, runNext } from "./run.ts";
import { resolveBrowser } from "./settings.ts";
import { remoteBranchMatches } from "./workflow.ts";

export const runnerStateDirectory = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
  "orumai-task-runner",
);

export async function lockRunner(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, ".lock");
  const lock = await open(path, "wx", 0o600).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      throw new Error(
        `A runner holds ${path}. Remove the lock only after confirming that runner has stopped.`,
      );
    },
  );
  const release = async () => {
    try {
      await lock.close();
    } finally {
      await rm(path);
    }
  };
  try {
    await lock.writeFile(String(process.pid));
    return { [Symbol.asyncDispose]: release };
  } catch (error) {
    await release();
    throw error;
  }
}

export async function resolveProjectTarget(
  project: Project,
  {
    source,
    orumaiRemote,
    signal,
  }: { source: string; orumaiRemote: string; signal: AbortSignal },
  settings?: { checkout?: string; deploy?: boolean },
) {
  const repository = githubRepository(project.repositoryUrl);
  const orumaiRepository = githubRepository(orumaiRemote);
  const { baseBranch } = project;
  const checkout = settings?.checkout
    ? await realpath(settings.checkout)
    : null;
  const remote = checkout
    ? await gitOrigin(checkout, signal)
    : repository === orumaiRepository
      ? orumaiRemote
      : project.repositoryUrl;
  if (githubRepository(remote) !== repository)
    throw new Error(
      "The local checkout's GitHub origin must match the project repository.",
    );
  const orumaiRelease =
    repository === orumaiRepository && baseBranch === "main";
  const scripted = Boolean(settings?.deploy && !orumaiRelease);
  const repositoryDirectory = orumaiRelease
    ? runnerStateDirectory
    : join(runnerStateDirectory, "projects", encodeURIComponent(repository));
  const directory = orumaiRelease
    ? runnerStateDirectory
    : join(
        runnerStateDirectory,
        "projects",
        encodeURIComponent(repository),
        ...(scripted ? ["deploy", encodeURIComponent(baseBranch)] : ["review"]),
      );
  return {
    project,
    repository,
    baseBranch,
    remote,
    checkout: checkout ?? source,
    orumaiRelease,
    scripted,
    repositoryDirectory,
    directory,
  };
}

export type ProjectTarget = Awaited<ReturnType<typeof resolveProjectTarget>>;
export type Candidate = NonNullable<Awaited<ReturnType<TaskQueue["next"]>>>;

export async function openProjectRunner(
  target: ProjectTarget,
  {
    source,
    bunCache,
    publishQueue,
    releaseQueue,
    privateDirectories,
    ...connection
  }: QueueConnection & {
    source: string;
    bunCache: string;
    publishQueue: PublishQueue;
    releaseQueue: PublishQueue;
    privateDirectories: readonly string[];
  },
) {
  const { directory, remote, repository, orumaiRelease, scripted, baseBranch } =
    target;
  const shutdown = new AbortController();
  const signal = AbortSignal.any([connection.signal, shutdown.signal]);
  const { origin } = connection;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const browser = orumaiRelease ? await resolveBrowser() : undefined;
  const production =
    orumaiRelease || scripted
      ? await productionDeployer({
          source,
          directory,
          remote,
          signal,
          releaseQueue,
          ...(scripted ? { scripted: { baseBranch } } : {}),
        })
      : undefined;
  const productionRun = production && {
    browser,
    scripted,
    waitForDeployment: (signal: AbortSignal) =>
      waitForDirectDeployments(directory, origin, repository, signal),
  };
  const withQueue = <A>(
    project: Project | null,
    use: (queue: TaskQueue) => Promise<A>,
  ) => withTaskQueue({ ...connection, signal }, project, use);
  const privatePaths = [
    ...new Set([
      ...(production?.privatePaths ?? []),
      productionEnvFile(source),
      join(source, ".env"),
      join(source, ".alchemy"),
      join(runnerStateDirectory, "deployments"),
      ...privateDirectories,
    ]),
  ];
  let legacyBuilds: Awaited<ReturnType<typeof cloudflareBuilds>> | undefined;

  return {
    signal,
    get blocked() {
      return signal.aborted || publishQueue.blocked;
    },
    next: (project: Project) => withQueue(project, (queue) => queue.next()),
    run: (
      projectTarget: ProjectTarget,
      candidate?: Candidate,
      claimed?: () => void,
    ) =>
      withQueue(projectTarget.project, (queue) =>
        runNext(
          queue,
          {
            origin,
            source,
            directory,
            repository,
            signal,
            bunCache,
            publishQueue,
            production: productionRun,
            claimed,
            remote: projectTarget.remote,
            baseBranch: projectTarget.baseBranch,
            deployPrivatePaths:
              projectTarget.checkout === source
                ? privatePaths
                : [...privatePaths, projectTarget.checkout],
          },
          candidate,
        ),
      ),
    watch: (implementationFinished?: AbortSignal) =>
      watchDeployments({
        directory,
        origin,
        repository,
        signal,
        implementationFinished,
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
                withQueue(null, (queue) =>
                  recoverDeployment(queue, deployment, run, failure, {
                    source,
                    directory,
                    bunCache,
                    signal: recoverySignal,
                    publishQueue,
                    deployPrivatePaths: privatePaths,
                  }),
                )
            : undefined,
        review: production
          ? undefined
          : (branch, sha) =>
              remoteBranchMatches(
                target.checkout,
                remote,
                branch,
                sha,
                AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
              ),
        complete: (id, revision) =>
          withQueue(null, (queue) => queue.complete(id, revision)),
        report: (id, runId, update) =>
          withQueue(null, (queue) => queue.report(id, runId, update)),
      }),
    stop: () => shutdown.abort(),
    async close() {
      shutdown.abort();
      await production?.close();
    },
  };
}
