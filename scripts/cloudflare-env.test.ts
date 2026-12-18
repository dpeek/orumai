import { FileCredentialStore } from "@cloudflare/workers-auth";
import { CF_CLI } from "@cloudflare/workers-auth/cf";
import { expect, it } from "@effect/vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { cloudflareEnvironment } from "./cloudflare-env.ts";

it("refreshes the selected cf profile before deployment and persists only real token rotations", async () => {
  const root = await mkdtemp(join(tmpdir(), "orumai-cf-"));
  const profile = "fixture";
  const store = new FileCredentialStore(root, profile, "json");
  const requests: URLSearchParams[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push(new URLSearchParams(await request.text()));
      if (requests.length === 2)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        access_token: "renewed",
        refresh_token: "rotated",
        expires_in: requests.length === 1 ? 3600 : 10,
        scope: "workers:write",
      });
    },
  });
  const config = vi.spyOn(CF_CLI, "getConfigPath").mockReturnValue(root);
  try {
    vi.stubEnv("CLOUDFLARE_AUTH_USE_KEYRING", "false");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "fixture");
    vi.stubEnv("CLOUDFLARE_AUTH_PROFILE", profile);
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "static");
    vi.stubEnv("ALCHEMY_HOME", root);
    vi.stubEnv("WRANGLER_AUTH_DOMAIN", "127.0.0.1:0");
    vi.stubEnv("WRANGLER_TOKEN_URL", server.url.href);
    const expiring = {
      oauth_token: "old",
      refresh_token: "original",
      expiration_time: new Date(Date.now() + 26_000).toISOString(),
    };
    store.write(expiring);
    const deploy = () => cloudflareEnvironment({ deploy: true });
    expect((await cloudflareEnvironment()).CLOUDFLARE_API_TOKEN).toBe("old");
    expect(requests).toHaveLength(0);
    expect((await deploy()).CLOUDFLARE_API_TOKEN).toBe("renewed");
    expect(requests[0]?.get("grant_type")).toBe("refresh_token");
    expect(requests[0]?.get("refresh_token")).toBe("original");
    expect(store.read()?.refresh_token).toBe("rotated");
    expect((await deploy()).CLOUDFLARE_API_TOKEN).toBe("renewed");
    expect(requests).toHaveLength(1);

    const next = { ...store.read(), expiration_time: expiring.expiration_time };
    store.write(next);
    await expect(deploy()).rejects.toThrow("cf login");
    expect(requests[1]?.get("refresh_token")).toBe("rotated");
    expect(store.read()).toEqual(next);
    await expect(deploy()).rejects.toThrow("cf login");
    expect(store.read()?.refresh_token).toBe("rotated");

    vi.stubEnv("CLOUDFLARE_AUTH_PROFILE", "");
    expect((await deploy()).CLOUDFLARE_API_TOKEN).toBe("static");
    expect(requests).toHaveLength(3);
  } finally {
    config.mockRestore();
    vi.unstubAllEnvs();
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
