import { expect, it } from "@effect/vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { productionDeployer, rejectedWorkerUpload } from "./production.ts";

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
  "INFO: [Web] Cloudflare Worker update: uploading script for orumai",
  "INFO: [Web] Cloudflare Worker put: durable object reconciliation " +
    JSON.stringify(reconciliation),
  "ERROR: [Web] fail — ScriptStartupError: Error: Script startup exceeded CPU time limit. (12.8s)",
  "INFO: Failed: 0 succeeded, 1 failed, 5 skipped (12.8s)",
].join("\n");

it("requires a release-only plan, empty migrations and a definitive upload refusal", () => {
  expect(rejectedWorkerUpload(report)).toBe(true);
  for (const ambiguous of [
    report.replace("1 to update", "2 to update"),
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
  "second rejection",
  "main advanced",
  "live version changed",
  "runner interrupted",
] as const)("handles a rejected Worker release when %s", async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), "orumai-release-test-"));
  const source = join(root, "source");
  const run = join(root, "run");
  const attempts = join(root, "attempts");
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
    await mkdir(run);
    const envFile = join(root, "empty.env");
    await writeFile(envFile, "");
    vi.stubEnv("ORUMAI_DEPLOY_ENV_FILE", envFile);
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "@orumai/web",
        scripts: { build: "true" },
      }),
    );
    await writeFile(
      join(source, "scripts/alchemy.ts"),
      `
        import {appendFileSync, existsSync} from "node:fs";
        const file = ${JSON.stringify(attempts)};
        const retry = existsSync(file);
        appendFileSync(file, process.env.ORUMAI_RELEASE_SHA + "\\n");
        if (!retry || ${scenario === "second rejection"}) {
          console.log(${JSON.stringify(report)});
          console.log("sensitive-fixture-value");
          process.exitCode = 1;
        }
      `,
    );
    command(["git", "init", "--quiet", "-b", "main"]);
    command(["git", "config", "user.name", "Fixture"]);
    command(["git", "config", "user.email", "fixture@example.test"]);
    command(["git", "config", "commit.gpgsign", "false"]);
    command(["git", "add", "."]);
    command(["git", "commit", "--quiet", "-m", "Candidate"]);
    const sha = command(["git", "rev-parse", "HEAD"]);
    const oldSha = "b".repeat(40);
    const stop = new AbortController();
    let reads = 0;
    vi.stubGlobal("fetch", async () => {
      reads++;
      if (reads === 2 && scenario === "main advanced")
        command(["git", "commit", "--allow-empty", "--quiet", "-m", "Next"]);
      if (reads === 2 && scenario === "runner interrupted") stop.abort();
      return Response.json({
        ok: true,
        sha: reads >= 3 ? sha : oldSha,
        versionId:
          reads >= 3
            ? "deployed"
            : reads === 2 && scenario === "live version changed"
              ? "other"
              : "baseline",
      });
    });
    const options = {
      directory: root,
      remote: source,
      source,
      signal: AbortSignal.timeout(10_000),
    };
    const runner = await productionDeployer({
      ...options,
      signal: AbortSignal.any([stop.signal, options.signal]),
    });
    await runner.observe(sha, run);
    await runner.close();
    // Read the persisted receipt as a restarted runner would.
    const observer = await productionDeployer(options);
    const result = await observer.observe(sha, run);
    if (scenario === "success") {
      expect(result).toMatchObject({
        conclusion: "success",
        versionId: "deployed",
      });
    } else if (scenario === "runner interrupted") {
      expect(result).toMatchObject({
        conclusion: "failure",
        diagnostic: expect.stringContaining("Alchemy was interrupted."),
      });
      expect(result?.retrySafe).toBeUndefined();
    } else {
      expect(result).toMatchObject({
        conclusion: "failure",
        retrySafe: false,
        diagnostic: expect.stringContaining(
          "startup exceeded its CPU time limit",
        ),
      });
      expect(result?.diagnostic).not.toContain("sensitive-fixture-value");
    }
    expect((await readFile(attempts, "utf8")).trim().split("\n")).toEqual(
      scenario === "success" || scenario === "second rejection"
        ? [sha, sha]
        : [sha],
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
