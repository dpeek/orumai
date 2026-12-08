import { defaultServerUrl } from "@orumai/core";
import { Schema } from "effect";
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { ProductionDeployment } from "./cloudflare.ts";
import { notifyDeploymentChange } from "./deployments.ts";
import { GitSha } from "./git.ts";
import { bunExecutable, waitForProcessGroup } from "./processes.ts";
import {
  projectScriptArgs,
  projectScripts,
  requireDeployScript,
} from "./project-scripts.ts";
import type { PublishQueue } from "./publish-queue.ts";
import { captureCommand, commandEnv, gitEnv } from "./workflow.ts";

const releaseTimeout = 30 * 60_000;
const deploymentsUrl =
  "https://dash.cloudflare.com/?to=/:account/workers/services/view/orumai/production/deployments";
const Health = Schema.Struct({
  ok: Schema.Literal(true),
  sha: Schema.optionalKey(GitSha),
  versionId: Schema.optionalKey(Schema.String),
});
const Release = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("applying") }),
    Schema.Struct({
      status: Schema.Literal("success"),
      versionId: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      status: Schema.Literal("failure"),
      reason: Schema.String,
      diagnostic: Schema.optionalKey(Schema.String),
      retrySafe: Schema.optionalKey(Schema.Boolean),
      repairAllowed: Schema.optionalKey(Schema.Boolean),
    }),
  ]),
);
type Release = typeof Release.Type;
type ReleaseResult = Exclude<Release, { status: "applying" }>;

