import { expect, it } from "@effect/vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { buildForCommit, cloudflareBuilds } from "./cloudflare.ts";

const sha = "a".repeat(40);
const build = {
  build_uuid: "production-build",
  created_on: "2026-11-27T02:20:39.392Z",
  status: "stopped",
  build_outcome: "success",
  build_trigger_metadata: { branch: "main", commit_hash: sha },
};

it("resolves the Omurai Worker and uses its tag to query production builds", async () => {
  const source = await mkdtemp(join(tmpdir(), "orumai-cloudflare-"));
  const bin = join(source, "node_modules", ".bin");
  vi.stubEnv("ORUMAI_CLOUDFLARE_WORKER_TAG", undefined);
  vi.stubEnv("CLOUDFLARE_AUTH_PROFILE", undefined);
  try {
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, "cf"),
      `#!/bin/sh
case "$*" in
  '--quiet workers scripts search --name omurai')
    printf '%s\\n' '[{"script_name":"omurai","id":"worker-tag"}]' ;;
  '--quiet workers scripts search --name '*)
    printf '%s\\n' '[]' ;;
  '--quiet builds list --external-script-id worker-tag --per-page 100 --page 1')
    printf '%s\\n' '${JSON.stringify([build])}' ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const signal = AbortSignal.timeout(5_000);
    const cloudflare = await cloudflareBuilds(source, signal);
    expect(await cloudflare.checks(signal).exact(sha)).toMatchObject({
      buildUrl: expect.stringContaining("/services/view/omurai/production/"),
      conclusion: "success",
    });
  } finally {
    vi.unstubAllEnvs();
    await rm(source, { recursive: true, force: true });
  }
});

it("matches the exact commit on main and excludes preview builds", () => {
  const retries = [
    build,
    {
      ...build,
      created_on: "2026-11-27T02:22:00.000Z",
      status: "running",
      build_trigger_metadata: { branch: "preview", commit_hash: sha },
    },
    {
      ...build,
      created_on: "2026-11-27T02:23:00.000Z",
      status: "running",
      pull_request: { number: 1 },
    },
  ];
  expect(buildForCommit(retries, sha, "account")).toEqual({
    sha,
    buildUrl:
      "https://dash.cloudflare.com/account/workers/services/view/omurai/production/builds/production-build",
    conclusion: "success",
  });
  expect(buildForCommit(retries, "b".repeat(40))).toBeUndefined();
});

it("uses the latest production retry and waits for it to stop", () => {
  const retry = {
    ...build,
    build_uuid: "retry",
    created_on: "2026-11-27T02:23:00.000Z",
    status: "running",
    build_outcome: null,
  };
  expect(buildForCommit([build, retry], sha)).toMatchObject({
    buildUrl: expect.stringContaining("/builds/retry"),
    conclusion: null,
  });
  expect(
    buildForCommit(
      [{ ...retry, status: "stopped", build_outcome: "fail" }, build],
      sha,
    )?.conclusion,
  ).toBe("fail");
});
