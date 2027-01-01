import { Schema } from "effect";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import {
  authorizeCutover,
  CutoverApprovalRequired,
} from "../production-cutover.ts";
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
      approvalRequired: Schema.optionalKey(Schema.Literal(true)),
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
    readonly approvalRequired?: true,
  ) {
    super(message);
  }
}

const ScriptResult = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      status: Schema.Literal("success"),
      versionId: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      status: Schema.Literal("failure"),
      diagnostic: Schema.String,
      retrySafe: Schema.Boolean,
      repairAllowed: Schema.Boolean,
      approvalRequired: Schema.optionalKey(Schema.Literal(true)),
    }),
  ]),
);

export async function productionDeployer(options: {
  directory: string;
  remote: string;
  source: string;
  signal: AbortSignal;
  baseBranch: string;
  releaseQueue?: PublishQueue;
  buildUrl?: string;
  environment?: Record<string, string | undefined>;
  legacyScript?: string;
  automaticBaseline?: (signal: AbortSignal) => Promise<string>;
  interrupted?: () => Promise<string>;
}) {
  const { directory, remote, source, signal, baseBranch } = options;
  const baseRef = `refs/heads/${baseBranch}`;
  const buildUrl = options.buildUrl ?? null;
  const pending = join(directory, "deployments");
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
        if (exit === 0) return;
        const message = `${label} exited with code ${exit}.`;
        if (applying) throw new Error(message);
        const end = (await log.stat()).size;
        const output = Buffer.alloc(Math.min(end - start, 4_000));
        await log.read(output, 0, output.length, end - output.length);
        const detail = output
          .toString()
          .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
        throw new ReleaseError(message, `${message}\n${detail}`, true, true);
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
      // Inspect the full branch clone with installed runner code, before
      // running any candidate scripts. The manual release checks the exact
      // pair and consumes its receipt after verification in the deploy script.
      if (!verify && options.automaticBaseline) {
        const from = await options.automaticBaseline(attemptSignal);
        await authorizeCutover(
          (...args) => git(checkout, args, attemptSignal),
          source,
          false,
          { from, to: sha },
        );
      }
      const scripts = await projectScripts(checkout);
      const deployArgs =
        !scripts.deploy && options.legacyScript
          ? ["--no-env-file", options.legacyScript]
          : [...projectScriptArgs(requireDeployScript(scripts))];
      if (scripts.setup)
        await command(scripts.setup, [...projectScriptArgs(scripts.setup)]);
      if (verify)
        await command(scripts.verify, [...projectScriptArgs(scripts.verify)]);
      if (
        (await git(checkout, ["rev-parse", "HEAD"], attemptSignal)) !== sha ||
        (await git(
          checkout,
          ["status", "--porcelain", "--untracked-files=no"],
          attemptSignal,
        ))
      )
        throw new Error(`Release preparation changed the checkout of ${sha}.`);
      if ((await readBase(attemptSignal)) !== sha) {
        const message = `origin/${baseBranch} advanced during release preparation for ${sha}.`;
        throw new ReleaseError(message, message, false, true);
      }
      const resultPath = join(checkout, ".git", "orumai-deploy.json");
      const readResult = async () => {
        const path = Bun.file(resultPath);
        if (await path.exists())
          return Schema.decodeUnknownSync(ScriptResult)(await path.text());
      };
      await beforeApply();
      applying = true;
      try {
        await command("orumai:deploy", deployArgs, {
          ...bunEnv,
          ...gitEnv,
          CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
          CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
          ORUMAI_DEPLOY_SOURCE: source,
          ...options.environment,
          ORUMAI_DEPLOY_BRANCH: baseBranch,
          ORUMAI_DEPLOY_VERIFIED: verify ? "1" : undefined,
          ORUMAI_DEPLOY_RESULT: resultPath,
          ORUMAI_DEPLOY_LOG: logPath,
        });
      } catch (error) {
        if (attemptSignal.aborted) throw error;
        const result = await readResult().catch(() => undefined);
        if (result?.status !== "failure") throw error;
        throw new ReleaseError(
          error instanceof Error ? error.message : String(error),
          result.diagnostic,
          result.retrySafe,
          result.repairAllowed,
          result.approvalRequired,
        );
      }
      const result = await readResult();
      if (result?.status === "failure")
        throw new ReleaseError(
          "Deployment reported failure.",
          result.diagnostic,
          result.retrySafe,
          result.repairAllowed,
          result.approvalRequired,
        );
      await log.write(`\nDeployment script succeeded for ${sha}.\n`);
      return result?.versionId;
    } catch (error) {
      if (error instanceof ReleaseError || signal.aborted) throw error;
      if (error instanceof CutoverApprovalRequired)
        throw new ReleaseError(
          error.message,
          error.message,
          false,
          false,
          true,
        );
      const message = error instanceof Error ? error.message : String(error);
      const diagnostic = applying
        ? `The deployment script did not return a confirmed result for ${sha}.`
        : `Release preparation failed before deployment for ${sha}.`;
      throw new ReleaseError(message, diagnostic, !applying, !applying);
    } finally {
      await log.close();
      await rm(checkout, { recursive: true, force: true });
    }
  }

  async function release(
    sha: string,
    run: string,
    file: string,
    authorize?: () => Promise<void>,
  ) {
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
        async () => {
          if (authorize) {
            try {
              await authorize();
            } catch {
              const message =
                "Could not confirm task approval. Deployment held for review.";
              throw new ReleaseError(message, message, false, false);
            }
          }
          return save({ status: "applying" });
        },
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
              ...(error.approvalRequired && {
                approvalRequired: true as const,
              }),
            }
          : {}),
      };
    }
    await save(result);
  }

  let active: Promise<void> | undefined;
  let failedReceipt: { file: string; reason: string } | undefined;
  const applyRelease = async (
    sha: string,
    run: string,
    file: string,
    authorize?: () => Promise<void>,
  ) => {
    const slot = options.releaseQueue?.request();
    try {
      await slot?.enter(signal);
      await release(sha, run, file, authorize);
    } finally {
      slot?.release();
    }
  };
  return {
    deployMain: async () => {
      const slot = options.releaseQueue?.request();
      try {
        await slot?.enter(signal);
        const sha = await readBase(signal);
        const run = await mkdtemp(join(directory, "manual-release-"));
        console.log(`Deploying ${sha}. Logs: ${join(run, "deploy.log")}`);
        return { sha, versionId: await deploy(sha, run, async () => {}, true) };
      } finally {
        slot?.release();
      }
    },
    async observe(
      sha: string,
      run: string,
      repair?: boolean,
      authorize?: () => Promise<void>,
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
            ...(receipt.approvalRequired && {
              approvalRequired: true as const,
            }),
          };
        if (active) return;
        const detail = await options.interrupted?.();
        const diagnostic = `The deployment script was interrupted.${detail ? ` ${detail}` : ""}`;
        return {
          sha,
          buildUrl,
          conclusion: "failure",
          reason: `${diagnostic} See ${join(run, "deploy.log")} to reconcile the release.`,
          diagnostic,
        };
      }
      if (!active) {
        active = applyRelease(sha, run, file, authorize)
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
