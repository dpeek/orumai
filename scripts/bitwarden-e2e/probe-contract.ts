// Run on macOS with Xcode. No browser, team, Keychain or native user-interaction test.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { makeProbeRP } from "./probe-rp.ts";

const work = await mkdtemp(join(tmpdir(), "orumai-probe-contract-"));
try {
  const bin = join(work, "roundtrip");
  const probe = join(import.meta.dir, "../../apps/apple/PasskeyProbe");
  const { SDKROOT: _sdk, ...env } = process.env;
  const compile = Bun.spawnSync(
    [
      "xcrun",
      "--sdk",
      "macosx",
      "swiftc",
      "-swift-version",
      "6",
      "ProbeAuthenticator.swift",
      "Tests/Roundtrip.swift",
      "-o",
      bin,
    ],
    { cwd: probe, env, stderr: "inherit" },
  );
  assert.equal(compile.exitCode, 0);
  assert.equal(
    Bun.spawnSync([bin], { stdout: "inherit", stderr: "inherit" }).exitCode,
    0,
  );

  const origin = "https://passkeys.orumai.test:8443";
  const rp = makeProbeRP(origin);
  const post = (path: string, body: object) =>
    rp.handle(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const cli = spawn(bin, ["--respond"], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: cli.stdout })[Symbol.asyncIterator]();
  const exited = new Promise<number | null>((resolve, reject) => {
    cli.once("exit", resolve);
    cli.once("error", reject);
  });
  try {
    for (const mode of ["register", "known", "discover"]) {
      const request = await post("/options", { mode });
      assert.equal(request.status, 200);
      const { challenge } = (await request.json()) as { challenge: string };
      cli.stdin.write(JSON.stringify({ mode, challenge, origin }) + "\n");
      const line = await lines.next();
      assert(!line.done);
      const body = { mode, credential: JSON.parse(line.value) };
      assert.deepEqual(await (await post("/verify", body)).json(), {
        verified: true,
        mode,
      });
      assert.equal((await post("/verify", body)).status, 400);
      console.log("PASS", mode, "verified once, replay rejected");
    }
  } finally {
    cli.stdin.end();
    assert.equal(await exited, 0);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
