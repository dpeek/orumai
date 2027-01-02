// Mac and iOS Simulator exercise the same Swift AutoFill code against a real
// disposable Worker. The loopback server never contacts a deployed account.
import { createTotp } from "@orumai/core/totp";
import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  encryptNewItem,
  encryptVaultText,
  encryptWebsite,
  unlockVault,
} from "../../packages/core/src/vault-crypto.ts";
import { fixtureEmail } from "./fixture.ts";
import { createProbeDirectory } from "./probe-scratch.ts";
import { withProbeSimulator } from "./probe-simulator.ts";
import { startProbeWorker } from "./probe-worker.ts";

type Invoke = (request: unknown) => Promise<unknown>;
type Fixture = {
  work: string;
  origin: string;
  email: string;
  password: string;
  masterPassword: string;
  check: (platform: string, invoke: Invoke) => Promise<void>;
};
const secret = () => randomBytes(32).toString("base64url");

export async function withAppleFixture<T>(
  run: (fixture: Fixture) => Promise<T>,
) {
  const { work, close } = createProbeDirectory("probe-recovery");
  try {
    const password = secret();
    const masterPassword = secret();
    const worker = await startProbeWorker(work, password);
    try {
      await worker.setup(masterPassword);
      const vault = await worker.snapshot();
      const key = await unlockVault(masterPassword, vault);
      const domains: string[] = [];
      const loginPassword = secret();
      const codeDomain = "login.orumai.test";
      const seed = Array.from(
        randomBytes(32),
        (byte) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[byte & 31],
      ).join("");
      const uri = `otpauth://totp/Fixture?secret=${seed}&algorithm=SHA256&digits=8&period=45`;
      const totp = await createTotp(uri);
      if (!totp)
        throw new Error("Could not prepare the verification code fixture.");
      let registered: { id: string; point: Buffer } | undefined;
      const addLogin = async (domain: string) => {
        const item = await encryptNewItem(key, async (itemKey) => ({
          name: await encryptVaultText(domain, itemKey),
          details: {
            credentials: {
              username: await encryptVaultText("fixture@example.test", itemKey),
              password: await encryptVaultText(loginPassword, itemKey),
              uris: [await encryptWebsite("https://" + domain, itemKey)],
              totp:
                domain === codeDomain
                  ? await encryptVaultText(uri, itemKey)
                  : null,
            },
          },
        }));
        await worker.createItem({
          ...item,
          keyId: vault.keyId,
          type: 1,
        });
        domains.push(domain);
      };
      await addLogin(codeDomain);
      let scenario:
        | { snapshots: number[]; sessions: number[]; addition: string }
        | undefined;
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        maxRequestBodySize: 8_192,
        async fetch(request) {
          const { pathname, origin } = new URL(request.url);
          const route = request.method + " " + pathname;
          if (
            origin !== server.url.origin ||
            ![
              "POST /api/auth/signIn",
              "POST /api/auth/signOut",
              "GET /api/auth/requireSession",
              "GET /api/vault/items",
              "POST /api/vault/import",
            ].includes(route)
          )
            return new Response(null, { status: 404 });
          if (
            request.method === "POST" &&
            (request.headers.get("origin") !== origin ||
              request.headers.get("x-effect-auth-csrf") !== "1")
          )
            return new Response(null, { status: 403 });
          const current = scenario;
          if (current && route === "GET /api/vault/items") {
            // After two enrollment attempts, fail the first provider request,
            // then add a login through an independent web session.
            if (current.snapshots.length === 2) {
              current.snapshots.push(503);
              return new Response(null, { status: 503 });
            }
            if (current.snapshots.length === 3)
              await addLogin(current.addition);
          }
          const response = await worker.native(request);
          if (route === "GET /api/vault/items")
            current?.snapshots.push(response.status);
          if (route === "GET /api/auth/requireSession")
            current?.sessions.push(response.status);
          return response;
        },
      });
      const credentials = {
        origin: server.url.origin,
        email: fixtureEmail,
        password,
        masterPassword,
      };
      try {
        return await run({
          work,
          ...credentials,
          async check(platform, invoke) {
            const addition = `synced-${domains.length}.orumai.test`;
            scenario = { snapshots: [], sessions: [], addition };
            const challenge = randomBytes(32);
            // A 30-second invocation can cross one 45-second boundary. Pass
            // expected values only on stdin, never the seed or a logged result.
            const period = totp.period;
            const start = Math.floor(Date.now() / (period * 1000)) * period;
            const codes = await Promise.all(
              [start, start + period].map(async (from) => ({
                from,
                until: from + period,
                value: await totp.codeAt(from * 1000),
              })),
            );
            const result = (await invoke({
              ...credentials,
              challenge: challenge.toString("base64"),
              loginPassword,
              codeDomain,
              codes,
              registeredID: registered?.id,
              domains: [...domains, codeDomain],
              addition,
            })) as {
              passed?: boolean;
              failed?: string;
              credentialID: string;
              attestation?: string;
              authenticatorData: string;
              signature: string;
            };
            if (!result.passed)
              throw new Error(
                platform + " session failed at " + (result.failed ?? "startup"),
              );
            const rp = "passkeys.orumai.test";
            assert.deepEqual(scenario.sessions, [200, 200, 400]);
            // macOS registers and signs. iPhone recovers the same credential
            // through a new account session. Verify both on the RP side.
            if (!registered) {
              assert.deepEqual(
                scenario.snapshots,
                [200, 200, 503, 200, 200, 200, 200, 200, 200, 401],
              );
              assert.ok(result.attestation);
              const attestation = Buffer.from(result.attestation, "base64");
              assert.equal(
                attestation.subarray(-164 + 55, -164 + 87).toString("base64"),
                result.credentialID,
              );
              registered = {
                id: result.credentialID,
                point: attestation.subarray(-67),
              };
              domains.push(rp);
            } else {
              assert.deepEqual(
                scenario.snapshots,
                [200, 200, 503, 200, 200, 200, 200, 401],
              );
              assert.equal(result.credentialID, registered.id);
              assert.equal(result.attestation, undefined);
            }
            const authData = Buffer.from(result.authenticatorData, "base64");
            assert.deepEqual(
              authData,
              Buffer.concat([
                createHash("sha256").update(rp).digest(),
                Buffer.from([0x1d, 0, 0, 0, 0]),
              ]),
            );
            const publicKey = createPublicKey({
              format: "jwk",
              key: {
                kty: "EC",
                crv: "P-256",
                x: registered.point.subarray(0, 32).toString("base64url"),
                y: registered.point.subarray(-32).toString("base64url"),
              },
            });
            assert.ok(
              verify(
                "sha256",
                Buffer.concat([authData, challenge]),
                publicKey,
                Buffer.from(result.signature, "base64"),
              ),
            );
            scenario = undefined;
            console.log(
              "PASS",
              platform,
              "browser session, AutoFill setup, offline rejection, suggestion refresh, password and verification code fill, passkey assertion, sign-out and revocation.",
            );
          },
        });
      } finally {
        await server.stop(true);
      }
    } finally {
      await worker.close();
    }
  } finally {
    close();
  }
}

