import { defaultServerUrl } from "@orumai/core";
import { Schema } from "effect";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { replicaFormats } from "../apps/web/src/replica-formats.ts";
import {
  ReplicaFormats,
  replicaRebuilds,
  verifyLiveReplicaSockets,
  verifyReplicaReview,
} from "./replica-release.ts";
import { GitSha } from "./task-runner/git.ts";
import { commandEnv, gitEnv } from "./task-runner/workflow.ts";

const Health = Schema.Struct({
  ok: Schema.Literal(true),
  sha: Schema.optionalKey(GitSha),
  versionId: Schema.optionalKey(Schema.String),
  replicaFormats: Schema.optionalKey(ReplicaFormats),
});
const startupRejection =
  /^ERROR: \[Web\] fail — ScriptStartupError: Error: Script startup exceeded CPU time limit\.(?: \([^()]*\))?$/m;
const unchangedDurableObjects = Schema.fromJsonString(
  Schema.Struct({
    oldDoClassNameByLogicalId: Schema.Record(Schema.String, Schema.String),
    currentDoClassNameByLogicalId: Schema.Record(Schema.String, Schema.String),
    deletedClasses: Schema.Tuple([]),
    renamedClasses: Schema.Tuple([]),
    transferredClasses: Schema.Tuple([]),
    newSqliteClasses: Schema.Tuple([]),
  }),
);

// Match the pinned Alchemy CLI's complete plan and apply report. An unfamiliar
// report stays on the ordinary failure path, including on a partial apply.
export function rejectedWorkerUpload(output: string) {
  const lines = output.split("\n");
  const plans = lines.filter((line) => line.startsWith("INFO: Plan: "));
  const probeKeyChanges = lines.filter((line) =>
    /^INFO: \[Web\/REPLICA_PROBE_KEY\] (create|update)$/.test(line),
  );
  const bindingCount = 1 + probeKeyChanges.length;
  if (
    plans.length !== 1 ||
    probeKeyChanges.length > 1 ||
    plans[0] !== `INFO: Plan: 1 to update, ${bindingCount} binding changes` ||
    !lines.includes("INFO: [Database] noop") ||
    !lines.includes("INFO: [Web] update") ||
    !lines.includes("INFO: [Web/RELEASE_SHA] update")
  )
    return false;
  for (const line of lines) {
    const resource = /^INFO: \[([^\]]+)\] (.+)$/.exec(line);
    if (
      resource &&
      resource[1] !== "Web" &&
      resource[2] !== "noop" &&
      resource[2] !== "skipped" &&
      line !== "INFO: [Web/RELEASE_SHA] update" &&
      !probeKeyChanges.includes(line)
    )
      return false;
  }
  const upload = lines.indexOf(
    "INFO: [Web] Cloudflare Worker update: uploading script for orumai",
  );
  const reconcile =
    "INFO: [Web] Cloudflare Worker put: durable object reconciliation ";
  const migrations = lines.findIndex((line) => line.startsWith(reconcile));
  const failures = lines.filter((line) => line.startsWith("ERROR: "));
  const rejected = lines.findIndex((line) => startupRejection.test(line));
  const summary = lines.findIndex((line) =>
    /^INFO: Failed: 0 succeeded, 1 failed, \d+ skipped \([^()]*\)$/.test(line),
  );
  return (
    upload >= 0 &&
    migrations > upload &&
    lines.findLastIndex((line) => line.startsWith(reconcile)) === migrations &&
    rejected > migrations &&
    failures.length === 1 &&
    summary > rejected &&
    Schema.decodeUnknownOption(unchangedDurableObjects, {
      onExcessProperty: "error",
    })(lines[migrations]!.slice(reconcile.length))._tag === "Some"
  );
}

export const readProductionHealth = async (
  signal: AbortSignal,
  timeoutMs = 5_000,
) => {
  const response = await fetch(new URL("/api/health", defaultServerUrl), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  if (!response.ok)
    throw new Error(`Health check returned HTTP ${response.status}.`);
  return Schema.decodeUnknownSync(Health)(await response.json());
};

async function waitForHealth(sha: string, signal: AbortSignal) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const health = await readProductionHealth(signal).catch(() => undefined);
    signal.throwIfAborted();
    if (health?.sha === sha && health.versionId) return health.versionId;
    if (attempt < 11) await setTimeout(5_000, undefined, { signal });
  }
  throw new Error(`Production did not confirm SHA ${sha} at /api/health.`);
}

