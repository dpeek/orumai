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
import { waitForProcessGroup } from "./processes.ts";
import { captureCommand, commandEnv, gitEnv } from "./workflow.ts";

const mainRef = "refs/heads/main";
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
      versionId: Schema.String,
    }),
    Schema.Struct({ status: Schema.Literal("failure"), reason: Schema.String }),
  ]),
);
type Release = typeof Release.Type;
type ReleaseResult = Exclude<Release, { status: "applying" }>;

const readHealth = async (signal: AbortSignal) => {
  const response = await fetch(new URL("/api/health", defaultServerUrl), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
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

export async function productionDeployer(options: {
  directory: string;
  remote: string;
  source: string;
  signal: AbortSignal;
}) {
  const { directory, remote, source, signal } = options;
  const envFile = resolve(
    process.env.ORUMAI_DEPLOY_ENV_FILE ?? join(source, ".env.production"),
  );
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
  const readMain = async (signal: AbortSignal) => {
    const ref = await git(
      source,
      ["ls-remote", "--exit-code", "--", remote, mainRef],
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
    const log = await open(logPath, "a", 0o600).catch(
      async (error: unknown) => {
        await rm(checkout, { recursive: true, force: true });
        throw error;
      },
    );
    try {
      const command = async (label: string, args: string[], env = bunEnv) => {
        attemptSignal.throwIfAborted();
        await log.write(`\n[${sha}] ${label}\n`);
        const child = Bun.spawn([process.execPath, ...args], {
          cwd: checkout,
          env,
          detached: true,
          stdin: "ignore",
          stdout: log.fd,
          stderr: log.fd,
        });
        const exit = await waitForProcessGroup(child, attemptSignal);
        attemptSignal.throwIfAborted();
        if (exit !== 0) throw new Error(`${label} exited with code ${exit}.`);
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
          "main",
          "--",
          remote,
          ".",
        ],
        attemptSignal,
      );
      if (
        (await git(
          checkout,
          ["rev-parse", "refs/remotes/origin/main"],
          attemptSignal,
        )) !== sha
      )
        throw new Error(`Origin/main is no longer at ${sha}.`);
      await git(
        checkout,
        ["checkout", "--quiet", "--detach", sha],
        attemptSignal,
      );
      await command("Install release dependencies", [
        "--no-env-file",
        "install",
        "--frozen-lockfile",
      ]);
      if (verify) {
        await command("Type check", ["--no-env-file", "check"]);
        await command("Test", ["--no-env-file", "run", "test"]);
        await command("Build apps", ["--no-env-file", "run", "build"]);
      } else {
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
      if ((await readMain(attemptSignal)) !== sha)
        throw new Error(
          `Origin/main advanced during release preparation for ${sha}.`,
        );
      await beforeApply();
      await command(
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
      const versionId = await waitForHealth(sha, attemptSignal);
      await log.write(
        `\nProduction is serving ${sha} (Worker version ${versionId}).\n`,
      );
      return versionId;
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
      result = { status: "success", versionId };
    } catch (error) {
      if (signal.aborted) return;
      result = {
        status: "failure",
        reason: `${error instanceof Error ? error.message : String(error)} See ${join(run, "deploy.log")}.`,
      };
    }
    await save(result);
  }

  let active: Promise<void> | undefined;
  let failedReceipt: { sha: string; reason: string } | undefined;
  return {
    privatePaths: [envFile, alchemyHome, pending],
    deployMain: async () => {
      const sha = await readMain(signal);
      const run = await mkdtemp(join(directory, "manual-release-"));
      console.log(`Deploying ${sha}. Logs: ${join(run, "deploy.log")}`);
      return { sha, versionId: await deploy(sha, run, async () => {}, true) };
    },
    async observe(
      sha: string,
      run: string,
    ): Promise<ProductionDeployment | undefined> {
      if (failedReceipt?.sha === sha)
        return {
          sha,
          buildUrl: deploymentsUrl,
          conclusion: "failure",
          reason: failedReceipt.reason,
        };
      const file = join(pending, `${basename(run)}.release`);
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
            buildUrl: deploymentsUrl,
            versionId: receipt.versionId,
          };
        if (receipt.status === "failure")
          return {
            sha,
            conclusion: "failure",
            buildUrl: deploymentsUrl,
            reason: receipt.reason,
          };
        if (active) return;
        const health = await readHealth(signal).catch(() => undefined);
        return {
          sha,
          conclusion: "failure",
          buildUrl: deploymentsUrl,
          reason: `Alchemy was interrupted. ${health?.sha ? `Production reports ${health.sha}.` : "The live SHA could not be confirmed."} See ${join(run, "deploy.log")} and use --deploy-main to reconcile the release.`,
        };
      }
      if (!active) {
        active = release(sha, run, file)
          .catch(() => {
            failedReceipt = {
              sha,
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