class ReleaseError extends Error {
  constructor(
    message: string,
    readonly diagnostic: string,
    readonly retrySafe: boolean,
    readonly repairAllowed: boolean,
    readonly rejectedWorkerOnly = false,
  ) {
    super(message);
  }
}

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
  if (
    plans.length !== 1 ||
    plans[0] !== "INFO: Plan: 1 to update, 1 binding changes" ||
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
      line !== "INFO: [Web/RELEASE_SHA] update"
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

const readHealth = async (signal: AbortSignal, timeoutMs = 5_000) => {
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
    const health = await readHealth(signal).catch(() => undefined);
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

export async function productionDeployer(options: {
  directory: string;
  remote: string;
  source: string;
  signal: AbortSignal;
  scripted?: { baseBranch: string };
  releaseQueue?: PublishQueue;
}) {
  const { directory, remote, source, signal, scripted } = options;
  const baseBranch = scripted?.baseBranch ?? "main";
  const baseRef = `refs/heads/${baseBranch}`;
  const buildUrl = scripted ? null : deploymentsUrl;
  const envFile = productionEnvFile(source);
  if (!scripted)
    await access(envFile).catch(() => {
      throw new Error(
        `Production deploy configuration is unavailable at ${envFile}.`,
      );
    });
  const pending = join(directory, "deployments");
  const alchemyHome = join(source, ".alchemy");
  await mkdir(pending, { recursive: true, mode: 0o700 });
  const git = async (cwd: string, args: string[], signal: AbortSignal) => {
    const result = await captureCommand(
      ["git", "-c", "core.hooksPath=/dev/null", ...args],
      cwd,
      AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      { ...commandEnv, ...gitEnv, GIT_NO_REPLACE_OBJECTS: "1" },
    );
    if (result.exitCode !== 0)
      throw new Error(`git ${args[0]} failed. ${result.stderr}`.trim());
    return result.stdout;
  };
  const readBase = async (signal: AbortSignal) => {
    const ref = await git(
      source,
      ["ls-remote", "--exit-code", "--", remote, baseRef],
      signal,
    );
    return Schema.decodeUnknownSync(GitSha)(ref.split("\t")[0]);
  };
  const bunEnv: Record<string, string | undefined> = {
    ...commandEnv,
    BUN_INSTALL_CACHE_DIR: join(pending, "bun-cache"),
    CI: "true",
  };

  async function deploy(
    sha: string,
    run: string,
    beforeApply: () => Promise<void>,
    verify: boolean,
  ) {
    const attemptSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(releaseTimeout),
    ]);
    const checkout = await mkdtemp(join(pending, "checkout-"));
    const logPath = join(run, "deploy.log");
    const log = await open(logPath, "a+", 0o600).catch(
      async (error: unknown) => {
        await rm(checkout, { recursive: true, force: true });
        throw error;
      },
    );
    let applying = false;
    let applied = false;
    try {
      const command = async (label: string, args: string[], env = bunEnv) => {
        attemptSignal.throwIfAborted();
        await log.write(`\n[${sha}] ${label}\n`);
        const start = (await log.stat()).size;
        const child = Bun.spawn([bunExecutable(), ...args], {
          cwd: checkout,
          env,
          detached: true,
          stdin: "ignore",
          stdout: log.fd,
          stderr: log.fd,
        });
        const exit = await waitForProcessGroup(child, attemptSignal);
        attemptSignal.throwIfAborted();
        if (exit !== 0) {
          const end = (await log.stat()).size;
          const output = Buffer.alloc(
            Math.min(Math.max(0, end - start), applying ? 64 * 1024 : 4_000),
          );
          const { bytesRead } = await log.read(
            output,
            0,
            output.length,
            end - output.length,
          );
          const plain = output
            .toString()
            .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
          const message = `${label} exited with code ${exit}.`;
          // Privileged output can contain resource bindings and secrets. Pass
          // fixed diagnostic categories instead of raw Alchemy output.
          const report = plain.replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] /gm, "");
          const startup = applying && startupRejection.test(report);
          const category = startup
            ? "Cloudflare rejected the Worker script upload because startup exceeded its CPU time limit."
            : /rate.limit|too many requests|\b429\b/i.test(plain)
              ? "Cloudflare rate limiting was reported."
              : /unauthori[sz]ed|forbidden|\b40[13]\b/i.test(plain)
                ? "Cloudflare authentication or authorization failed."
                : /migrat/i.test(plain)
                  ? "Alchemy output mentions a migration."
                  : /asset|bundle/i.test(plain)
                    ? "Alchemy output mentions assets or bundling."
                    : "Review the release configuration and code for this phase.";
          throw new ReleaseError(
            message,
            applying ? `${message} ${category}` : `${message}\n${plain}`,
            !applying,
            true,
            startup &&
              bytesRead === end - start &&
              rejectedWorkerUpload(report),
          );
        }
      };
      await git(
        checkout,
        [
          "clone",
          "--quiet",
          "--no-local",
          "--no-checkout",
          "--single-branch",
          "--branch",
          baseBranch,
          "--",
          remote,
          ".",
        ],
        attemptSignal,
      );
      if (
        (await git(
          checkout,
          ["rev-parse", `refs/remotes/origin/${baseBranch}`],
          attemptSignal,
        )) !== sha
      ) {
        const message = `origin/${baseBranch} is no longer at ${sha}.`;
        throw new ReleaseError(message, message, false, true);
      }
      await git(
        checkout,
        ["checkout", "--quiet", "--detach", sha],
        attemptSignal,
      );
      const scripts =
        verify || scripted ? await projectScripts(checkout) : undefined;
      const deployScript =
        scripted && scripts ? requireDeployScript(scripts) : undefined;
      if (scripts) {
        if (scripts.setup)
          await command(scripts.setup, [...projectScriptArgs(scripts.setup)]);
        if (verify)
          await command(scripts.verify, [...projectScriptArgs(scripts.verify)]);
      } else {
        await command("Install release dependencies", [
          "--no-env-file",
          "install",
          "--frozen-lockfile",
        ]);
        await command("Build web app", [
          "--no-env-file",
          "run",
          "--filter",
          "@orumai/web",
          "build",
        ]);
      }
      if (
        (await git(checkout, ["rev-parse", "HEAD"], attemptSignal)) !== sha ||
        (await git(
          checkout,
          ["status", "--porcelain", "--untracked-files=no"],
          attemptSignal,
        ))
      )
        throw new Error(`Release preparation changed the checkout of ${sha}.`);
      const baseline = scripted
        ? undefined
        : await readHealth(attemptSignal, 2_000).catch(() => undefined);
      if ((await readBase(attemptSignal)) !== sha) {
        const message = `origin/${baseBranch} advanced during release preparation for ${sha}.`;
        throw new ReleaseError(message, message, false, true);
      }
      await beforeApply();
      applying = true;
      if (deployScript) {
        await command(deployScript, [...projectScriptArgs(deployScript)], {
          ...bunEnv,
          CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
          CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
        });
        await log.write(`\nDeployment script succeeded for ${sha}.\n`);
        return;
      }
      const apply = () =>
        command(
          "Deploy through Alchemy",
          [
            "--no-env-file",
            `--env-file=${envFile}`,
            "scripts/alchemy.ts",
            "deploy",
            "--stage",
            "production",
            "--yes",
          ],
          {
            ...bunEnv,
            ALCHEMY_HOME: alchemyHome,
            ORUMAI_RELEASE_SHA: sha,
          },
        );
      try {
        await apply();
      } catch (error) {
        if (
          !(error instanceof ReleaseError && error.rejectedWorkerOnly) ||
          !baseline?.sha ||
          !baseline.versionId ||
          baseline.sha === sha
        )
          throw error;
        const live = await readHealth(attemptSignal, 2_000).catch(
          () => undefined,
        );
        if (
          live?.sha !== baseline.sha ||
          live.versionId !== baseline.versionId ||
          (await readBase(attemptSignal).catch(() => undefined)) !== sha
        )
          throw error;
        // The single runner still owns the release. Keep the original applying
        // receipt across both attempts so a restart never replays an unknown apply.
        await log.write(
          "\nRetrying the rejected Worker upload once at the same SHA.\n",
        );
        await apply();
      }
      applied = true;
      const versionId = await waitForHealth(sha, attemptSignal);
      await log.write(
        `\nProduction is serving ${sha} (Worker version ${versionId}).\n`,
      );
      return versionId;
    } catch (error) {
      if (error instanceof ReleaseError || signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const health =
        applying && !scripted
          ? await readHealth(signal).catch(() => undefined)
          : undefined;
      const diagnostic = applying
        ? scripted
          ? `The deployment script did not return a confirmed result for ${sha}.`
          : `${applied ? "Alchemy finished but the health check did not confirm the release." : "Alchemy did not return a confirmed result."} ${health?.sha ? `Production reports ${health.sha}.` : "The live SHA could not be confirmed."}`
        : `Release preparation failed before Alchemy applied changes for ${sha}.`;
      throw new ReleaseError(
        message,
        diagnostic,
        !applying,
        !applying || applied,
      );
    } finally {
      await log.close();
      await rm(checkout, { recursive: true, force: true });
    }
  }

  async function release(sha: string, run: string, file: string) {
    const save = async (value: Release) => {
      const temporary = `${file}.tmp`;
      await writeFile(temporary, JSON.stringify(value) + "\n", { mode: 0o600 });
      await rename(temporary, file);
    };
    let result: ReleaseResult;
    try {
      const versionId = await deploy(
        sha,
        run,
        () => save({ status: "applying" }),
        false,
      );
      result = { status: "success", ...(versionId ? { versionId } : {}) };
    } catch (error) {
      if (signal.aborted) return;
      result = {
        status: "failure",
        reason: `${error instanceof Error ? error.message : String(error)} See ${join(run, "deploy.log")}.`,
        ...(error instanceof ReleaseError
          ? {
              diagnostic: error.diagnostic,
              retrySafe: error.retrySafe,
              repairAllowed: error.repairAllowed,
            }
          : {}),
      };
    }
    await save(result);
  }

  let active: Promise<void> | undefined;
  let failedReceipt: { file: string; reason: string } | undefined;
  const applyRelease = async (sha: string, run: string, file: string) => {
    const slot = options.releaseQueue?.request();
    try {
      await slot?.enter(signal);
      await release(sha, run, file);
    } finally {
      slot?.release();
    }
  };
  return {
    privatePaths: [envFile, alchemyHome, pending],
    deployMain: async () => {
      const sha = await readBase(signal);
      const run = await mkdtemp(join(directory, "manual-release-"));
      console.log(`Deploying ${sha}. Logs: ${join(run, "deploy.log")}`);
      return { sha, versionId: await deploy(sha, run, async () => {}, true) };
    },
    async observe(
      sha: string,
      run: string,
      repair?: boolean,
    ): Promise<ProductionDeployment | undefined> {
      const file = join(
        pending,
        `${basename(run)}${repair ? ".repair" : ""}.release`,
      );
      if (failedReceipt?.file === file)
        return {
          sha,
          buildUrl,
          conclusion: "failure",
          reason: failedReceipt.reason,
        };
      const json = await readFile(file, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        },
      );
      if (json !== undefined) {
        const receipt = Schema.decodeUnknownSync(Release)(json);
        if (receipt.status === "success")
          return {
            sha,
            conclusion: "success",
            buildUrl,
            versionId: receipt.versionId,
          };
        if (receipt.status === "failure")
          return {
            sha,
            conclusion: "failure",
            buildUrl,
            reason: receipt.reason,
            diagnostic: receipt.diagnostic,
            retrySafe: receipt.retrySafe,
            repairAllowed: receipt.repairAllowed,
          };
        if (active) return;
        if (scripted)
          return {
            sha,
            buildUrl,
            conclusion: "failure",
            reason: `The deployment script was interrupted. See ${join(run, "deploy.log")} to reconcile the release.`,
          };
        const health = await readHealth(signal).catch(() => undefined);
        return {
          sha,
          conclusion: "failure",
          buildUrl,
          reason: `Alchemy was interrupted. ${health?.sha ? `Production reports ${health.sha}.` : "The live SHA could not be confirmed."} See ${join(run, "deploy.log")} and use --deploy-main to reconcile the release.`,
          diagnostic: `Alchemy was interrupted. ${health?.sha ? `Production reports ${health.sha}.` : "The live SHA could not be confirmed."}`,
        };
      }
      if (!active) {
        active = applyRelease(sha, run, file)
          .catch(() => {
            failedReceipt = {
              file,
              reason: `Could not save the production release receipt for ${sha}. See ${join(run, "deploy.log")}.`,
            };
          })
          .finally(() => {
            active = undefined;
            notifyDeploymentChange();
          });
      }
    },
    async close() {
      await active;
    },
  };
}