export const productionEnvFile = (source: string) =>
  resolve(
    process.env.ORUMAI_DEPLOY_ENV_FILE ?? join(source, ".env.production"),
  );

const requireProductionEnv = async (path: string) => {
  await access(path).catch(() => {
    throw new Error(
      `Production deploy configuration is unavailable at ${path}.`,
    );
  });
};

export async function orumaiDeployment(source: string, signal: AbortSignal) {
  const envFile = productionEnvFile(source);
  await requireProductionEnv(envFile);
  return {
    buildUrl:
      "https://dash.cloudflare.com/?to=/:account/workers/services/view/orumai/production/deployments",
    environment: {
      ORUMAI_DEPLOY_ENV_FILE: envFile,
      ORUMAI_DEPLOY_SOURCE: source,
    },
    // Old, already-published Orumai commits can still have pending release journals.
    legacyScript: join(source, "scripts", "production-release.ts"),
    interrupted: async () => {
      const health = await readProductionHealth(signal, 2_000).catch(
        () => undefined,
      );
      return health?.sha
        ? `Production reports ${health.sha}.`
        : "The live SHA could not be confirmed.";
    },
  };
}

export async function deployProduction(options: {
  checkout: string;
  source: string;
  baseBranch: string;
  verified: boolean;
  signal: AbortSignal;
}) {
  const { checkout, source, baseBranch, verified, signal } = options;
  const envFile = productionEnvFile(source);
  const git = async (...args: string[]) => {
    signal.throwIfAborted();
    const command = Bun.spawn(["git", ...args], {
      cwd: checkout,
      env: { ...commandEnv, ...gitEnv },
      stdin: "ignore",
      stderr: "inherit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    const [status, stdout] = await Promise.all([
      command.exited,
      new Response(command.stdout).text(),
    ]);
    signal.throwIfAborted();
    if (status !== 0)
      throw new Error(`git ${args[0]} exited with code ${status}.`);
    return stdout.trim();
  };
  const sha = Schema.decodeUnknownSync(GitSha)(await git("rev-parse", "HEAD"));
  const readBase = async () =>
    (
      await git(
        "ls-remote",
        "--exit-code",
        "origin",
        `refs/heads/${baseBranch}`,
      )
    ).split("\t")[0];
  const resultPath = process.env.ORUMAI_DEPLOY_RESULT;
  const saveResult = async (result: unknown) => {
    if (resultPath)
      await writeFile(resultPath, JSON.stringify(result) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
  };
  let applying = false;
  let applied = false;
  let diagnostic: string | undefined;
  try {
    await requireProductionEnv(envFile);
    if (!verified) {
      console.log("Build web app");
      const build = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "run",
          "--filter",
          "@orumai/web",
          "build",
        ],
        {
          cwd: checkout,
          stdio: ["ignore", "inherit", "inherit"],
          signal,
        },
      );
      if ((await build.exited) !== 0) throw new Error("The web build failed.");
    }
    const baseline = await readProductionHealth(signal, 2_000).catch(
      () => undefined,
    );
    // The runner can resume old published commits that predate replica reviews.
    const checksReplicas = await Bun.file(
      join(checkout, "apps/web/src/replica-formats.ts"),
    ).exists();
    let replicaProbeKey: string | undefined;
    if (checksReplicas) {
      await verifyReplicaReview(checkout);
      if (!baseline)
        throw new Error(
          "Could not read the live release before checking replica formats.",
        );
      const rebuilds = replicaRebuilds(replicaFormats, baseline.replicaFormats);
      if (rebuilds.length)
        console.log(`Rebuild replicas from D1: ${rebuilds.join(", ")}`);
      replicaProbeKey = randomBytes(32).toString("base64url");
    }
    if ((await readBase()) !== sha)
      throw new Error(
        `origin/${baseBranch} moved away from ${sha} before deployment.`,
      );
    const apply = async () => {
      signal.throwIfAborted();
      applying = true;
      const runnerLog = process.env.ORUMAI_DEPLOY_LOG;
      const temporary = runnerLog
        ? undefined
        : await mkdtemp(join(tmpdir(), "orumai-alchemy-"));
      const path = runnerLog ?? join(temporary!, "deploy.log");
      let report = "";
      let complete = false;
      let status: number;
      try {
        const log = await open(path, "a+", 0o600);
        try {
          const from = (await log.stat()).size;
          const child = Bun.spawn(
            [
              process.execPath,
              "--no-env-file",
              `--env-file=${envFile}`,
              "scripts/alchemy.ts",
              "deploy",
              "--stage",
              "production",
              "--yes",
            ],
            {
              cwd: checkout,
              env: {
                ...commandEnv,
                CI: "true",
                ALCHEMY_HOME: join(source, ".alchemy"),
                ORUMAI_RELEASE_SHA: sha,
                ORUMAI_REPLICA_PROBE_KEY: replicaProbeKey,
              },
              stdin: "ignore",
              stdout: log.fd,
              stderr: log.fd,
              signal,
            },
          );
          status = await child.exited;
          if (status !== 0) {
            const length = (await log.stat()).size - from;
            const output = Buffer.alloc(Math.min(length, 64 * 1024));
            const { bytesRead } = await log.read(
              output,
              0,
              output.length,
              from,
            );
            complete = bytesRead === length;
            report = output
              .subarray(0, bytesRead)
              .toString()
              .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
              .replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] /gm, "");
          }
        } finally {
          await log.close();
        }
        if (temporary)
          for await (const chunk of Bun.file(path).stream())
            process.stdout.write(chunk);
      } finally {
        if (temporary) await rm(temporary, { recursive: true, force: true });
      }
      signal.throwIfAborted();
      if (status === 0) return;
      diagnostic = startupRejection.test(report)
        ? "Cloudflare rejected the Worker script upload because startup exceeded its CPU time limit."
        : /rate.limit|too many requests|\b429\b/i.test(report)
          ? "Cloudflare rate limiting was reported."
          : /unauthori[sz]ed|forbidden|\b40[13]\b/i.test(report)
            ? "Cloudflare authentication or authorization failed."
            : /migrat/i.test(report)
              ? "Alchemy output mentions a migration."
              : /asset|bundle/i.test(report)
                ? "Alchemy output mentions assets or bundling."
                : "Review the Alchemy release configuration and code.";
      return { status, rejected: complete && rejectedWorkerUpload(report) };
    };

    let failed = await apply();
    if (
      failed?.rejected &&
      baseline?.sha &&
      baseline.versionId &&
      baseline.sha !== sha
    ) {
      const live = await readProductionHealth(signal, 2_000).catch(
        () => undefined,
      );
      if (
        live?.sha === baseline.sha &&
        live.versionId === baseline.versionId &&
        (await readBase().catch(() => undefined)) === sha
      ) {
        console.log(
          "Retrying the rejected Worker upload once at the same SHA.",
        );
        failed = await apply();
      }
    }
    if (failed) throw new Error(`Alchemy exited with code ${failed.status}.`);
    applied = true;
    diagnostic = undefined;
    const versionId = await waitForHealth(sha, signal);
    if (replicaProbeKey) {
      try {
        await verifyLiveReplicaSockets(
          defaultServerUrl,
          sha,
          replicaProbeKey,
          signal,
        );
        console.log(
          "Production Tasks and Files WebSockets delivered snapshots.",
        );
      } catch (error) {
        diagnostic = `Production is serving ${sha}. ${error instanceof Error ? error.message : "Replica verification failed."}`;
        throw error;
      }
    }
    await saveResult({ status: "success", versionId });
    console.log(`Production is serving ${sha} (Worker version ${versionId}).`);
    return versionId;
  } catch (error) {
    if (!signal.aborted) {
      const health =
        applying && !diagnostic
          ? await readProductionHealth(signal, 2_000).catch(() => undefined)
          : undefined;
      await saveResult({
        status: "failure",
        diagnostic:
          diagnostic ??
          (applying
            ? `${applied ? "Alchemy finished but the health check did not confirm the release." : "Alchemy did not return a confirmed result."} ${health?.sha ? `Production reports ${health.sha}.` : "The live SHA could not be confirmed."}`
            : `Orumai release preparation failed before deployment for ${sha}.`),
        retrySafe: !applying,
        repairAllowed: !applying || applied || diagnostic !== undefined,
      });
    }
    throw error;
  }
}

if (import.meta.main) {
  try {
    await deployProduction({
      checkout: process.cwd(),
      source: process.env.ORUMAI_DEPLOY_SOURCE ?? process.cwd(),
      baseBranch: process.env.ORUMAI_DEPLOY_BRANCH ?? "main",
      verified: process.env.ORUMAI_DEPLOY_VERIFIED === "1",
      signal: AbortSignal.timeout(30 * 60_000),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
