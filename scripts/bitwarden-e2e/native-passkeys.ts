// Inspect the macOS picker in the installed, signed Chrome. This intentionally
// runs outside the stock extension harness and uses no virtual authenticator.
import { createHash, X509Certificate } from "node:crypto";
import { createProbeDirectory } from "./probe-scratch.ts";
import { join } from "node:path";
import { makeProbeRP } from "./probe-rp.ts";

const rpId = "passkeys.orumai.test";
const provider = process.argv.includes("--provider");
const recovery = process.argv.includes("--recovery");
const roundtrip = recovery || process.argv.includes("--roundtrip");
if (
  (provider && roundtrip) ||
  (recovery && process.argv.includes("--roundtrip"))
)
  throw new Error("Choose one of --provider, --roundtrip or --recovery.");
const { work, close } = createProbeDirectory("native-passkeys");

try {
  const cert = join(work, "cert.pem");
  const key = join(work, "key.pem");
  const openssl = Bun.spawn({
    cmd: [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${rpId}`,
      "-addext",
      `subjectAltName=DNS:${rpId}`,
      "-out",
      cert,
      "-keyout",
      key,
    ],
    stdout: "ignore",
    stderr: "pipe",
  });
  const errors = await new Response(openssl.stderr).text();
  if (await openssl.exited) throw new Error(errors);
  const certificate = await Bun.file(cert).text();
  const spki = new X509Certificate(certificate).publicKey.export({
    type: "spki",
    format: "der",
  });
  const pin = createHash("sha256").update(spki).digest("base64");
  const page = roundtrip
    ? new HTMLRewriter()
        .on(recovery ? "[data-local]" : "[data-recovery]", {
          element(element) {
            element.remove();
          },
        })
        .transform(
          await Bun.file(join(import.meta.dir, "probe-roundtrip.html")).text(),
        )
    : new HTMLRewriter()
        .on(provider ? "[data-standard]" : "[data-provider]", {
          element(element) {
            element.remove();
          },
        })
        .transform(
          await Bun.file(join(import.meta.dir, "native-passkeys.html")).text(),
        );
  let rp: ReturnType<typeof makeProbeRP> | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 90,
    maxRequestBodySize: 32_768,
    tls: { cert: certificate, key: await Bun.file(key).text() },
    fetch(req) {
      if (req.headers.get("host") !== host)
        return new Response(null, { status: 404 });
      if (rp && req.method === "POST") return rp.handle(req);
      if (req.method !== "GET" || new URL(req.url).pathname !== "/")
        return new Response(null, { status: 404 });
      return new Response(page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          ...(provider && {
            "permissions-policy": "publickey-credentials-create=()",
          }),
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
            (roundtrip ? "; connect-src 'self'" : ""),
        },
      });
    },
  });
  const host = `${rpId}:${server.port}`;
  async function launch(handler?: ReturnType<typeof makeProbeRP>) {
    rp = handler;
    let chromeApp = "/Applications/Google Chrome.app";
    if (recovery) {
      // Give the isolated browser its own app path even when Chrome is running.
      const clone = join(work, "Orumai Chrome Probe.app");
      if (
        Bun.spawnSync(["cp", "-cR", chromeApp, clone]).exitCode !== 0 ||
        Bun.spawnSync(["codesign", "--verify", clone]).exitCode !== 0
      )
        throw new Error("Could not prepare the temporary signed Chrome copy.");
      chromeApp = clone;
      console.log("Isolated browser:", clone);
    }
    console.log(
      roundtrip
        ? "Use only PasskeyProbe for probe@orumai.test. Remove the test key in the host before quitting with Ctrl-C."
        : "Cancel each picker before approving anything. Press Ctrl-C here to quit the isolated Chrome instance.",
    );
    const chrome = Bun.spawn({
      cmd: [
        join(chromeApp, "Contents/MacOS/Google Chrome"),
        `--user-data-dir=${join(work, "profile")}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--no-proxy-server",
        `--host-resolver-rules=MAP ${rpId} 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
        `--ignore-certificate-errors-spki-list=${pin}`,
        `https://${host}`,
      ],
      stdout: "ignore",
      stderr: "ignore",
    });
    const stop = () => chrome.kill("SIGTERM");
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.prependOnceListener(signal, stop);
    try {
      if ((await chrome.exited) && chrome.signalCode !== "SIGTERM")
        throw new Error("Chrome exited unexpectedly.");
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
  }
  try {
    const origin = `https://${host}`;
    if (recovery) {
      const { withLiveRecovery } = await import("./probe-recovery.ts");
      await withLiveRecovery(work, makeProbeRP(origin), origin, launch);
    } else {
      await launch(roundtrip ? makeProbeRP(origin) : undefined);
    }
  } finally {
    await server.stop(true);
  }
} finally {
  close();
}
