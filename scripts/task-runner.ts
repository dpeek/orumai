import { defaultServerUrl } from "@orumai/core";
import type { RunnerControl } from "./task-runner/control.ts";
import { maxProjectSessions } from "../apps/web/src/task-run-contract.ts";
import { taskPath } from "../apps/web/src/tasks-contract.ts";
import { join } from "node:path";
import { orumaiDeployment } from "./production-release.ts";
import {
  openProjectRunner,
  resolveProjectTarget,
  runnerPrivatePaths,
  runnerStateDirectory,
  type Candidate,
  type ProjectTarget,
} from "./task-runner/project-runner.ts";
import {
  projectChatDirectory,
  projectChatWorker,
} from "./task-runner/project-chat.ts";
import { productionDeployer } from "./task-runner/production.ts";
import {
  automaticPlanningWorker,
  planningWorker,
} from "./task-runner/planning.ts";
import { PublishQueue } from "./task-runner/publish-queue.ts";
import { withTaskQueue } from "./task-runner/queue.ts";
import { runRequirementHarness } from "./task-runner/requirement-harness.ts";
import { gitOrigin, resolveBunCache } from "./task-runner/run.ts";
import { lockRunner } from "./task-runner/runner-lock.ts";
import { loadProjectSettings } from "./task-runner/settings.ts";
import { watchTaskQueue } from "./task-runner/watch-queue.ts";
import { captureCommand } from "./task-runner/workflow.ts";

const reportFailure = (label: string, error: unknown) =>
  console.error(
    `${label}: ${error instanceof Error ? error.message : String(error)}`,
  );

async function candidates<Target extends ProjectTarget>(
  targets: readonly Target[],
  next: (target: Target) => Promise<Candidate | undefined>,
) {
  const results = await Promise.allSettled(targets.map(next));
  const ready = results.flatMap((result, index) => {
    const target = targets[index]!;
    if (result.status === "rejected") {
      reportFailure(target.project.name, result.reason);
      return [];
    }
    return result.value ? [{ target, candidate: result.value }] : [];
  });
  if (results.length && results.every((result) => result.status === "rejected"))
    throw new Error("Could not inspect any project queue.");
  return ready;
}

type RunnerMode =
  | { mode: "deploy-main" }
  | { mode: "watch" | "once" | "dry-run"; origin: string; token: string };

