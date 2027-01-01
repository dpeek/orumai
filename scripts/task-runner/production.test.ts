import { expect, it } from "@effect/vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import {
  replicaProbePath,
  verifyReplicaProbe,
} from "../../apps/web/src/replica-release-proof.ts";
import { approveCutover } from "../production-cutover.ts";
import {
  deployProduction,
  orumaiDeployment,
  rejectedWorkerUpload,
} from "../production-release.ts";
import { PublishQueue } from "./publish-queue.ts";
import { productionDeployer } from "./production.ts";
import { savePendingDeployment, watchDeployments } from "./deployments.ts";
import { captureCommand, commandEnv } from "./workflow.ts";

const reconciliation = {
  oldDoClassNameByLogicalId: { INDEX: "Index" },
  currentDoClassNameByLogicalId: { INDEX: "Index" },
  deletedClasses: [],
  renamedClasses: [],
  transferredClasses: [],
  newSqliteClasses: [],
};
const report = [
  "INFO: Plan: 1 to update, 1 binding changes",
  "INFO: [Database] noop",
  "INFO: [Web] update",
  "INFO: [Web/RELEASE_SHA] update",
  "INFO: [Web] updating",
  "INFO: [Web] Uploaded 401 of 403 assets...",
  "INFO: [Web] Cloudflare Worker update: uploading script for orumai",
  "INFO: [Web] Cloudflare Worker put: durable object reconciliation " +
    JSON.stringify(reconciliation),
  "ERROR: [Web] fail — ScriptStartupError: Error: Script startup exceeded CPU time limit. (12.8s)",
  "INFO: Failed: 0 succeeded, 1 failed, 5 skipped (12.8s)",
].join("\n");

it("requires a release-only plan, empty migrations and a definitive upload refusal", () => {
  expect(rejectedWorkerUpload(report)).toBe(true);
  for (const change of ["create", "update"]) {
    const withProbeKey = report
      .replace("1 binding changes", "2 binding changes")
      .replace(
        "INFO: [Web/RELEASE_SHA] update",
        `INFO: [Web/RELEASE_SHA] update\nINFO: [Web/REPLICA_PROBE_KEY] ${change}`,
      );
    expect(rejectedWorkerUpload(withProbeKey)).toBe(true);
  }
  for (const ambiguous of [
    report.replace("1 to update", "2 to update"),
    report.replace("1 binding changes", "2 binding changes"),
    report.replace("[Database] noop", "[Database] updating"),
    report.replace(
      "INFO: [Web] updating",
      "INFO: [ProvisionOwner] running\nINFO: [Web] updating",
    ),
    report.replace("Web/RELEASE_SHA", "Web/OTHER"),
    report.replace('"deletedClasses":[]', '"deletedClasses":["OldIndex"]'),
    report.replace("uploading script", "preparing bundle"),
    report.replace("exceeded CPU time limit", "timed out"),
    report.replace("0 succeeded", "1 succeeded"),
    report.replace("1 failed", "2 failed"),
    report + "\nERROR: [Database] fail — migration failed",
    report + "\nINFO: Plan: 1 to update, 1 binding changes",
  ])
    expect(rejectedWorkerUpload(ambiguous)).toBe(false);
});

