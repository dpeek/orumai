import { expect, it } from "@effect/vitest";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  preparePendingPush,
  savePendingDeployment,
  trackImplementation,
  waitForDirectDeployments,
  watchDeployments,
} from "./deployments.ts";
import type { TaskRunUpdate } from "../../apps/web/src/task-run-contract.ts";

const origin = "https://oneapp.example";
const repository = "example/oneapp";

async function pendingRun(directory: string, sha: string, runId?: string) {
  const taskId = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const run = join(directory, taskId);
  await mkdir(run);
  await savePendingDeployment(directory, run, {
    taskId,
    ...(runId ? { runId } : {}),
    revision,
    sha,
    origin,
    repository,
  });
  return { run, taskId, revision, sha };
}

it("can publish another run while a deployment check is in flight", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orumai-deployments-"));
  const shutdown = new AbortController();
  const finished = new AbortController();
  const checking = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let watcher: Promise<void> | undefined;
  try {
    const firstRun = crypto.randomUUID();
    const secondRun = crypto.randomUUID();
    const first = await pendingRun(directory, "1".repeat(40), firstRun);
    const complete = new Map<string, string>();
    watcher = watchDeployments({
      directory,
      origin,
      repository,
      signal: shutdown.signal,
      implementationFinished: finished.signal,
      checks: () => async (sha) => {
        if (sha === first.sha) {
          checking.resolve();
          await release.promise;
        }
        return { sha, buildUrl: null, conclusion: "success" };
      },
      complete: async () => {
        throw new Error("Run must be completed through the activity tool");
      },
      report: async (id, runId, update) => {
        expect(update).toMatchObject({
          phase: "finished",
          outcome: "deployed",
        });
        complete.set(id, runId);
        return "updated";
      },
    });
    await Promise.race([checking.promise, watcher]);
    const next = await pendingRun(directory, "2".repeat(40), secondRun);
    expect(complete.size).toBe(0);
    finished.abort();
    release.resolve();
    await watcher;
    expect(complete).toEqual(
      new Map([
        [first.taskId, firstRun],
        [next.taskId, secondRun],
      ]),
    );
    expect(await readdir(join(directory, "deployments"))).toEqual([]);
  } finally {
    shutdown.abort();
    release.resolve();
    if (watcher) await Promise.allSettled([watcher]);
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["success", "failure"])(
  "resumes the original UUID v7 session once and keeps other pushes waiting when the repair ends in %s",
  async (conclusion) => {
    const directory = await mkdtemp(join(tmpdir(), "orumai-repair-"));
    const shutdown = new AbortController();
    const signal = AbortSignal.any([
      shutdown.signal,
      AbortSignal.timeout(6_000),
    ]);
    const taskId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const sessionId = "019b464e-7edf-7a6b-a108-248395d324af";
    const revision = crypto.randomUUID();
    const sha = "6".repeat(40);
    const fixed = "7".repeat(40);
    const run = join(directory, taskId);
    await mkdir(join(run, "repo"), { recursive: true });
    const candidate = {
      taskId,
      runId,
      revision,
      origin,
      repository,
      direct: true,
      approvedRelease: "deploy",
    } as const;
    await savePendingDeployment(directory, run, {
      ...candidate,
      sha,
      sessionId,
      evidence: { summary: "Original change." },
    });
    const observed = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const finishRepair = Promise.withResolvers<void>();
    const releasingRepair = Promise.withResolvers<void>();
    const checkHealth = Promise.withResolvers<void>();
    const reports: TaskRunUpdate[] = [];
    const implementationDone = trackImplementation(run);
    let resumedCount = 0;
    let ordinaryCanPublish = false;
    const watch = watchDeployments({
      directory,
      origin,
      repository,
      signal,
      implementationFinished: AbortSignal.abort(),
      checks: () => async () => {
        throw new Error("Unexpected legacy check");
      },
      release: async (candidate, _run, isRepair) => {
        if (!isRepair) {
          expect(candidate).toBe(sha);
          observed.resolve();
          return {
            sha,
            buildUrl: null,
            conclusion: "failure",
            diagnostic: "Test diagnostic.",
          };
        }
        expect(candidate).toBe(fixed);
        releasingRepair.resolve();
        await checkHealth.promise;
        return { sha: fixed, buildUrl: null, conclusion };
      },
      recover: async (deployment, recoveryRun, production) => {
        resumedCount++;
        expect(deployment).toMatchObject({ runId, sessionId, revision, sha });
        expect(production.diagnostic).toBe("Test diagnostic.");
        expect(recoveryRun).toBe(run);
        expect(await readdir(run)).toContain("repo");
        // The repair may publish despite the ordinary publisher's wait.
        await waitForDirectDeployments(
          directory,
          origin,
          repository,
          signal,
          run,
        );
        expect(ordinaryCanPublish).toBe(false);
        resumed.resolve();
        await finishRepair.promise;
        const push = await preparePendingPush(directory, run, {
          ...candidate,
          sha: fixed,
          repair: true,
          evidence: { summary: "Repair change." },
        });
        await push(true);
        return "Repaired the release.";
      },
      complete: async () => {
        throw new Error("Expected an active run.");
      },
      report: async (_id, _run, update) => {
        reports.push(update);
        return "updated";
      },
    });
    const nextPublish = waitForDirectDeployments(
      directory,
      origin,
      repository,
      signal,
    ).then(() => {
      ordinaryCanPublish = true;
    });
    try {
      await Promise.race([observed.promise, watch]);
      expect(resumedCount).toBe(0);
      implementationDone();
      await Promise.race([resumed.promise, watch]);
      expect(reports.some(({ phase }) => phase === "finished")).toBe(false);
      expect(ordinaryCanPublish).toBe(false);
      finishRepair.resolve();
      await Promise.race([releasingRepair.promise, watch]);
      expect(ordinaryCanPublish).toBe(false);
      checkHealth.resolve();
      if (conclusion === "success") await watch;
      else
        await expect(watch).rejects.toThrow("A production deployment failed.");
      await nextPublish;
      expect(resumedCount).toBe(1);
      expect(
        reports.find((update) => update.phase === "delivery-evidence"),
      ).toMatchObject({
        attempt: "implementation",
        outcome: "failed",
        evidence: { summary: "Original change.", candidateCommit: sha },
      });
      expect(
        reports.findLast(({ phase }) => phase === "finished"),
      ).toMatchObject({
        outcome: conclusion === "success" ? "deployed" : "deployment-failed",
        delivery: {
          attempt: "recovery",
          candidateCommit: fixed,
          summary: "Repair change.",
          ...(conclusion === "success"
            ? { resultCommit: fixed }
            : { confirmedFailure: true }),
        },
      });
      expect((await readdir(run)).includes("repo")).toBe(
        conclusion === "failure",
      );
    } finally {
      shutdown.abort();
      implementationDone();
      finishRepair.resolve();
      checkHealth.resolve();
      await Promise.allSettled([watch, nextPublish]);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("tracks a repair push journaled before a restart without resuming the agent again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orumai-repair-restart-"));
  try {
    const taskId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const run = join(directory, taskId);
    await mkdir(run);
    const original = {
      taskId,
      runId,
      revision: crypto.randomUUID(),
      origin,
      repository,
      direct: true,
    } as const;
    await savePendingDeployment(directory, run, {
      ...original,
      sha: "8".repeat(40),
      sessionId: crypto.randomUUID(),
      recovery: { reason: "Original deploy failed.", buildUrl: null },
    });
    const fixed = "9".repeat(40);
    await savePendingDeployment(directory, run, {
      ...original,
      sha: fixed,
      repair: true,
    });
    const release: string[] = [];
    const outcomes: string[] = [];
    await watchDeployments({
      directory,
      origin,
      repository,
      signal: AbortSignal.timeout(3_000),
      implementationFinished: AbortSignal.abort(),
      checks: () => async () => undefined,
      release: async (sha) => {
        release.push(sha);
        return { sha, buildUrl: null, conclusion: "success" };
      },
      recover: async () => {
        throw new Error("Recovery already ran before the restart.");
      },
      report: async (_task, _run, update) => {
        if (update.phase === "finished") outcomes.push(update.outcome);
        return "updated";
      },
      complete: async () => {
        throw new Error("Expected an active run.");
      },
    });
    expect(release).toEqual([fixed]);
    expect(outcomes).toEqual(["deployed"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("reconciles a persisted deployment on restart and records a changed task", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orumai-deployments-"));
  try {
    const { run, taskId, revision, sha } = await pendingRun(
      directory,
      "3".repeat(40),
    );
    const shutdown = new AbortController();
    const common = {
      directory,
      origin,
      repository,
      report: async () => {
        throw new Error("Legacy deployment has no run ID");
      },
    };
    await watchDeployments({
      ...common,
      signal: shutdown.signal,
      checks: () => async () => {
        shutdown.abort();
        return undefined;
      },
      complete: async () => {
        throw new Error("Deploy still pending");
      },
    });
    expect(await readdir(join(directory, "deployments"))).toHaveLength(1);
    const buildUrl = "https://dash.cloudflare.com/build";
    await watchDeployments({
      ...common,
      signal: AbortSignal.timeout(3_000),
      implementationFinished: AbortSignal.abort(),
      checks: () => async () => ({ sha, buildUrl, conclusion: "success" }),
      complete: async (id, expectedRevision) => {
        expect(id).toBe(taskId);
        expect(expectedRevision).toBe(revision);
        return "changed";
      },
    });
    const event = JSON.parse(await readFile(join(run, "run.jsonl"), "utf8"));
    expect(event).toMatchObject({
      phase: "completion-skipped",
      deployedSha: sha,
      buildUrl,
    });
    expect(await readdir(join(directory, "deployments"))).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("reports a concluded production failure against the journaled run", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orumai-deployments-"));
  try {
    const runId = crypto.randomUUID();
    const { taskId } = await pendingRun(directory, "4".repeat(40), runId);
    const deploymentUrl = "https://dash.cloudflare.com/failed-build";
    const reports: Array<{ id: string; run: string; update: TaskRunUpdate }> =
      [];
    await expect(
      watchDeployments({
        directory,
        origin,
        repository,
        signal: AbortSignal.timeout(3_000),
        implementationFinished: AbortSignal.abort(),
        checks: () => async (sha) => ({
          sha,
          buildUrl: deploymentUrl,
          conclusion: "failure",
        }),
        complete: async () => {
          throw new Error("Deployment did not succeed");
        },
        report: async (id, run, update) => {
          reports.push({ id, run, update });
          return "updated";
        },
      }),
    ).rejects.toThrow("A production deployment failed.");
    expect(reports).toEqual([
      {
        id: taskId,
        run: runId,
        update: {
          phase: "finished",
          outcome: "deployment-failed",
          reason: "Cloudflare reported failure.",
          deploymentUrl,
        },
      },
    ]);
    expect(await readdir(join(directory, "deployments"))).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("holds the next publish until the runner confirms the live release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orumai-deployments-"));
  const shutdown = new AbortController();
  const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(5_000)]);
  const implementationFinished = new AbortController();
  const deploying = Promise.withResolvers<void>();
  const healthy = Promise.withResolvers<void>();
  const taskId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const sha = "5".repeat(40);
  const run = join(directory, taskId);
  await mkdir(run);
  const finishPush = await preparePendingPush(directory, run, {
    taskId,
    runId,
    sha,
    origin,
    repository,
    direct: true,
    revision: crypto.randomUUID(),
  });
  const reports: TaskRunUpdate[] = [];
  const watcher = watchDeployments({
    directory,
    origin,
    repository,
    signal,
    implementationFinished: implementationFinished.signal,
    checks: () => async () => {
      throw new Error("A direct release must never poll Workers Builds.");
    },
    release: async (candidate, checkout) => {
      expect(candidate).toBe(sha);
      expect(checkout).toBe(run);
      deploying.resolve();
      await healthy.promise;
      return {
        sha,
        conclusion: "success",
        buildUrl: null,
        versionId: "live-version",
      };
    },
    complete: async () => {
      throw new Error("An active run must complete through Activity.");
    },
    report: async (_id, _runId, update) => {
      reports.push(update);
      return "updated";
    },
  });
  let cleared = false;
  const next = waitForDirectDeployments(
    directory,
    origin,
    repository,
    signal,
  ).then(() => {
    cleared = true;
  });
  try {
    await finishPush(true);
    await Promise.race([deploying.promise, watcher]);
    expect(cleared).toBe(false);
    expect(reports).toEqual([]);
    implementationFinished.abort();
    healthy.resolve();
    await Promise.all([watcher, next]);
    expect(cleared).toBe(true);
    expect(reports).toEqual([
      { phase: "deployment" },
      { phase: "finished", outcome: "deployed" },
    ]);
    expect(await readFile(join(run, "run.jsonl"), "utf8")).toContain(
      '"versionId":"live-version"',
    );
  } finally {
    shutdown.abort();
    healthy.resolve();
    await Promise.allSettled([watcher, next]);
    await rm(directory, { recursive: true, force: true });
  }
});
