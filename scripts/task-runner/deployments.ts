import { Schema } from "effect";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { ItemId } from "../../apps/web/src/items-contract.ts";
import {
  DeliveryDetails,
  TaskRunSummary,
  TaskReleaseMode,
  type TaskApprovalCheck,
  type TaskRunUpdate,
  type TaskRunUpdateReceipt,
} from "../../apps/web/src/task-run-contract.ts";
import type { ProductionDeployment } from "./cloudflare.ts";
import { recordRunEvent } from "./events.ts";
import { GitSha } from "./git.ts";

export const AgentSessionId = Schema.String.check(Schema.isUUID());

const Deployment = Schema.Struct({
  taskId: ItemId,
  runId: Schema.optionalKey(ItemId),
  revision: ItemId,
  sha: GitSha,
  origin: Schema.String,
  repository: Schema.String,
  createdAt: Schema.Int,
  activate: Schema.optionalKey(Schema.Literal(true)),
  summary: Schema.optionalKey(TaskRunSummary),
  direct: Schema.optionalKey(Schema.Literal(true)),
  approvedRelease: Schema.optionalKey(TaskReleaseMode),
  evidence: Schema.optionalKey(DeliveryDetails),
  reviewBranch: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^codex\/[a-f0-9-]+$/)),
  ),
  sessionId: Schema.optionalKey(AgentSessionId),
  repair: Schema.optionalKey(Schema.Literal(true)),
  recovery: Schema.optionalKey(
    Schema.Struct({
      reason: Schema.String,
      buildUrl: Schema.NullOr(Schema.String),
    }),
  ),
});
type Deployment = typeof Deployment.Type;
export type Recovery = Deployment & { runId: string; sessionId: string };
const deploymentTimeout = 30 * 60_000;
const pollInterval = 10_000;
const pushesInFlight = new Set<string>();
const implementationRuns = new Set<string>();
let changed = new AbortController();

export function notifyDeploymentChange() {
  changed.abort();
  changed = new AbortController();
}

export function trackImplementation(run: string) {
  implementationRuns.add(run);
  return () => {
    implementationRuns.delete(run);
    notifyDeploymentChange();
  };
}

const deploymentFile = (directory: string, run: string, repair = false) =>
  join(
    directory,
    "deployments",
    `${basename(run)}${repair ? ".repair" : ".json"}`,
  );

const pendingDeployments = (directory: string) =>
  readdir(join(directory, "deployments")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );

const readDeployment = async (file: string) => {
  const json = await readFile(file, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (json !== undefined)
    return Schema.decodeUnknownSync(Deployment)(JSON.parse(json));
};

export async function deploymentStatus(
  directory: string,
  origin: string,
  repository: string,
  exceptRun?: string,
) {
  const candidates = (await pendingDeployments(directory)).filter(
    (name) =>
      name.endsWith(".json") &&
      (!exceptRun || name !== `${basename(exceptRun)}.json`),
  );
  const releases = await Promise.all(
    candidates.map((name) =>
      readDeployment(join(directory, "deployments", name)),
    ),
  );
  return releases.flatMap((item) =>
    item?.origin === origin && item.repository === repository
      ? [
          {
            repository,
            taskId: item.taskId,
            sha: item.sha,
            direct: item.direct === true,
          },
        ]
      : [],
  );
}

export async function waitForDirectDeployments(
  directory: string,
  origin: string,
  repository: string,
  signal: AbortSignal,
  exceptRun?: string,
) {
  while (true) {
    signal.throwIfAborted();
    const pending = await deploymentStatus(
      directory,
      origin,
      repository,
      exceptRun,
    );
    if (!pending.some((item) => item.direct)) return;
    await setTimeout(1_000, undefined, { signal });
  }
}

export async function savePendingDeployment(
  directory: string,
  run: string,
  deployment: Omit<Deployment, "createdAt">,
) {
  const pending = join(directory, "deployments");
  await mkdir(pending, { recursive: true, mode: 0o700 });
  await writeDeployment(deploymentFile(directory, run, deployment.repair), {
    ...deployment,
    createdAt: Date.now(),
  });
}

async function writeDeployment(file: string, deployment: Deployment) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(deployment) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function preparePendingPush(
  directory: string,
  run: string,
  deployment: Omit<Deployment, "createdAt" | "activate">,
) {
  // Persist before sending the push. A restart can reconcile this candidate
  // if the process exited before it learned whether the push was accepted.
  const file = deploymentFile(directory, run, deployment.repair);
  pushesInFlight.add(file);
  try {
    await savePendingDeployment(directory, run, {
      ...deployment,
      activate: true,
    });
  } catch (error) {
    pushesInFlight.delete(file);
    throw error;
  }
  return async (track: boolean) => {
    if (!track) await rm(file, { force: true });
    pushesInFlight.delete(file);
    if (track && (deployment.direct || deployment.reviewBranch))
      notifyDeploymentChange();
  };
}

export async function watchDeployments(options: {
  directory: string;
  origin: string;
  repository: string;
  signal: AbortSignal;
  implementationFinished?: AbortSignal;
  checks?: () => (sha: string) => Promise<ProductionDeployment | undefined>;
  review?: (branch: string, sha: string) => Promise<boolean>;
  projectDeployment?: boolean;
  liveUrl?: string;
  assertApproval?: (check: TaskApprovalCheck) => Promise<void>;
  release?: (
    sha: string,
    run: string,
    repair?: boolean,
    beforeApply?: () => Promise<void>,
  ) => Promise<ProductionDeployment | undefined>;
  recover?: (
    deployment: Recovery,
    run: string,
    failure: ProductionDeployment,
    signal: AbortSignal,
  ) => Promise<string>;
  complete: (
    taskId: string,
    revision: string,
  ) => Promise<"completed" | "changed">;
  report: (
    taskId: string,
    runId: string,
    update: TaskRunUpdate,
  ) => Promise<typeof TaskRunUpdateReceipt.Type.status>;
}) {
  const { directory, origin, repository, signal, implementationFinished } =
    options;
  const pending = join(directory, "deployments");
  const reported = new Map<string, string>();
  const activated = new Set<string>();
  const stopRecoveries = new AbortController();
  const recoverySignal = AbortSignal.any([signal, stopRecoveries.signal]);
  const recoveries = new Map<
    string,
    {
      done: Promise<void>;
      reason?: string;
    }
  >();
  let failed = false;

  await using recoveryLifetime = {
    async [Symbol.asyncDispose]() {
      stopRecoveries.abort();
      await Promise.allSettled(
        [...recoveries.values()].map(({ done }) => done),
      );
    },
  };

  while (!signal.aborted) {
    // Read this before scanning. A finishing implementation can add a file
    // while we scan and must get a subsequent pass in --once mode.
    const implementationDone = implementationFinished?.aborted;
    const change = changed.signal;
    const names = await pendingDeployments(directory);
    const check = options.checks?.();
    let waiting = false;
    for (const name of names) {
      if (signal.aborted) return;
      if (!name.endsWith(".json")) continue;
      const file = join(pending, name);
      if (pushesInFlight.has(file)) continue;
      const deployment = await readDeployment(file);
      if (
        !deployment ||
        deployment.origin !== origin ||
        deployment.repository !== repository
      )
        continue;
      const { taskId, runId, revision, sha, createdAt } = deployment;
      const attempt =
        deployment.repair || deployment.recovery
          ? "recovery"
          : "implementation";
      const evidence = deployment.recovery
        ? {}
        : { ...deployment.evidence, candidateCommit: sha };
      const updateEvidence = async (
        update: DeliveryDetails,
        outcome?: "failed",
      ) => {
        if (!runId || !deployment.approvedRelease) return;
        await options
          .report(taskId, runId, {
            phase: "delivery-evidence",
            attempt: outcome ? "implementation" : attempt,
            evidence: update,
            ...(outcome ? { outcome } : {}),
          })
          .catch(() => undefined);
      };
      const recordFailedDeployment = (reason: string, url: string | null) =>
        updateEvidence(
          {
            ...deployment.evidence,
            candidateCommit: sha,
            reason: reason.slice(0, 2_000).toWellFormed(),
            ...(url ? { deploymentDetailsUrl: url } : {}),
          },
          "failed",
        );
      const run = join(directory, name.slice(0, -5));
      const record = (phase: string, detail: Record<string, unknown>) =>
        recordRunEvent(run, taskId, origin, phase, { sha, ...detail });
      if (deployment.reviewBranch) {
        const branch = deployment.reviewBranch;
        if (!options.review || !runId) continue;
        if (implementationRuns.has(run)) {
          waiting = true;
          continue;
        }
        try {
          const published = await options.review(branch, sha);
          const reviewUrl = `https://github.com/${repository}/tree/${branch}`;
          const reason = `The remote review branch ${branch} does not point to ${sha}.`;
          const status = await options.report(
            taskId,
            runId,
            published
              ? {
                  phase: "finished",
                  outcome: "published",
                  reviewUrl,
                  ...(deployment.approvedRelease
                    ? { delivery: { ...evidence, resultCommit: sha } }
                    : {}),
                  ...(deployment.summary
                    ? { summary: deployment.summary }
                    : {}),
                }
              : {
                  phase: "finished",
                  outcome: "publish-failed",
                  reason,
                  ...(deployment.approvedRelease
                    ? {
                        delivery: evidence,
                        ...(deployment.summary
                          ? { summary: deployment.summary }
                          : {}),
                      }
                    : {}),
                },
          );
          await record(
            status === "stale"
              ? "review-report-skipped"
              : published
                ? "published-for-review"
                : "publish-failed",
            published ? { reviewUrl } : { reason },
          );
          await rm(file);
          reported.delete(name);
          if (!published) failed = true;
        } catch (error) {
          if (signal.aborted) return;
          const reason = error instanceof Error ? error.message : String(error);
          if (reported.get(name) !== reason) {
            await record("review-waiting", { reason });
            reported.set(name, reason);
            await updateEvidence({ ...evidence, releaseUnconfirmed: true });
          }
          if (implementationDone && Date.now() - createdAt >= deploymentTimeout)
            throw new Error(
              "Could not confirm the review branch. Check the runner logs.",
            );
          waiting = true;
        }
        continue;
      }
      let production: ProductionDeployment | undefined;
      let reason: string | undefined;
      try {
        if (deployment.recovery && runId) {
          const recovery = recoveries.get(name);
          if (recovery && recovery.reason === undefined) {
            await options.report(taskId, runId, {
              phase: "heartbeat",
              activePhase: "deployment",
              ...(deployment.recovery.buildUrl
                ? { deploymentUrl: deployment.recovery.buildUrl }
                : {}),
            });
            waiting = true;
            continue;
          }
          await recordFailedDeployment(
            deployment.recovery.reason,
            deployment.recovery.buildUrl,
          );
          const repair = deploymentFile(directory, run, true);
          if (await readDeployment(repair)) {
            await rename(repair, file);
            recoveries.delete(name);
            activated.delete(name);
            reported.delete(name);
            notifyDeploymentChange();
            waiting = true;
            continue;
          }
          production = {
            sha,
            conclusion: "failure",
            buildUrl: deployment.recovery.buildUrl,
            reason: `${deployment.recovery.reason} ${recovery?.reason ?? "Agent recovery was interrupted. See the recovery log."}`,
          };
        } else {
          // This callback runs once the release queue grants the slot and
          // the exact candidate has been prepared, including after restart.
          const beforeApply = deployment.approvedRelease
            ? async () => {
                if (
                  !runId ||
                  !options.assertApproval ||
                  deployment.approvedRelease !== "deploy"
                )
                  throw new Error(
                    "This release requires a current deployment approval.",
                  );
                await options.assertApproval({
                  taskId,
                  runId,
                  revision,
                  releaseMode: "deploy",
                });
              }
            : undefined;
          production = deployment.direct
            ? await options.release?.(sha, run, deployment.repair, beforeApply)
            : await check?.(sha);
        }
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      if (signal.aborted) return;
      const deploymentUrl = production?.buildUrl ?? undefined;
      const timeout =
        !deployment.direct && Date.now() - createdAt >= deploymentTimeout;
      try {
        if (deployment.activate && runId && !activated.has(name)) {
          await options.report(taskId, runId, {
            phase: "deployment",
            ...(deployment.summary ? { summary: deployment.summary } : {}),
          });
          activated.add(name);
        }
        if (production?.conclusion && implementationRuns.has(run)) {
          if (runId)
            await options.report(taskId, runId, {
              phase: "heartbeat",
              activePhase: "deployment",
              deploymentUrl,
            });
          waiting = true;
          continue;
        }
        if (production?.conclusion === "success") {
          const status = runId
            ? await options.report(taskId, runId, {
                phase: "finished",
                outcome: options.projectDeployment
                  ? "project-deployed"
                  : "deployed",
                deploymentUrl,
                ...(deployment.approvedRelease
                  ? {
                      delivery: {
                        ...evidence,
                        attempt,
                        resultCommit: production.sha,
                        ...(options.liveUrl
                          ? { liveUrl: options.liveUrl }
                          : {}),
                      },
                    }
                  : {}),
              })
            : await options.complete(taskId, revision);
          await record(
            status === "completed" || status === "updated"
              ? "completed"
              : "completion-skipped",
            {
              deployedSha: production.sha,
              versionId: production.versionId,
              buildUrl: production.buildUrl,
              ...(status !== "completed" && status !== "updated"
                ? { reason: "The task changed after it was claimed." }
                : {}),
            },
          );
          await rm(file);
          if (deployment.direct) {
            await Promise.allSettled(
              ["repo", "upstream.git"].map((path) =>
                rm(join(run, path), { recursive: true, force: true }),
              ),
            );
          }
          reported.delete(name);
          activated.delete(name);
          continue;
        }
        if (production?.conclusion)
          reason =
            production.reason ??
            `Cloudflare reported ${production.conclusion}.`;
        const needsApproval =
          production?.conclusion === "failure" && production.approvalRequired;
        if (needsApproval)
          reason = `Release of ${sha} is on hold for separate production approval.`;
        if (
          production?.conclusion === "failure" &&
          !needsApproval &&
          deployment.direct &&
          !deployment.repair &&
          !deployment.recovery &&
          runId &&
          deployment.sessionId &&
          options.recover
        ) {
          const status = await options.report(taskId, runId, {
            phase: "heartbeat",
            activePhase: "deployment",
            reason: "Deployment failed. The original agent is investigating.",
            deploymentUrl,
          });
          if (status !== "stale") {
            await record("deployment-recovery-started", { reason });
            await writeDeployment(file, {
              ...deployment,
              recovery: {
                reason: reason ?? "Deployment failed.",
                buildUrl: production.buildUrl,
              },
            });
            await recordFailedDeployment(
              reason ?? "Deployment failed.",
              production.buildUrl,
            );
            const recovery = {
              done: Promise.resolve(),
              reason: undefined as string | undefined,
            };
            recoveries.set(name, recovery);
            recovery.done = options
              .recover(
                { ...deployment, runId, sessionId: deployment.sessionId },
                run,
                production,
                recoverySignal,
              )
              .then(
                (result) => {
                  recovery.reason = result;
                },
                () => {
                  recovery.reason =
                    "The original agent could not be resumed. See the recovery log.";
                },
              )
              .finally(notifyDeploymentChange);
            waiting = true;
            continue;
          }
        }
        if (timeout || (runId && production?.conclusion)) {
          const status = runId
            ? await options.report(taskId, runId, {
                phase: "finished",
                outcome: "deployment-failed",
                reason: reason?.slice(0, 2_000),
                deploymentUrl,
                ...(deployment.approvedRelease
                  ? {
                      delivery: {
                        ...evidence,
                        attempt,
                        confirmedFailure: !!production?.conclusion,
                        ...(needsApproval && {
                          approvalRequired: true as const,
                        }),
                      },
                    }
                  : {}),
              })
            : "updated";
          if (status === "stale") {
            await record("deployment-tracking-skipped", {
              reason: "This run is no longer active.",
            });
          } else {
            await record(timeout ? "deployment-timeout" : "deployment-failed", {
              reason:
                reason ??
                "No successful production deployment after 30 minutes.",
              buildUrl: deploymentUrl,
            });
            failed = true;
          }
          await rm(file);
          recoveries.delete(name);
          reported.delete(name);
          activated.delete(name);
          continue;
        }
        if (
          runId &&
          (await options.report(taskId, runId, {
            phase: "heartbeat",
            activePhase: "deployment",
            deploymentUrl,
          })) === "stale" &&
          !deployment.direct
        ) {
          await record("deployment-tracking-skipped", {
            reason: "This run is no longer active.",
          });
          await rm(file);
          reported.delete(name);
          activated.delete(name);
          continue;
        }
      } catch (error) {
        if (signal.aborted) return;
        reason = error instanceof Error ? error.message : String(error);
      }

      if (reason && reported.get(name) !== reason) {
        await record(
          production?.conclusion && production.conclusion !== "success"
            ? "deployment-failed"
            : "deployment-waiting",
          { reason, buildUrl: deploymentUrl },
        );
        reported.set(name, reason);
      }
      if (timeout) failed = true;
      else waiting = true;
    }

    if (implementationDone && !waiting) {
      if (failed)
        throw new Error(
          options.review && options.release
            ? "A project publication failed. Check the runner logs."
            : options.review
              ? "Review branch publishing failed. Check the runner logs."
              : options.projectDeployment
                ? "A project deployment failed. Check the runner logs."
                : "A production deployment failed. Check the runner logs.",
        );
      return;
    }
    const wake = AbortSignal.any([
      signal,
      change,
      ...(implementationFinished && !implementationDone
        ? [implementationFinished]
        : []),
    ]);
    await setTimeout(pollInterval, undefined, { signal: wake }).catch(
      (error) => {
        if (!wake.aborted) throw error;
      },
    );
  }
}