it.each([
  "success",
  "the web build is required",
  "item feed failed",
  "legacy success",
  "missing live SHA",
  "automatic drop",
  "approved manual drop",
  "retired namespace",
  "second rejection",
  "main advanced",
  "live version changed",
  "runner interrupted",
  "auth target live",
  "auth feed failed",
  "auth previous release",
  "auth same SHA unchanged",
  "auth health unavailable",
  "auth interrupted",
] as const)("handles a Worker release when %s", async (scenario) => {
  const needsBuild = scenario === "the web build is required";
  const drop =
    scenario === "automatic drop" || scenario === "approved manual drop";
  const held =
    scenario === "missing live SHA" ||
    scenario === "automatic drop" ||
    scenario === "retired namespace";
  const auth = scenario.startsWith("auth ");
  const authLive =
    scenario === "auth target live" || scenario === "auth feed failed";
  const applyReport = !auth
    ? report
    : report.replace(
        /ScriptStartupError:.*/,
        scenario === "auth previous release"
          ? "HTTP 403"
          : "Unauthorized: Max auth failures reached, please check your Authorization header.",
      );
  const root = await mkdtemp(join(tmpdir(), "orumai-release-test-"));
  const source = join(root, "source");
  const run = join(root, "run");
  const buildEnv = join(run, "build-env.json");
  const attempts = join(root, "attempts");
  const key = join(root, "probe-key");
  const command = (cmd: string[]) => {
    const child = Bun.spawnSync(cmd, {
      cwd: source,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (!child.success) throw new Error(child.stderr.toString());
    return child.stdout.toString().trim();
  };
  try {
    await mkdir(join(source, "scripts"), { recursive: true });
    if (scenario !== "legacy success" && !needsBuild)
      await writeFile(join(source, "scripts/production-release.ts"), "");
    await mkdir(run);
    const envFile = join(root, "empty.env");
    await writeFile(envFile, "");
    vi.stubEnv("ORUMAI_DEPLOY_ENV_FILE", envFile);
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "@orumai/web",
        scripts: { build: "bun scripts/build.ts" },
      }),
    );
    await writeFile(
      join(source, "scripts/build.ts"),
      `await Bun.write(${JSON.stringify(buildEnv)}, JSON.stringify({
        hasPath: Boolean(process.env.PATH),
        hasCloudflareToken: process.env.CLOUDFLARE_API_TOKEN !== undefined,
        hasUnrelatedVariable: process.env.ORUMAI_UNRELATED_FIXTURE_VAR !== undefined,
      }));`,
    );
    await writeFile(
      join(source, "scripts/alchemy.ts"),
      `
        import {appendFileSync, existsSync} from "node:fs";
        const file = ${JSON.stringify(attempts)};
        const retry = existsSync(file);
        appendFileSync(file, process.env.ORUMAI_RELEASE_SHA + "\\n");
        if (process.env.ORUMAI_REPLICA_PROBE_KEY)
          await Bun.write(${JSON.stringify(key)}, process.env.ORUMAI_REPLICA_PROBE_KEY);
        if (${!needsBuild && !drop} && (!retry || ${scenario === "second rejection"})) {
          console.log(${JSON.stringify(applyReport)});
          console.log("sensitive-fixture-value");
          process.exitCode = 1;
        }
      `,
    );
    command(["git", "init", "--quiet", "-b", "main"]);
    command(["git", "config", "user.name", "Fixture"]);
    command(["git", "config", "user.email", "fixture@example.test"]);
    command(["git", "config", "commit.gpgsign", "false"]);
    const stack = join(source, "alchemy.run.ts");
    const oldBinding =
      'SAVED_LINKS: Cloudflare.DurableObject<SavedLinks>("SavedLinks", {storage:"sqlite"}),';
    await writeFile(stack, `const env = { ${oldBinding} };`);
    command(["git", "add", "."]);
    command(["git", "commit", "--quiet", "-m", "Live"]);
    const oldSha = command(["git", "rev-parse", "HEAD"]);
    if (drop) {
      const migration = join(source, "apps/web/drizzle/20270101000000_cleanup");
      await mkdir(migration, { recursive: true });
      await writeFile(
        join(migration, "migration.sql"),
        "DROP TABLE link_changes;",
      );
      command(["git", "add", "."]);
      command(["git", "commit", "--quiet", "-m", "Pending migration"]);
    }
    // A harmless subsequent commit must not bypass an earlier pending drop.
    await writeFile(
      stack,
      `const env = { ${scenario === "retired namespace" ? "" : oldBinding}
      INBOX_UPDATES: Cloudflare.DurableObject("InboxUpdates") };`,
    );
    command(["git", "add", "."]);
    command(["git", "commit", "--quiet", "-m", "Candidate"]);
    const sha = command(["git", "rev-parse", "HEAD"]);
    command(["git", "remote", "add", "origin", source]);
    const resultFile = join(run, "release.json");
    const logFile = join(run, "deploy.log");
    if (needsBuild) {
      const preload = join(run, "health.ts");
      await writeFile(
        preload,
        `globalThis.fetch = async (url) => {
          if (url.pathname !== "/api/health") throw new Error("Unexpected fixture request");
          return Response.json({ ok: true, sha: ${JSON.stringify(sha)}, versionId: "deployed" });
        };`,
      );
      // Bun inherits its startup environment when spawn has no env option.
      const release = await captureCommand(
        [
          process.execPath,
          "--no-env-file",
          "--preload",
          preload,
          fileURLToPath(new URL("../production-release.ts", import.meta.url)),
        ],
        source,
        AbortSignal.timeout(10_000),
        {
          ...commandEnv,
          CLOUDFLARE_API_TOKEN: "synthetic-cloudflare-token",
          ORUMAI_UNRELATED_FIXTURE_VAR: "synthetic-unrelated-value",
          ORUMAI_DEPLOY_ENV_FILE: envFile,
          ORUMAI_DEPLOY_RESULT: resultFile,
          ORUMAI_DEPLOY_LOG: logFile,
        },
      );
      expect(release.exitCode, release.stderr).toBe(0);
      expect(await Bun.file(buildEnv).json()).toEqual({
        hasPath: true,
        hasCloudflareToken: false,
        hasUnrelatedVariable: false,
      });
      expect(await readFile(attempts, "utf8")).toBe(sha + "\n");
      expect(await Bun.file(resultFile).json()).toEqual({
        status: "success",
        versionId: "deployed",
      });
      return;
    }
    if (drop) await approveCutover(source, { from: oldSha, to: sha });
    const stop = new AbortController();
    let reads = 0;
    let probes = 0;
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      if (url.pathname === replicaProbePath) {
        probes++;
        expect(reads).toBe(auth || drop ? 2 : 3);
        const secret = await readFile(key, "utf8");
        expect(
          await verifyReplicaProbe(new Request(url, init), secret, sha),
        ).toBe(true);
        return Response.json({
          items: true,
          links: true,
          tags: true,
          contacts: true,
          relationships: true,
          dependencies: true,
          tasks: true,
          files: true,
          projects:
            scenario !== "item feed failed" && scenario !== "auth feed failed",
        });
      }
      reads++;
      if (reads === 2 && scenario === "main advanced")
        command(["git", "commit", "--allow-empty", "--quiet", "-m", "Next"]);
      if (
        reads === 2 &&
        (scenario === "runner interrupted" || scenario === "auth interrupted")
      )
        stop.abort();
      if (reads === 2 && scenario === "auth health unavailable")
        throw new Error("sensitive-fixture-value");
      const deployed = reads >= 3 || (reads === 2 && (authLive || drop));
      return Response.json({
        ok: true,
        sha:
          scenario === "missing live SHA"
            ? undefined
            : deployed || scenario === "auth same SHA unchanged"
              ? sha
              : oldSha,
        versionId: deployed
          ? "deployed"
          : reads === 2 && scenario === "live version changed"
            ? "other"
            : "baseline",
      });
    });
    vi.stubEnv("ORUMAI_DEPLOY_RESULT", resultFile);
    vi.stubEnv("ORUMAI_DEPLOY_LOG", logFile);
    const release = deployProduction({
      checkout: source,
      source,
      baseBranch: "main",
      verified: scenario !== "automatic drop",
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]),
    });
    if (held) {
      await expect(release).rejects.toThrow(
        scenario === "missing live SHA"
          ? "live commit"
          : "Separate owner approval",
      );
      const failure = await Bun.file(resultFile).json();
      expect(failure.status).toBe("failure");
      if (scenario === "missing live SHA")
        expect(failure.approvalRequired).toBeUndefined();
      else
        expect(failure).toMatchObject({
          approvalRequired: true,
          retrySafe: false,
          repairAllowed: false,
        });
      expect(await Bun.file(attempts).exists()).toBe(false);
      if (drop)
        expect(
          await Bun.file(
            join(source, ".alchemy/approved-cutover.json"),
          ).exists(),
        ).toBe(true);
      return;
    } else if (scenario === "approved manual drop") {
      await expect(release).resolves.toBe("deployed");
      expect(
        await Bun.file(join(source, ".alchemy/approved-cutover.json")).exists(),
      ).toBe(false);
    } else if (scenario === "success" || scenario === "legacy success") {
      await expect(release).resolves.toBe("deployed");
      expect(probes).toBe(scenario === "success" ? 2 : 0);
      expect(await Bun.file(resultFile).json()).toEqual({
        status: "success",
        versionId: "deployed",
      });
    } else if (scenario === "item feed failed") {
      await expect(release).rejects.toThrow(
        "item feed check failed for projects",
      );
      expect(probes).toBe(1);
      expect(await Bun.file(resultFile).json()).toMatchObject({
        status: "failure",
        retrySafe: false,
        diagnostic: expect.stringContaining(
          "item feed check failed for projects",
        ),
      });
    } else if (
      scenario === "runner interrupted" ||
      scenario === "auth interrupted"
    ) {
      await expect(release).rejects.toThrow();
      expect(await Bun.file(resultFile).exists()).toBe(false);
    } else if (auth) {
      await expect(release).rejects.toThrow(
        "Cloudflare authentication or authorization failed.",
      );
      expect(reads).toBe(2);
      expect(probes).toBe(
        scenario === "auth target live" ? 2 : authLive ? 1 : 0,
      );
      const result = await Bun.file(resultFile).json();
      expect(result).toMatchObject({
        status: "failure",
        retrySafe: false,
        repairAllowed: false,
        diagnostic: expect.stringContaining(
          "Cloudflare authentication or authorization failed.",
        ),
      });
      expect(result.diagnostic).not.toContain("sensitive-fixture-value");
      if (authLive) {
        expect(result.diagnostic).toContain(`Production is serving ${sha}`);
        expect(result.diagnostic).toContain(
          scenario === "auth target live"
            ? "signed item feed check passed"
            : "signed item feed check failed",
        );
      } else if (scenario === "auth previous release") {
        expect(result.diagnostic).toContain(`Production reports ${oldSha}`);
      } else if (scenario === "auth same SHA unchanged") {
        expect(result.diagnostic).toContain("Worker version is unchanged");
      } else {
        expect(result.diagnostic).toContain("live SHA could not be confirmed");
      }
    } else {
      await expect(release).rejects.toThrow("Alchemy exited with code 1.");
      const result = await Bun.file(resultFile).json();
      expect(result).toMatchObject({
        status: "failure",
        retrySafe: false,
        diagnostic: expect.stringContaining(
          "startup exceeded its CPU time limit",
        ),
      });
      expect(result.diagnostic).not.toContain("sensitive-fixture-value");
    }
    expect((await readFile(attempts, "utf8")).trim().split("\n")).toEqual(
      scenario === "success" ||
        scenario === "legacy success" ||
        scenario === "item feed failed" ||
        scenario === "second rejection"
        ? [sha, sha]
        : [sha],
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("deploys the confirmed project branch through its script and resumes from the saved result", async () => {
  const root = await mkdtemp(join(tmpdir(), "orumai-scripted-release-"));
  const source = join(root, "source");
  const run = join(root, "run");
  const attempts = join(root, "attempts");
  const git = (...args: string[]) => {
    const command = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: source },
    );
    if (!command.success) throw new Error(command.stderr.toString());
    return command.stdout.toString().trim();
  };
  try {
    await mkdir(source);
    await mkdir(run);
    git("init", "-b", "integration");
    await writeFile(join(source, ".gitignore"), "prepared\n");
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "scripted-release-fixture",
        scripts: {
          "orumai:setup": "echo ready > prepared",
          "orumai:verify": "false",
          "orumai:deploy": "test -f prepared && bun deploy.ts",
        },
      }),
    );
    await writeFile(
      join(source, "deploy.ts"),
      `import { appendFileSync } from "node:fs";
      if (process.env.HOLD_CUTOVER) {
        await Bun.write(process.env.ORUMAI_DEPLOY_RESULT, JSON.stringify({
          status: "failure", diagnostic: "Needs approval",
          retrySafe: false, repairAllowed: false, approvalRequired: true
        }));
        process.exit(1);
      }
      const head = Bun.spawnSync(["git", "rev-parse", "HEAD"]);
      if (!head.success) process.exit(1);
      appendFileSync(${JSON.stringify(attempts)}, head.stdout);
    `,
    );
    git("add", ".");
    git("commit", "-m", "Deploy fixture");
    const sha = git("rev-parse", "HEAD");
    const options = {
      directory: root,
      remote: source,
      source,
      baseBranch: "integration",
      signal: AbortSignal.timeout(10_000),
    };
    const runner = await productionDeployer(options);
    let checked = false;
    expect(
      await runner.observe(sha, run, false, async () => {
        checked = true;
      }),
    ).toBeUndefined();
    await runner.close();
    expect(checked).toBe(true);
    const restarted = await productionDeployer(options);
    expect(await restarted.observe(sha, run)).toMatchObject({
      sha,
      conclusion: "success",
      buildUrl: null,
    });
    // An approved release recorded before restart must still check its
    // authority at apply time. A refusal must never invoke the script.
    const approval = {
      taskId: crypto.randomUUID(),
      runId: crypto.randomUUID(),
      revision: crypto.randomUUID(),
    };
    const origin = "https://orumai.example",
      repository = "example/fixture";
    const pending = join(root, "planned");
    await mkdir(pending);
    await savePendingDeployment(root, pending, {
      ...approval,
      sha,
      origin,
      repository,
      direct: true,
      approvedRelease: "deploy",
    });
    const checks: unknown[] = [];
    const reports: unknown[] = [];
    await expect(
      watchDeployments({
        directory: root,
        origin,
        repository,
        signal: options.signal,
        implementationFinished: AbortSignal.abort(),
        assertApproval: async (check) => {
          checks.push(check);
          throw new Error("Revoked after the push");
        },
        release: restarted.observe,
        complete: async () => {
          throw new Error("Wrong completion path");
        },
        report: async (_taskId, _runId, update) => {
          reports.push(update);
          return "updated";
        },
      }),
    ).rejects.toThrow("deployment failed");
    expect(checks).toEqual([{ ...approval, releaseMode: "deploy" }]);
    expect(reports).toContainEqual(
      expect.objectContaining({
        phase: "finished",
        outcome: "deployment-failed",
        reason: expect.stringContaining("Could not confirm task approval"),
      }),
    );
    // A confirmed hold survives a restart. It needs an owner decision,
    // never diagnostic recovery by the agent that published the candidate.
    const hold = join(root, "cutover");
    await mkdir(hold);
    await savePendingDeployment(root, hold, {
      ...approval,
      sha,
      origin,
      repository,
      sessionId: crypto.randomUUID(),
      direct: true,
      approvedRelease: "deploy",
    });
    const holding = await productionDeployer({
      ...options,
      environment: { HOLD_CUTOVER: "1" },
    });
    await holding.observe(sha, hold, false, async () => {});
    await holding.close();
    const recover = vi.fn(async () => "Unexpected recovery.");
    const heldReports: unknown[] = [];
    await expect(
      watchDeployments({
        directory: root,
        origin,
        repository,
        signal: options.signal,
        implementationFinished: AbortSignal.abort(),
        release: restarted.observe,
        recover,
        complete: async () => {
          throw new Error("Wrong completion path");
        },
        report: async (_taskId, _runId, update) => {
          heldReports.push(update);
          return "updated";
        },
      }),
    ).rejects.toThrow("deployment failed");
    expect(recover).not.toHaveBeenCalled();
    expect(heldReports).toMatchObject([
      {
        phase: "finished",
        outcome: "deployment-failed",
        delivery: {
          attempt: "implementation",
          candidateCommit: sha,
          approvalRequired: true,
          confirmedFailure: true,
        },
      },
    ]);
    const queue = new PublishQueue();
    const automatic = queue.request();
    const manual = await productionDeployer({
      ...options,
      releaseQueue: queue,
    });
    const deployment = manual.deployMain();
    automatic.release();
    const next = queue.request();
    expect(next.waiting).toBe(true);
    // Only the manual deployment runs the fixture’s failing verification.
    await expect(deployment).rejects.toThrow("orumai:verify exited");
    await next.enter(options.signal);
    next.release();
    await manual.close();
    await restarted.close();

    // The installed Orumai runner catches the entire pending range even
    // with a project script that does not implement the cutover check.
    const migrations = join(source, "apps/web/drizzle/20270101120000_removed");
    await mkdir(migrations, { recursive: true });
    await writeFile(
      join(migrations, "migration.sql"),
      "ALTER TABLE task_changes DROP COLUMN projected_version;",
    );
    git("add", ".");
    git("commit", "-m", "Remove delivery column");
    git("commit", "--allow-empty", "-m", "Newer change");
    const candidate = git("rev-parse", "HEAD");
    const protectedRun = join(root, "protected");
    await mkdir(protectedRun);
    const config = join(root, "fixture.env");
    await writeFile(config, "");
    vi.stubEnv("ORUMAI_DEPLOY_ENV_FILE", config);
    vi.stubGlobal("fetch", async () => Response.json({ ok: true, sha }));
    const installed = await productionDeployer({
      ...options,
      ...(await orumaiDeployment(source, options.signal)),
    });
    await installed.observe(candidate, protectedRun);
    await installed.close();
    expect(await installed.observe(candidate, protectedRun)).toMatchObject({
      conclusion: "failure",
      approvalRequired: true,
      diagnostic: expect.stringContaining("D1 storage removal"),
    });
    expect(await readFile(attempts, "utf8")).toBe(sha + "\n");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
