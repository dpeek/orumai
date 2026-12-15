import { expect, it } from "@effect/vitest";
import { once } from "node:events";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import {
  type LiveOptions,
  liveRunning,
  startLive,
  stopLive,
} from "../src/live.ts";

const id = "live-0123456789abcdef";
const origin = "http://127.0.0.1:5173";
const allow = ["user+preview@example.org", "*@example.com"];
const expiresAt = new Date(Date.now() + 120_000).toISOString();

it("refuses unsafe origins, recipients, ids and expired requests before opening a tunnel", async () => {
  const options = { id, origin, allow, expiresAt, stateDir: "/tmp" };
  for (const invalid of [
    "http://localhost.example.org:3000",
    "http://127.0.0.1@evil.example:8000",
    "https://example.org:8000",
    "http://0.0.0.0:8000",
    "http://127.0.0.1:8000/path",
    "http://127.0.0.1:8000/?token=private",
    "http://localhost:99999",
    "http://localhost",
  ])
    await expect(startLive({ ...options, origin: invalid })).rejects.toThrow(
      "loopback",
    );
  for (const invalid of [
    [],
    [""],
    ["*"],
    ["*@*"],
    ["--help"],
    ["a@b.com,*@c.com"],
    ["*.com"],
  ])
    await expect(startLive({ ...options, allow: invalid })).rejects.toThrow(
      "--allow",
    );
  for (const invalid of ["2020-01-01T00:00:00.000Z", "none"])
    await expect(startLive({ ...options, expiresAt: invalid })).rejects.toThrow(
      "future",
    );
  await expect(stopLive("/tmp", "../other")).rejects.toThrow("id");
});

const hostname = "oru-synthetic-example.trycloudflare.com";

async function canBindUnixSocket() {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-live-"));
  const server = createServer();
  try {
    server.listen(join(temp.path, "probe.sock"));
    await once(server, "listening");
  } catch (error) {
    // The task-runner sandbox denies Unix socket binds on macOS.
    if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return true;
}

const itWithUnixSocket = it.skipIf(!(await canBindUnixSocket()));

async function fixture(
  verify: (opts: LiveOptions, stopOrigin: () => void) => Promise<void>,
  gate: "login" | "missing" | "unsupported" = "login",
) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-live-"));
  const stateDir = temp.path;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("preview"),
  });
  writeFileSync(
    join(stateDir, "cloudflared"),
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[args.indexOf("--allowed-mail") + 1] !== "${allow.join(",")}" ||
    args[args.indexOf("--url") + 1] !== "unix:${join(stateDir, id + ".ctlr")}" ||
    args[args.indexOf("--http-host-header") + 1] !== "${server.url.host}") process.exit(1);
console.error("Your ${gate === "unsupported" ? "" : "protected "}quick Tunnel has been created! https://${hostname}");
console.error("Registered tunnel connection");
setInterval(() => {},1000);
`,
    { mode: 0o700 },
  );
  const actual = globalThis.fetch;
  vi.stubEnv("PATH", stateDir);
  vi.spyOn(Bun, "sleep").mockResolvedValueOnce(undefined);
  vi.spyOn(Bun, "which").mockReturnValue(join(stateDir, "cloudflared"));
  vi.spyOn(globalThis, "fetch").mockImplementation((async (
    url: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (init && "unix" in init) return actual(url, init);
    if (url !== "https://" + hostname)
      throw new Error("Unexpected network request");
    return gate === "login"
      ? Response.redirect(
          "https://login.trycloudflare.com/authorize?hostname=" + hostname,
          302,
        )
      : new Response("unguarded");
  }) as typeof fetch);
  try {
    await verify(
      {
        stateDir,
        id,
        allow,
        origin: server.url.origin,
        expiresAt: new Date(Date.now() + 12000).toISOString(),
      },
      () => server.stop(true),
    );
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    server.stop(true);
    await stopLive(stateDir, id);
  }
}

itWithUnixSocket(
  "checks the access gate, forwards HTTP and closes only the owned tunnel",
  { timeout: 15000 },
  () =>
    fixture(async (options) => {
      const { stateDir, id } = options;
      expect(await liveRunning(stateDir, id)).toBe(false);
      expect(await startLive(options)).toBe("https://" + hostname);
      expect(await liveRunning(stateDir, id)).toBe(true);
      const res = await fetch("http://localhost/", {
        unix: join(stateDir, id + ".ctlr"),
      });
      expect(await res.text()).toBe("preview");
      await stopLive(stateDir, id);
      await stopLive(stateDir, id);
      expect(await liveRunning(stateDir, id)).toBe(false);
    }),
);

itWithUnixSocket(
  "refuses to share an unguarded link and stops the supervisor",
  { timeout: 15000 },
  () =>
    fixture(async (options) => {
      await expect(startLive(options)).rejects.toThrow("sign-in");
      expect(await liveRunning(options.stateDir, options.id)).toBe(false);
    }, "missing"),
);

itWithUnixSocket(
  "stops at expiry without a separate cleaner",
  { timeout: 15000 },
  () =>
    fixture(async (options) => {
      const expiresAt = new Date(Date.now() + 2000).toISOString();
      await startLive({ ...options, expiresAt });
      expect(await liveRunning(options.stateDir, id)).toBe(true);
      await Bun.sleep(Math.max(0, Date.parse(expiresAt) - Date.now() + 600));
      expect(await liveRunning(options.stateDir, id)).toBe(false);
    }),
);

itWithUnixSocket(
  "rejects a tunnel that fails to confirm email protection",
  () =>
    fixture(async (options) => {
      await expect(startLive(options)).rejects.toThrow(
        "protected Quick Tunnel",
      );
      expect(await liveRunning(options.stateDir, id)).toBe(false);
    }, "unsupported"),
);

itWithUnixSocket(
  "shuts down when the local port stops accepting connections",
  { timeout: 10000 },
  () =>
    fixture(async (options, stopOrigin) => {
      await startLive(options);
      expect(await liveRunning(options.stateDir, id)).toBe(true);
      stopOrigin();
      await vi.waitFor(
        async () => expect(await liveRunning(options.stateDir, id)).toBe(false),
        { timeout: 5000, interval: 100 },
      );
    }),
);
