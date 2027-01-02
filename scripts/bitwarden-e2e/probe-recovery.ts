// One throwaway local Worker account. The Mac creates a passkey and the
// simulator receives only the server snapshot, fixture password and challenge.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createProbeDirectory } from "./probe-scratch.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { makeProbeRP } from "./probe-rp.ts";
import { withProbeSimulator } from "./probe-simulator.ts";
import { checkWebRecovery } from "./probe-web.ts";
import {
  startProbeWorker,
  type ProbeSnapshot,
  type ProbeVaultItem,
} from "./probe-worker.ts";

type RP = ReturnType<typeof makeProbeRP>;
type Worker = Awaited<ReturnType<typeof startProbeWorker>>;
type Invoke = (request: unknown) => Promise<unknown>;
type Mode = "register" | "known" | "discover";
type Result = {
  credential: { rawId: string };
  item: ProbeVaultItem;
};
const sources = [
  "ProbeAuthenticator.swift",
  "ProbeVaultCodec.swift",
  "Tests/Roundtrip.swift",
].map((file) => join(import.meta.dir, "../../apps/apple/PasskeyProbe", file));
const secret = () => randomBytes(32).toString("base64url");

function challengeClient(rp: RP, origin: string) {
  const post = (path: string, data: object) =>
    rp.handle(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(data),
      }),
    );
  return {
    async request(mode: Mode) {
      const response = await post("/options", { mode });
      assert.equal(response.status, 200);
      const { challenge, allowCredentials } = (await response.json()) as {
        challenge: string;
        allowCredentials?: { id: string }[];
      };
      if (mode === "known") assert.ok(allowCredentials?.[0]?.id);
      else assert.ok(!allowCredentials);
      return { mode, origin, challenge, allowedID: allowCredentials?.[0]?.id };
    },
    async verify(mode: Mode, credential: unknown) {
      const result = await post("/verify", { mode, credential });
      if (!result.ok)
        throw new Error("Recovered credential failed local verification.");
      assert.equal((await post("/verify", { mode, credential })).status, 400);
    },
  };
}

async function persist(worker: Worker, item: ProbeVaultItem) {
  await worker.save(item);
  await worker.restart();
  const snapshot = await worker.snapshot();
  const [saved] = snapshot.items;
  assert.ok(snapshot.items.length === 1 && saved?.type === 1);
  assert.ok(
    snapshot.keyId === item.keyId && saved.wrappedKey === item.wrappedKey,
  );
  const credential = saved.details.credentials?.fido2Credentials?.[0];
  assert.ok(
    credential &&
      credential.keyValue ===
        item.details.credentials.fido2Credentials?.[0]?.keyValue,
  );
  for (const [field, value] of Object.entries(credential)) {
    if (field !== "creationDate") assert.ok(value?.startsWith("2."));
  }
  console.log(
    "PASS Encrypted passkey persisted across Worker restart and fresh account login.",
  );
  return snapshot;
}

async function signOnPhone(
  client: ReturnType<typeof challengeClient>,
  invoke: Invoke,
  password: string,
  snapshot: ProbeSnapshot,
  mode: "known" | "discover",
) {
  const request = await client.request(mode);
  const response = (await invoke({ request, snapshot, password })) as Result;
  assert.ok(response.credential, "iOS client rejected the encrypted login.");
  await client.verify(mode, response.credential);
  console.log(
    "PASS iOS Simulator recovered and signed (" +
      mode +
      "). Signature verified, replay rejected.",
  );
}

async function withVault(
  work: string,
  run: (worker: Worker, password: string, phone: Invoke) => Promise<void>,
) {
  const worker = await startProbeWorker(work);
  try {
    const password = secret();
    await worker.setup(password);
    await withProbeSimulator(work, sources, (phone) =>
      run(worker, password, phone),
    );
  } finally {
    await worker.close();
  }
}

