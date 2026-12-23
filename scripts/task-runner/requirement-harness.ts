import { constants } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  opendir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { Schema } from "effect";
import type { CheckedCase } from "../../apps/web/src/decisions-contract.ts";
import {
  requirementCheckIds,
  requirementChecks,
} from "../../apps/web/src/requirement-checks.ts";
import { GitSha } from "./git.ts";
import { checkoutPreview } from "./preview-git.ts";
import { bunExecutable } from "./processes.ts";
import {
  readRequirementChecks,
  requirementCheckPattern,
  requirementCheckSpans,
} from "./requirement-checks.ts";
import { sandboxCommand, sandboxProfile } from "./sandbox.ts";
import { captureCommand } from "./workflow.ts";

const testFile = requirementChecks[requirementCheckIds[0]].file;

// Use a fresh Codex home and launch outside the snapshot. Neither stage
// inherits a project or user profile, credentials or network access.
function permissions(
  scratch: string,
  bun: string,
  repo: string,
  cache?: string,
) {
  const paths = [
    '":minimal"="read"',
    JSON.stringify(bun) + '="read"',
    JSON.stringify(scratch) + '="write"',
    JSON.stringify(repo) + (cache ? '="write"' : '="read"'),
    ...(cache ? [JSON.stringify(cache) + '="read"'] : []),
  ];
  return sandboxCommand(
    [
      `default_permissions="${sandboxProfile}"`,
      `permissions.${sandboxProfile}.filesystem={${paths.join(",")}}`,
      `permissions.${sandboxProfile}.network.enabled=false`,
    ].flatMap((arg) => ["-c", arg]),
  );
}

async function environment(scratch: string, codex: string, bun: string) {
  const dirs = {
    HOME: join(scratch, "home"),
    TMPDIR: join(scratch, "tmp"),
    CODEX_HOME: join(scratch, "codex"),
    XDG_CONFIG_HOME: join(scratch, "config"),
    XDG_STATE_HOME: join(scratch, "state"),
    XDG_CACHE_HOME: join(scratch, "cache"),
    BUN_INSTALL_CACHE_DIR: join(scratch, "dependencies"),
  };
  await mkdir(scratch);
  for (const path of Object.values(dirs)) await mkdir(path);
  return {
    ...dirs,
    CI: "true",
    LANG: "C",
    PATH: [dirname(codex), dirname(bun), "/usr/bin", "/bin"].join(":"),
  };
}

async function readBounded(path: string) {
  if ((await realpath(path)) !== path) return;
  await using file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const info = await file.stat();
  if (info.isFile() && info.size <= 256 * 1024)
    return await file.readFile("utf8");
}

export async function runRequirementHarness({
  checkout,
  commit,
  directory,
  signal,
  bunCache,
}: {
  checkout: string;
  commit: string;
  directory: string;
  signal: AbortSignal;
  bunCache: string;
}): Promise<readonly CheckedCase[]> {
  if (!Schema.is(GitSha)(commit) || !isAbsolute(checkout) || signal.aborted)
    return [];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  let root: string | undefined;
  let unavailable: CheckedCase[] = [];
  try {
    root = await mkdtemp(join(await realpath(directory), "verify-"));
    const repo = join(root, "repo");
    await mkdir(repo);
    await checkoutPreview(checkout, repo, commit, false, deadline);
    const path = join(repo, testFile);
    const source = await readBounded(path);
    if (!source) return [];
    unavailable = requirementCheckSpans(source).map((span) => ({
      ...span,
      result: "unavailable",
    }));
    if (unavailable.length !== requirementCheckIds.length) return unavailable;

    const codex = Bun.which("codex");
    if (!codex || !isAbsolute(bunCache)) return unavailable;
    const cache = await realpath(bunCache);
    // Resolve a version-manager shim in the runner's empty parent directory.
    const native = await captureCommand(
      [bunExecutable(), "--no-env-file", "--print", "process.execPath"],
      root,
      deadline,
      undefined,
      2048,
    );
    if (native.exitCode || !isAbsolute(native.stdout)) return unavailable;
    const bun = await realpath(native.stdout);
    const setup = join(root, "setup");
    const installEnv = await environment(setup, codex, bun);
    // Bun needs a writable cache index even offline. Link the existing
    // entries into a private index, clone packages, then drop cache access.
    for await (const { name } of await opendir(cache)) {
      deadline.throwIfAborted();
      if (!name.startsWith("."))
        await symlink(
          join(cache, name),
          join(installEnv.BUN_INSTALL_CACHE_DIR, name),
        );
    }
    const installed = await captureCommand(
      [
        ...permissions(setup, bun, repo, cache),
        bun,
        "--no-env-file",
        "install",
        "--cwd",
        repo,
        "--offline",
        "--ignore-scripts",
        "--frozen-lockfile",
        "--backend=clonefile",
      ],
      setup,
      deadline,
      installEnv,
      4096,
    );
    if (installed.exitCode) return unavailable;

    const test = join(root, "test");
    const testEnv = await environment(test, codex, bun);
    const report = join(test, "report.json");
    const config = join(test, "vitest.config.mjs");
    await writeFile(config, "export default {test:{fsModuleCache:false}}");
    const result = await captureCommand(
      [
        ...permissions(test, bun, repo),
        bun,
        "--no-env-file",
        "--no-install",
        "--cwd",
        repo,
        join(repo, "node_modules/vitest/vitest.mjs"),
        "run",
        testFile,
        "--config",
        config,
        "-t",
        requirementCheckPattern,
        "--maxWorkers=1",
        "--includeTaskLocation",
        "--reporter=json",
        "--outputFile=" + report,
      ],
      test,
      deadline,
      testEnv,
      4096,
    );
    const json = await readBounded(report);
    if (!json) return unavailable;
    const checks = readRequirementChecks(
      JSON.parse(json),
      result.exitCode,
      path,
      source,
    );
    deadline.throwIfAborted();
    return unavailable.map(
      (span) => checks.find((check) => span.id === check.id) ?? span,
    );
  } catch {
    return unavailable;
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
}
