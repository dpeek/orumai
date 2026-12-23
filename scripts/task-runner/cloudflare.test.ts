import { expect, it } from "@effect/vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

it("uses the installed CLI and named profile to search Workers and page through builds", async () => {
  const source = fileURLToPath(new URL("../../", import.meta.url));
  const configHome = await mkdtemp(join(tmpdir(), "orumai-cloudflare-"));
  const profile = "runner-fixture";
  const token = "runner-fixture-token";
  const account = "1".repeat(32);
  const worker = "2".repeat(32);
  const accountPath = `/client/v4/accounts/${account}`;
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      url.searchParams.sort();
      const path = url.pathname + url.search;
      requests.push(path);
      if (
        request.method !== "GET" ||
        request.headers.get("authorization") !== `Bearer ${token}`
      )
        return new Response(
          "Expected a read-only request with the fixture profile",
          { status: 401 },
        );

      let result;
      switch (path) {
        case `${accountPath}/workers/scripts-search?name=orumai`:
          result = [
            { script_name: "orumai-preview", id: "3".repeat(32) },
            { script_name: "orumai", id: worker },
          ];
          break;
        case `${accountPath}/builds/workers/${worker}/builds?page=1&per_page=100`:
          result = Array.from({ length: 100 }, (_, i) => ({
            ...build,
            build_uuid: `other-build-${i}`,
            build_trigger_metadata: {
              branch: "main",
              commit_hash: "b".repeat(40),
            },
          }));
          break;
        case `${accountPath}/builds/workers/${worker}/builds?page=2&per_page=100`:
          result = [build];
          break;
        default:
          return new Response("Unexpected fixture request", { status: 404 });
      }
      return Response.json({ success: true, errors: [], messages: [], result });
    },
  });
  try {
    const config = join(configHome, "cloudflare", "config");
    await mkdir(config, { recursive: true });
    await writeFile(
      join(config, `${profile}.json`),
      JSON.stringify({
        oauth_token: token,
        expiration_time: "2099-01-01T00:00:00Z",
      }),
    );
    vi.stubEnv("XDG_CONFIG_HOME", configHome);
    vi.stubEnv("DO_NOT_TRACK", "1");
    vi.stubEnv(
      "CLOUDFLARE_API_BASE_URL",
      new URL("client/v4", server.url).href,
    );
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", account);
    vi.stubEnv("CLOUDFLARE_AUTH_PROFILE", profile);
    vi.stubEnv("CLOUDFLARE_API_TOKEN", undefined);
    vi.stubEnv("CF_API_TOKEN", undefined);
    vi.stubEnv("ORUMAI_CLOUDFLARE_WORKER_TAG", undefined);

    const signal = AbortSignal.timeout(15_000);
    const cloudflare = await cloudflareBuilds(source, signal);
    expect(await cloudflare.checks(signal).exact(sha)).toMatchObject({
      buildUrl: expect.stringContaining("/services/view/orumai/production/"),
      conclusion: "success",
    });
    expect(requests).toHaveLength(3);
  } finally {
    vi.unstubAllEnvs();
    await server.stop(true);
    await rm(configHome, { recursive: true, force: true });
  }
}, 20_000);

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
      "https://dash.cloudflare.com/account/workers/services/view/orumai/production/builds/production-build",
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