export async function runTaskRunner(
  options: RunnerMode,
  control?: RunnerControl,
) {
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await run(options, shutdown, control);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function run(
  options: RunnerMode,
  shutdown: AbortController,
  control?: RunnerControl,
) {
  const { signal } = shutdown;
  const root = await captureCommand(
    ["git", "rev-parse", "--show-toplevel"],
    process.cwd(),
    signal,
  );
  const source = root.stdout;
  if (
    root.exitCode !== 0 ||
    !(await Bun.file(
      join(source, "scripts/task-runner/workflow-client.ts"),
    ).exists())
  )
    throw new Error("Run oru runner from an Orumai Git checkout.");
  const orumaiRemote = await gitOrigin(source, signal);

  if (options.mode === "deploy-main") {
    await using lock = await lockRunner(runnerStateDirectory);
    const production = await productionDeployer({
      source,
      directory: runnerStateDirectory,
      remote: orumaiRemote,
      signal,
      baseBranch: "main",
      ...(await orumaiDeployment(source, signal)),
    });
    const { sha, versionId } = await production.deployMain();
    console.log(
      `Production is serving ${sha}${versionId ? ` (Worker version ${versionId})` : ""}.`,
    );
    return;
  }

  const { origin, token } = options;
  const connection = { origin, token, signal };
  const [projects, settings] = await Promise.all([
    withTaskQueue(connection, null, (queue) => queue.listProjects()),
    loadProjectSettings(),
  ]);
  const targets = (
    await Promise.all(
      projects.map(async (project) => {
        try {
          return await resolveProjectTarget(
            project,
            { source, orumaiRemote, signal },
            settings[project.id],
          );
        } catch (error) {
          reportFailure(`Skipping ${project.name}`, error);
          return undefined;
        }
      }),
    )
  ).filter((target) => target !== undefined);

  if (options.mode === "dry-run") {
    const next = await candidates(targets, ({ project }) =>
      withTaskQueue(connection, project, (queue) => queue.next()),
    );
    for (const { target, candidate } of next)
      console.log(
        `${target.project.name}: ${new URL(taskPath(candidate.id), origin)}`,
      );
    if (!next.length) console.log("No eligible project tasks.");
    return;
  }
  if (!targets.length && options.mode !== "watch")
    throw new Error("No runnable projects were found.");
  if (!Bun.which("codex"))
    throw new Error("Install the Codex CLI on the runner.");

  await using lock = control
    ? undefined
    : await lockRunner(runnerStateDirectory);
  const repositoryLocks = new Map<string, AsyncDisposable>();
  const runners = new Map<
    string,
    Awaited<ReturnType<typeof openProjectRunner>> | undefined
  >();
  await using resources = {
    async [Symbol.asyncDispose]() {
      shutdown.abort();
      await Promise.allSettled(
        [...runners.values()].map((runner) => runner?.close()),
      );
      await Promise.all(
        [...repositoryLocks.values()].map((lock) =>
          lock[Symbol.asyncDispose](),
        ),
      );
    },
  };
  const watchedLegacyReviews = new Set<string>();
  const repositoryQueues = new Map<
    string,
    { publishQueue: PublishQueue; releaseQueue: PublishQueue }
  >();
  const bunCache = await resolveBunCache(source, signal);
  const privateDirectories = targets.flatMap(
    ({ directory, repositoryDirectory, orumaiRelease }) => [
      join(directory, "deployments"),
      ...(orumaiRelease
        ? []
        : [join(repositoryDirectory, "review", "deployments")]),
    ],
  );

  for (const target of targets) {
    const { directory, repositoryDirectory, repository } = target;
    if (runners.has(directory)) continue;
    try {
      if (
        repositoryDirectory !== runnerStateDirectory &&
        !repositoryLocks.has(repositoryDirectory)
      )
        repositoryLocks.set(
          repositoryDirectory,
          await lockRunner(repositoryDirectory),
        );
      const queues = repositoryQueues.get(repository) ?? {
        publishQueue: new PublishQueue(),
        releaseQueue: new PublishQueue(),
      };
      repositoryQueues.set(repository, queues);
      const watchLegacyReview =
        !target.orumaiRelease && !watchedLegacyReviews.has(repository);
      runners.set(
        directory,
        await openProjectRunner(target, {
          ...connection,
          ...queues,
          source,
          bunCache,
          privateDirectories,
          watchLegacyReview,
        }),
      );
      if (watchLegacyReview) watchedLegacyReviews.add(repository);
    } catch (error) {
      reportFailure(`Skipping ${target.project.name}`, error);
      runners.set(directory, undefined);
    }
  }

  const activeTargets = targets.flatMap((target) => {
    const runner = runners.get(target.directory);
    return runner ? [{ ...target, runner }] : [];
  });
  if (!activeTargets.length && options.mode === "once")
    throw new Error("No project runners could start.");
  const once = options.mode === "once";
  const intake = control
    ? AbortSignal.any([signal, control.intake.signal])
    : signal;
  if (control) {
    const main = activeTargets.find((target) => target.orumaiRelease);
    if (main && origin === defaultServerUrl)
      control.deploy = main.runner.deployMain;
    control.pending = async () =>
      (
        await Promise.all(
          [...runners.values()].map((runner) => runner?.pending() ?? []),
        )
      ).flat();
    control.ready = true;
    console.log(`Watching ${activeTargets.length} projects on ${origin}.`);
  }
  const implementationFinished = new AbortController();
  const runOnce = async () => {
    const next = await candidates(activeTargets, (target) =>
      target.runner.next(target.project),
    );
    const selected =
      next.find(({ candidate }) => candidate.source === "ready-tag") ?? next[0];
    if (selected)
      await selected.target.runner.run(selected.target, selected.candidate);
    else console.log("No eligible project tasks.");
  };
  const tasks = control?.tasks ?? new Map();
  const chats = control?.chats ?? new Set<string>();
  const workers = activeTargets.map(({ runner, ...target }) => ({
    start: async () => {
      if (runner.blocked) return;
      const claimed = Promise.withResolvers<boolean>();
      let current: string | undefined;
      const done = runner
        .run(
          target,
          undefined,
          (taskId, title) => {
            current = taskId;
            tasks.set(taskId, {
              project: target.project.name,
              taskId,
              title,
            });
            claimed.resolve(true);
          },
          intake,
        )
        .finally(() => {
          if (current) tasks.delete(current);
        })
        .then(
          () => claimed.resolve(false),
          (error: unknown) => {
            claimed.resolve(false);
            if (!runner.signal.aborted)
              reportFailure(target.project.name, error);
          },
        );
      return (await claimed.promise) ? { done } : undefined;
    },
    failed: (error: unknown) => reportFailure(target.project.name, error),
  }));
  if (!once) {
    const directory = projectChatDirectory(runnerStateDirectory);
    workers.push(
      planningWorker(
        connection,
        targets,
        join(runnerStateDirectory, "planning"),
        (error) => reportFailure("Planning", error),
      ),
      automaticPlanningWorker(
        connection,
        targets,
        join(runnerStateDirectory, "planning"),
        (error) => reportFailure("Automatic planning", error),
        (options) => runRequirementHarness({ ...options, bunCache }),
        undefined,
        () =>
          !intake.aborted &&
          !control?.manual &&
          tasks.size + chats.size < maxProjectSessions,
      ),
      projectChatWorker(
        connection,
        targets,
        directory,
        {
          source,
          bunCache,
          denied: runnerPrivatePaths(source, [
            ...privateDirectories,
            directory,
            ...targets
              .filter((target) => target.checkout !== source)
              .map((target) => target.checkout),
          ]),
        },
        (error) => reportFailure("Project chat", error),
        chats,
      ),
    );
  }
  const implementations = (
    once
      ? runOnce()
      : watchTaskQueue({ ...connection, signal: intake, workers }).catch(
          (error: unknown) => {
            shutdown.abort();
            throw error;
          },
        )
  ).finally(() => implementationFinished.abort());
  const deployments = [...runners.entries()].flatMap(([directory, runner]) =>
    runner
      ? [
          runner
            .watch(implementationFinished.signal, once)
            .catch((error: unknown) => {
              if (once) throw error;
              runner.stop();
              reportFailure(directory, error);
            }),
        ]
      : [],
  );
  const results = await Promise.allSettled([implementations, ...deployments]);
  await control?.manual?.catch(() => {});
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
