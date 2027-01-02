// Disposable Orumai account and D1. Only the encrypted vault API crosses
// the workerd boundary. The vault password never goes to the Worker.
import { readMigrationRecords } from "@alchemy.run/sql/Migrations";
import { splitSqliteStatements } from "@alchemy.run/sql/SqlFile";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, Schema } from "effect";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { ensureOwner } from "../../apps/web/src/server/provision-owner.ts";
import { LoginCredentials } from "../../apps/web/src/vault-item-content.ts";
import {
  type CreateVaultItem,
  EncryptedVaultValue,
  vaultItemsPath,
  VaultSnapshot,
  WrappedItemKey,
} from "../../apps/web/src/vault-items-contract.ts";
import {
  VaultSetup,
  vaultSetupPath,
  VaultSetupStatus,
} from "../../apps/web/src/vault-setup-contract.ts";
import { vaultImportPath } from "../../apps/web/src/vault-transfer-contract.ts";
import { createVaultSetup } from "../../packages/core/src/vault-crypto.ts";
import { fixtureEmail } from "./fixture.ts";

const web = join(import.meta.dir, "../../apps/web");
const origin = "https://127.0.0.1";
const secret = () => randomBytes(32).toString("base64url");

const ProbeVaultItem = Schema.Struct({
  keyId: VaultSetup.fields.keyId,
  type: Schema.Literal(1),
  name: EncryptedVaultValue,
  wrappedKey: WrappedItemKey,
  details: Schema.Struct({ credentials: LoginCredentials }),
});
export type ProbeVaultItem = typeof ProbeVaultItem.Type;
export type ProbeSnapshot = typeof VaultSnapshot.Type;

export async function startProbeWorker(
  workDirectory: string,
  ownerPassword = secret(),
) {
  const { outputs } = await Bun.build({
    entrypoints: [join(web, "src/server/worker.ts")],
    target: "node",
    external: ["node:*"],
    banner: "import.meta.url ??= 'file:///worker.mjs';",
  });
  if (outputs.length !== 1) throw new Error("Expected one Worker bundle.");
  const contents = await outputs[0]!.text();
  const bindings = {
    APP_ORIGIN: origin,
    AUTH_SECRET: secret(),
    MCP_OAUTH_SECRET: secret(),
  };
  const storage = await mkdtemp(join(workDirectory, "probe-worker-"));
  const start = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        host: "127.0.0.1",
        port: 0,
        cf: false,
        logRequests: false,
        telemetry: { enabled: false },
        outboundService: () => new Response(null, { status: 503 }),
        serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
        resourcePersistencePath: storage,
        modules: [{ type: "ESModule", path: "worker.mjs", contents }],
        compatibilityDate: "2026-11-01",
        compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
        d1Databases: { DB: "orumai-passkey-probe" },
        ratelimits: {
          AUTH_LIMIT: {
            namespace_id: "1001",
            simple: { limit: 10, period: 60 },
          },
        },
        bindings,
      }),
    );

  let runtime = start();
  let cookie = "";
  const call = async (path: string, body?: object, expected = 200) => {
    const worker = await runtime.getWorker();
    const response = await worker.fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(cookie && { cookie }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    if (response.status !== expected)
      throw new Error(`Probe request to ${path} returned ${response.status}.`);
    return response;
  };
  const signIn = async () => {
    cookie = "";
    const response = await call("/api/auth/signIn", {
      payload: { email: fixtureEmail, password: ownerPassword },
    });
    cookie = response.headers
      .getSetCookie()
      .map((header) => header.split(";")[0])
      .join("; ");
    if (!cookie) throw new Error("Probe sign-in returned no session.");
    await response.arrayBuffer();
  };
  const close = async () => {
    cookie = "";
    try {
      await runtime.dispose();
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  };

  try {
    const db = await runtime.getD1Database("DB");
    const history = await Effect.runPromise(
      readMigrationRecords(join(web, "drizzle")).pipe(
        Effect.provide(BunServices.layer),
      ),
    );
    for (const { sql } of history) {
      const statements = splitSqliteStatements(sql);
      if (statements.length)
        await db.batch(statements.map((statement) => db.prepare(statement)));
    }
    await Effect.runPromise(
      ensureOwner(db).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            OWNER_EMAIL: fixtureEmail,
            OWNER_PASSWORD: ownerPassword,
            AUTH_SECRET: bindings.AUTH_SECRET,
          }),
        ),
      ),
    );
    await signIn();
  } catch (error) {
    await close();
    throw error;
  }

  return {
    // The native client authenticates independently. Never inject the fixture
    // administrator's cookie into a request from the loopback bridge.
    async native(request: Request) {
      const path = new URL(request.url).pathname;
      const headers = new Headers(request.headers);
      headers.delete("host");
      headers.delete("content-length");
      headers.set("origin", origin);
      const worker = await runtime.getWorker();
      const response = await worker.fetch(origin + path, {
        method: request.method,
        headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        redirect: "manual",
      });
      return new Response(await response.arrayBuffer(), {
        status: response.status,
        headers: Object.fromEntries(response.headers),
      });
    },
    async createItem(item: typeof CreateVaultItem.Type) {
      const response = await call(vaultItemsPath, item, 201);
      await response.arrayBuffer();
    },
    async setup(masterPassword: string) {
      const status = Schema.decodeUnknownSync(VaultSetupStatus)(
        await (await call(vaultSetupPath)).json(),
      );
      if (status.initialized) throw new Error("Expected a fresh account.");
      await call(
        vaultSetupPath,
        await createVaultSetup(masterPassword, status.kdfSalt),
        201,
      );
    },
    async save(item: ProbeVaultItem) {
      const parsed = Schema.decodeUnknownOption(ProbeVaultItem)(item, {
        onExcessProperty: "error",
      });
      if (
        parsed._tag === "None" ||
        parsed.value.details.credentials.fido2Credentials?.length !== 1
      )
        throw new Error("Expected one encrypted passkey login.");
      // The ordinary web editor preserves passkeys but cannot create them.
      // Import accepts the complete encrypted credential and retries by digest.
      const { keyId, type, name, wrappedKey, details } = parsed.value;
      const result = await call(vaultImportPath, {
        keyId,
        ciphers: [{ type, name, key: wrappedKey, login: details.credentials }],
        folders: [],
        folderRelationships: [],
      });
      const { items, folders } = (await result.json()) as {
        items: number;
        folders: number;
      };
      if (items !== 1 || folders !== 0)
        throw new Error("Unexpected encrypted vault import result.");
    },
    async snapshot(): Promise<ProbeSnapshot> {
      return Schema.decodeUnknownSync(VaultSnapshot)(
        await (await call(vaultItemsPath)).json(),
      );
    },
    async restart() {
      await runtime.dispose();
      runtime = start();
      await signIn();
    },
    close,
  };
}
