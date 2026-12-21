import { mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultServerUrl } from "@orumai/core";
import { orumaiDeployment, productionEnvFile } from "../production-release.ts";
import type { Project } from "../../apps/web/src/task-projects-contract.ts";
import { cloudflareBuilds } from "./cloudflare.ts";
import {
  deploymentStatus,
  waitForDirectDeployments,
  watchDeployments,
} from "./deployments.ts";
import { githubRepository } from "./git.ts";
import { productionDeployer } from "./production.ts";
import type { PublishQueue } from "./publish-queue.ts";
import {
  withTaskQueue,
  type QueueConnection,
  type TaskQueue,
} from "./queue.ts";
import { gitOrigin, recoverDeployment, runNext } from "./run.ts";
import { previewHome } from "./run-preview.ts";
import { remoteBranchMatches } from "./workflow.ts";

export const runnerStateDirectory = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
  "orumai-task-runner",
);

export async function resolveProjectTarget(
  project: Project,
  {
    source,
    orumaiRemote,
    signal,
  }: { source: string; orumaiRemote: string; signal: AbortSignal },
  settings?: { checkout?: string },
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
  const repositoryDirectory = orumaiRelease
    ? runnerStateDirectory
    : join(runnerStateDirectory, "projects", encodeURIComponent(repository));
  const directory = orumaiRelease
    ? runnerStateDirectory
    : join(
        runnerStateDirectory,
        "projects",
        encodeURIComponent(repository),
        "deploy",
        encodeURIComponent(baseBranch),
      );
  return {
    project,
    repository,
    baseBranch,
    remote,
    checkout: checkout ?? source,
    orumaiRelease,
    repositoryDirectory,
    directory,
  };
}

export type ProjectTarget = Awaited<ReturnType<typeof resolveProjectTarget>>;
export type Candidate = NonNullable<Awaited<ReturnType<TaskQueue["next"]>>>;

export function runnerPrivatePaths(
  source: string,
  privateDirectories: readonly string[],
) {
  return [
    ...new Set([
      previewHome,
      join(homedir(), ".cloudflared"),
      productionEnvFile(source),
      join(source, ".env"),
      join(source, ".alchemy"),
      join(runnerStateDirectory, "deployments"),
      join(runnerStateDirectory, "service"),
      join(runnerStateDirectory, "planning"),
      ...privateDirectories,
    ]),
  ];
}

export async function openProjectRunner(
  target: ProjectTarget,
  {
    source,
    bunCache,
    publishQueue,
    releaseQueue,
    privateDirectories,
    watchLegacyReview,
    ...connection
  }: QueueConnection & {
    source: string;
    bunCache: string;
    publishQueue: PublishQueue;
    releaseQueue: PublishQueue;
    privateDirectories: readonly string[];
    watchLegacyReview: boolean;
  },
) {
  const { directory, remote, repository, orumaiRelease, baseBranch } = target;
  const shutdown = new AbortController();
  const signal = AbortSignal.any([connection.signal, shutdown.signal]);
  const { origin } = connection;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const production = await productionDeployer({
    source: target.checkout,
    directory,
    remote,
    signal,
    baseBranch,
    releaseQueue,
    ...(orumaiRelease ? await orumaiDeployment(source, signal) : {}),
  });
  const withQueue = <A>(
    project: Project | null,
    use: (queue: TaskQueue) => Promise<A>,
  ) => withTaskQueue({ ...connection, signal }, project, use);
  const privatePaths = runnerPrivatePaths(source, privateDirectories);
  let legacyBuilds: Awaited<ReturnType<typeof cloudflareBuilds>> | undefined;
  const review = (branch: string, sha: string) =>
    remoteBranchMatches(
      target.checkout,
      remote,
      branch,
      sha,
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    );
  const complete = (id: string, revision: string) =>
    withQueue(null, (queue) => queue.complete(id, revision));
  const report: TaskQueue["report"] = (id, runId, update) =>
    withQueue(null, (queue) => queue.report(id, runId, update));

  return {
    signal,
    pending: () => deploymentStatus(directory, origin, repository),
    async deployMain() {
      if (!orumaiRelease)
        throw new Error("Only Orumai main can be deployed manually.");
      // Exclude pushes between choosing the remote SHA and applying it. Do
      // not wait on a recovery that may itself need this publication slot.
      const slot = publishQueue.request();
      try {
        await slot.enter(signal);
        if (
          (await deploymentStatus(directory, origin, repository)).some(
            (item) => item.direct,
          )
        )
          throw new Error(
            "An automatic release is pending. Retry after it finishes.",
          );
        return await production.deployMain();
      } finally {
        slot.release();
      }
    },
    get blocked() {
      return signal.aborted || publishQueue.blocked;
    },
    next: (project: Project) => withQueue(project, (queue) => queue.next()),
    run: (
      projectTarget: ProjectTarget,
      candidate?: Candidate,
      claimed?: (id: string, title: string) => void,
      intake?: AbortSignal,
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
            legacyOrumaiSession: orumaiRelease,
            waitForDeployment: (signal) =>
              waitForDirectDeployments(directory, origin, repository, signal),
            claimed,
            intake,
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
    watch: async (implementationFinished: AbortSignal, once: boolean) => {
      const watcher = {
        origin,
        repository,
        signal,
        implementationFinished,
        review,
        complete,
        report,
      };
      const results = await Promise.allSettled(
        [
          watchDeployments({
            ...watcher,
            directory,
            projectDeployment: !orumaiRelease,
            ...(orumaiRelease ? { liveUrl: defaultServerUrl } : {}),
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
            release: production.observe,
            assertApproval: (check) =>
              withQueue(null, (queue) => queue.assertApproval(check)),
            recover: orumaiRelease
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
          }),
          ...(watchLegacyReview
            ? [
                watchDeployments({
                  ...watcher,
                  directory: join(target.repositoryDirectory, "review"),
                }),
              ]
            : []),
        ].map((result) =>
          result.catch((error: unknown) => {
            if (!once) shutdown.abort();
            throw error;
          }),
        ),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
    stop: () => shutdown.abort(),
    async close() {
      shutdown.abort();
      await production.close();
    },
  };
}