// Automated run. The first Swift process exits before any recovery attempt.
async function automated(work: string) {
  const binary = join(work, "mac");
  const { SDKROOT: _sdk, ...env } = process.env;
  const compiled = Bun.spawnSync(
    [
      "xcrun",
      "--sdk",
      "macosx",
      "swiftc",
      "-swift-version",
      "6",
      "-D",
      "PROBE_RECOVERY",
      ...sources,
      "-o",
      binary,
    ],
    { env, stderr: "inherit" },
  );
  assert.equal(compiled.exitCode, 0);
  const origin = "https://passkeys.orumai.test:8443";
  const client = challengeClient(makeProbeRP(origin), origin);
  await withVault(work, async (worker, password, phone) => {
    const initial = await worker.snapshot();
    const input = Buffer.from(
      JSON.stringify({
        request: await client.request("register"),
        password,
        snapshot: initial,
      }) + "\n",
    );
    const child = Bun.spawnSync([binary], { stdin: input, stderr: "ignore" });
    input.fill(0);
    assert.equal(child.exitCode, 0);
    const { credential, item } = JSON.parse(child.stdout.toString()) as Result;
    assert.ok(credential && item, "Mac did not create an encrypted login.");
    const snapshot = await persist(worker, item);
    await client.verify("register", credential);
    await signOnPhone(client, phone, password, snapshot, "known");

    const request = await client.request("known");
    const damaged = structuredClone(snapshot);
    const key =
      damaged.items[0]!.details.credentials!.fido2Credentials![0]!.keyValue;
    const mac = key.lastIndexOf("|") + 1;
    Object.assign(
      damaged.items[0]!.details.credentials!.fido2Credentials![0]!,
      {
        keyValue:
          key.slice(0, mac) +
          (key[mac] === "A" ? "B" : "A") +
          key.slice(mac + 1),
      },
    );
    for (const test of [
      { request, password: secret(), snapshot },
      { request, password, snapshot: damaged },
      { request, password, snapshot: initial },
      { request: { ...request, allowedID: secret() }, password, snapshot },
    ]) {
      const result = (await phone(test)) as {
        rejected?: boolean;
        credential?: unknown;
      };
      assert.ok(
        result.rejected === true && !result.credential,
        "Invalid recovery was accepted.",
      );
    }
    console.log(
      "PASS Wrong password, altered MAC, empty vault and wrong credential ID rejected.",
    );
    const imported = await checkWebRecovery(
      snapshot,
      password,
      credential.rawId,
    );
    console.log(
      "PASS Protected web export and import produced a fresh encrypted login.",
    );
    await signOnPhone(client, phone, password, imported, "discover");
  });
}

if (import.meta.main) {
  const { work, close } = createProbeDirectory("probe-recovery");
  try {
    await automated(work);
  } finally {
    close();
  }
}

// Live mode. Only the signed relay can use the probe's Keychain group. The
// RP page cannot access the vault, the password or either side of the pipe.
export async function withLiveRecovery(
  work: string,
  rp: RP,
  origin: string,
  run: (handler: RP) => Promise<void>,
) {
  await withVault(work, async (worker, password, phone) => {
    const host = join(
      homedir(),
      "Applications/PasskeyProbe.app/Contents/MacOS/PasskeyProbe",
    );
    const relay = spawn(host, ["--sync-vault"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    // A picker-only app would otherwise wait indefinitely for user input.
    const startup = setTimeout(() => relay.kill(), 15_000);
    const exited = new Promise<number | null>((resolve) => {
      relay.once("exit", resolve);
      relay.once("error", () => resolve(null));
    });
    relay.stdin.on("error", () => relay.kill());
    const lines = createInterface({ input: relay.stdout })[
      Symbol.asyncIterator
    ]();
    try {
      relay.stdin.write(
        JSON.stringify({ password, snapshot: await worker.snapshot() }) + "\n",
      );
      if ((await lines.next()).value !== "ready")
        throw new Error(
          "Probe setup failed. Check the signed recovery build and clear old test data.",
        );
      clearTimeout(startup);
      console.log(
        "Temporary Orumai vault ready. Remove its session in the probe before quitting.",
      );
      const upload = (async () => {
        const line = await lines.next();
        if (line.done) return false;
        const item = JSON.parse(line.value) as ProbeVaultItem;
        const snapshot = await persist(worker, item);
        relay.stdin.end(JSON.stringify(snapshot) + "\n");
        return (await exited) === 0;
      })().catch(() => {
        console.error(
          "Encrypted vault upload failed. Remove the probe session before retrying.",
        );
        relay.kill();
        return false;
      });
      const client = challengeClient(rp, origin);
      let recovering = false;
      try {
        await run({
          async handle(req) {
            if (recovering) return new Response(null, { status: 409 });
            const response = await rp.handle(req);
            if (!response.ok || new URL(req.url).pathname !== "/verify")
              return response;
            const result = (await response.clone().json()) as {
              mode: Mode;
              verified: boolean;
            };
            if (!result.verified || result.mode !== "register") return response;
            recovering = true;
            try {
              if (!(await upload))
                throw new Error("No encrypted vault receipt.");
              console.log(
                "PASS Chrome registered the passkey after the provider verified vault recovery.",
              );
              // Start over with another session. No data from the upload is
              // forwarded to the simulator until independently fetched.
              await worker.restart();
              const saved = await worker.snapshot();
              await signOnPhone(client, phone, password, saved, "known");
              await signOnPhone(client, phone, password, saved, "discover");
              return Response.json(
                { ...result, recovered: true },
                { headers: { "cache-control": "no-store" } },
              );
            } catch {
              console.error(
                "The simulator could not verify the Chrome registration.",
              );
              return Response.json(
                {
                  error:
                    "Registration succeeded but recovery failed. Remove the test session.",
                },
                { status: 400 },
              );
            } finally {
              recovering = false;
            }
          },
        });
      } finally {
        if (relay.exitCode === null) relay.kill();
        await upload;
      }
    } finally {
      clearTimeout(startup);
      if (relay.exitCode === null) relay.kill();
      await exited;
    }
  });
}