if (import.meta.main) {
  const apple = join(import.meta.dir, "../../apps/apple");
  const core = join(apple, "Sources/OrumaiCore");
  const sources = (await readdir(core))
    .filter((file) => file.endsWith(".swift"))
    .map((file) => join(core, file));
  sources.push(join(apple, "Tests/Integration/NativeSession.swift"));
  await withAppleFixture(async ({ work, check }) => {
    const binary = join(work, "native-session");
    const { SDKROOT: _sdk, ...env } = process.env;
    const compiler = Bun.spawnSync(
      [
        "xcrun",
        "--sdk",
        "macosx",
        "swiftc",
        "-swift-version",
        "6",
        "-parse-as-library",
        ...sources,
        "-o",
        binary,
      ],
      { env, stderr: "inherit" },
    );
    assert.equal(compiler.exitCode, 0);
    await check("macOS", async (request) => {
      const input = Buffer.from(JSON.stringify(request) + "\n");
      try {
        const child = Bun.spawn([binary], {
          stdin: input,
          stdout: "pipe",
          stderr: "ignore",
          timeout: 30_000,
        });
        const output = await new Response(child.stdout).text();
        assert.equal(await child.exited, 0);
        return JSON.parse(output);
      } finally {
        input.fill(0);
      }
    });
    await withProbeSimulator(work, sources, (invoke) =>
      check("iOS Simulator", invoke),
    );
  });
}
