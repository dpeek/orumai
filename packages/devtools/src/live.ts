import { once } from "node:events";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type LiveOptions = {
  id: string;
  stateDir: string;
  origin: string;
  allow: string[];
  expiresAt: string;
};

function socket(stateDir: string, id: string) {
  if (!/^live-[0-9a-f]{16}$/.test(id))
    throw new Error("Invalid live preview id.");
  const path = join(stateDir, id + ".ctl");
  if (Buffer.byteLength(path) >= 103)
    throw new Error("Preview socket path is too long.");
  return path;
}

// Only contact the supervisor on its private socket. Never signal a saved PID.
async function control(unix: string, method: "GET" | "POST" | "DELETE") {
  try {
    const res = await fetch("http://localhost/", {
      unix,
      method,
      keepalive: false,
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    if (method === "GET" && res.status === 409) return false;
    if (!res.ok)
      throw new Error(
        "The preview supervisor did not acknowledge " + method + ".",
      );
    return true;
  } catch (e) {
    if (
      ["ENOENT", "ECONNREFUSED"].includes(
        (e as NodeJS.ErrnoException).code ?? "",
      )
    )
      return false;
    throw e;
  }
}

export async function liveRunning(stateDir: string, id: string) {
  return control(socket(stateDir, id), "GET");
}

export async function stopLive(stateDir: string, id: string) {
  await control(socket(stateDir, id), "DELETE");
}

async function verifyLogin(url: string, deadline: number) {
  // Allow the new hostname to propagate before a resolver caches NXDOMAIN.
  await Bun.sleep(2500);
  while (Date.now() < deadline) {
    const response = await fetch(url, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(4000),
    }).catch(() => undefined);
    if (response) {
      await response.body?.cancel();
      const login = URL.parse(response.headers.get("location") ?? "");
      if (
        response.status === 302 &&
        login?.origin === "https://login.trycloudflare.com" &&
        login.pathname === "/authorize" &&
        login.searchParams.get("hostname") === new URL(url).hostname
      )
        return;
      if (response.status < 500) break;
    }
    await Bun.sleep(1000);
  }
  throw new Error(
    "Could not verify Cloudflare's sign-in redirect. The local server was not shared.",
  );
}

export async function startLive(options: LiveOptions): Promise<string> {
  const { id, stateDir, allow, origin, expiresAt } = options;
  const unix = socket(stateDir, id);
  const url = URL.parse(origin);
  if (
    !url ||
    !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/?$/.test(
      origin,
    )
  )
    throw new Error(
      "Provide a loopback HTTP origin with a port, e.g. http://127.0.0.1:5173.",
    );
  const email =
    /^(?:[a-z0-9_+.-]+|\*)@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
  if (
    !Array.isArray(allow) ||
    !allow.length ||
    !allow.every((item) => typeof item === "string" && email.test(item))
  )
    throw new Error("Specify --allow with an email address or *@example.com.");
  const expiry = Date.parse(expiresAt);
  if (!(expiry > Date.now()))
    throw new Error("The live preview must expire in the future.");
  const executable = Bun.which("cloudflared", { PATH: process.env.PATH });
  if (!executable)
    throw new Error(
      "Install cloudflared with --allowed-mail support for live previews.",
    );

  const local = connect({
    host: url.hostname === "[::1]" ? "::1" : url.hostname,
    port: Number(url.port || 80),
  });
  let host;
  try {
    await once(local, "connect", { signal: AbortSignal.timeout(3000) });
    host = local.remoteAddress;
    if (host !== "127.0.0.1" && host !== "::1") throw new Error();
  } catch {
    throw new Error(
      `Cannot reach the local server at ${origin}. Start it before sharing.`,
    );
  } finally {
    local.destroy();
  }

  const ready = Promise.withResolvers<string>();
  const supervisor = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      fileURLToPath(new URL("./live-supervisor.ts", import.meta.url)),
      JSON.stringify({ ...options, executable, unix, host }),
    ],
    {
      cwd: stateDir,
      env: { PATH: process.env.PATH, HOME: stateDir },
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      ipc(message) {
        if (
          typeof message === "string" &&
          /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(message)
        )
          ready.resolve(message);
      },
      onExit() {
        ready.reject(
          new Error(
            "Could not start a protected Quick Tunnel. Check cloudflared supports --allowed-mail.",
          ),
        );
      },
    },
  );
  try {
    const link = await ready.promise;
    await verifyLogin(link, Math.min(expiry, Date.now() + 75_000));
    if (!(await control(unix, "POST")))
      throw new Error("The live preview stopped during startup.");
    return link;
  } catch (error) {
    supervisor.kill("SIGTERM");
    await supervisor.exited;
    throw error;
  } finally {
    supervisor.disconnect();
    supervisor.unref();
  }
}
