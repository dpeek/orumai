import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { LiveOptions } from "./live.ts";

const {
  origin,
  expiresAt,
  allow,
  executable,
  unix,
  host,
}: LiveOptions & { executable: string; unix: string; host: string } =
  JSON.parse(Bun.argv[2]!);
const url = new URL(origin);
const expiry = Date.parse(expiresAt);
const address = { host, port: Number(url.port || 80) };
let enabled = false;

// Keep even a misconfigured or orphaned tunnel away from the original port.
// Pipe bytes so WebSocket upgrades and the local server's HTTP semantics survive.
const relay = createServer((client) => {
  if (!enabled || Date.now() >= expiry) return client.destroy();
  const upstream = connect(address);
  client
    .on("error", () => client.destroy())
    .on("close", () => upstream.destroy());
  upstream
    .on("error", () => upstream.destroy())
    .on("close", () => client.destroy());
  client.pipe(upstream).pipe(client);
});
const path = unix + "r";
relay.listen(path);
await once(relay, "listening");
let closing = false;
function stop() {
  if (closing) return;
  closing = true;
  enabled = false;
  relay.close();
  tunnel.kill("SIGTERM");
  setTimeout(() => tunnel.kill("SIGKILL"), 1500);
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.once("disconnect", () => {
  if (!enabled) stop();
});
const startup = setTimeout(stop, 100_000);
setInterval(() => {
  if (Date.now() >= expiry) stop();
}, 250);
// A stopped dev server must not leave its port shared until expiry.
setInterval(() => {
  if (closing) return;
  const check = connect(address);
  check.once("connect", () => check.destroy());
  check.once("error", stop);
  check.setTimeout(1500, () => {
    check.destroy();
    stop();
  });
}, 2000);
const control = Bun.serve({
  unix,
  async fetch(req) {
    if (req.method === "DELETE") {
      stop();
      await tunnel.exited;
    } else if (req.method === "POST" && !closing && Date.now() < expiry) {
      clearTimeout(startup);
      enabled = true;
    } else if (req.method !== "GET" || !enabled)
      return new Response(null, { status: 409 });
    return new Response(null, { status: 204 });
  },
});
const tunnel = Bun.spawn(
  [
    executable,
    "tunnel",
    "--no-autoupdate",
    "--grace-period",
    "0s",
    "--url",
    "unix:" + path,
    "--http-host-header",
    url.host,
    "--allowed-mail",
    allow.join(","),
  ],
  {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  },
);

let log = "";
let sent = false;
try {
  for await (const chunk of tunnel.stderr) {
    if (sent) continue;
    log = (log + new TextDecoder().decode(chunk)).slice(-16384);
    const link = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
    if (!log.includes("Registered tunnel connection")) continue;
    if (!link || !log.includes("Your protected quick Tunnel")) {
      stop();
      continue;
    }
    process.send?.(link);
    sent = true;
  }
} finally {
  stop();
  await tunnel.exited;
  await control.stop();
  process.exit(0);
}
