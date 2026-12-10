import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { devConfigPath, seededRunnerStage } from "./dev-local.ts";

const directory = process.env.ORUMAI_SESSION_DIR;
if (!directory) throw new Error("Start this session with oru runner.");

const reservation = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response(null, { status: 503 }),
});
const port = reservation.port;
await reservation.stop(true);
if (port === undefined) throw new Error("Could not reserve a local dev port.");
const url = `http://localhost:${port}`;
const stage = seededRunnerStage;
const server = Bun.spawn(
  [
    process.execPath,
    "--no-env-file",
    "run",
    "dev",
    "--stage",
    stage,
    "--port",
    String(port),
  ],
  {
    env: {
      ...process.env,
      ALCHEMY_HOME: join(directory, "alchemy"),
      XDG_STATE_HOME: join(directory, "state"),
    },
    stdin: "ignore",
    stdout: 2,
    stderr: "inherit",
  },
);
const stop = new AbortController();
const disconnected = Promise.withResolvers<void>();
const close = () => {
  stop.abort();
  disconnected.resolve();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
void Bun.stdin.text().then(close, close);
try {
  const startup = AbortSignal.any([stop.signal, AbortSignal.timeout(100_000)]);
  while (true) {
    startup.throwIfAborted();
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error("The Orumai dev server stopped before it became ready.");
    const health = await fetch(`${url}/api/health`, {
      redirect: "error",
      signal: AbortSignal.any([startup, AbortSignal.timeout(1_000)]),
    }).catch(() => undefined);
    await health?.body?.cancel();
    if (health?.ok) break;
    await setTimeout(200, undefined, { signal: startup });
  }
  console.log(
    JSON.stringify({
      type: "ready",
      version: 1,
      env: {
        ORUMAI_SESSION_URL: url,
        ORUMAI_SESSION_ENV_FILE: devConfigPath(stage),
      },
      browser: {
        engine: "headless-shell",
        url: `${url}/app/tasks`,
        fixtureLogin: true,
        readySelector: ".task-row",
      },
    }),
  );
  await Promise.race([server.exited, disconnected.promise]);
} finally {
  if (server.exitCode === null && server.signalCode === null)
    server.kill("SIGINT");
  await server.exited;
}
