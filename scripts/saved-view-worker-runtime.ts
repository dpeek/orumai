import { makeSourceContext, resolveSource } from "@alchemy.run/cloudflare";
import { BunServices } from "@effect/platform-bun";
import {
  Artifacts,
  createArtifactStore,
  makeScopedArtifacts,
} from "alchemy/Artifacts";
import { Effect } from "effect";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Manifest } from "./backup/snapshot.ts";

const root = resolve(import.meta.dir, "..");
export const rollbackRevision = "a7371eb7cf24958b72643dbbb38dfa2acb64c7dc";
const compatibility = {
  date: "2026-11-01",
  flags: ["global_fetch_strictly_public"],
};
const workerName = "saved-view-rehearsal";
const databaseId = "soup-rehearsal";
export const bucketBindings = [
  "FILE_UPLOADS",
  "INBOX_MESSAGES",
  "SENT_MESSAGES",
  "PROFILE_PHOTOS",
  "VAULT_FILES",
] as const satisfies readonly (keyof Manifest["objects"])[];
const r2Buckets = Object.fromEntries(
  bucketBindings.map((binding) => [binding, `soup-${binding.toLowerCase()}`]),
);
const inboxUpdates = { className: "InboxUpdates", useSQLite: true };
const ratelimits = {
  AUTH_LIMIT: { namespace_id: "1001", simple: { limit: 10, period: 60 } },
} as const;
export const bindingEvidence = {
  runtime: "Miniflare 5.20261208.1 / workerd 1.20261208.1",
  compatibility,
  host: "loopback",
  d1: { DB: databaseId },
  r2: r2Buckets,
  durableObjects: { INBOX_UPDATES: inboxUpdates },
  rateLimits: ratelimits,
  variables: ["APP_ORIGIN", "AUTH_SECRET", "MCP_OAUTH_SECRET"],
  assets: "Local 404 stub",
  outbound: "Disabled",
};

export class RehearsalError extends Error {}
export class Unavailable extends RehearsalError {}

export function command(args: string[], cwd = root) {
  const result = Bun.spawnSync(args, { cwd, stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new RehearsalError(
      `${args[0]} exited with status ${result.exitCode}.`,
    );
  return result.stdout.toString().trim();
}

export const commit = (ref: string) =>
  command([
    "git",
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);

export async function buildWorker(directory: string, revision: string) {
  await mkdir(directory);
  const archive = join(directory, "source.tar");
  command(["git", "archive", "--output", archive, revision]);
  command(["tar", "-xf", archive], directory);
  command(
    [process.execPath, "--no-env-file", "install", "--frozen-lockfile"],
    directory,
  );

  const props = {
    main: join(directory, "apps/web/src/server/cloudflare-worker.ts"),
    isExternal: true,
  };
  const context = makeSourceContext({
    id: workerName,
    fqn: workerName,
    workerName,
    props,
    compatibility,
    stack: { name: "OneApp", stage: "rehearsal" },
  });
  const bundle = await Effect.runPromise(
    Effect.gen(function* () {
      const source = yield* resolveSource(props);
      return (yield* source.build(context)).bundle;
    }).pipe(
      Effect.provideService(
        Artifacts,
        makeScopedArtifacts(createArtifactStore(), workerName),
      ),
      Effect.provide(BunServices.layer),
      Effect.scoped,
    ),
  );
  if (!bundle) throw new RehearsalError("Worker bundle missing.");
  // Hash the exact modules sent to workerd. Source maps contain checkout paths.
  const files = bundle.files.filter((file) => !file.path.endsWith(".map"));
  const hash = createHash("sha256")
    .update(
      JSON.stringify(
        files.map(({ path, content }) => [
          path,
          createHash("sha256").update(content).digest("hex"),
        ]),
      ),
    )
    .digest("hex");
  return { files, hash };
}

type Bundle = Awaited<ReturnType<typeof buildWorker>>;

export async function withWorker<T>(
  storage: string,
  settings: {
    APP_ORIGIN: string;
    AUTH_SECRET: string;
    MCP_OAUTH_SECRET: string;
  },
  bundle: Bundle,
  run: (worker: Miniflare) => Promise<T>,
) {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: Number(new URL(settings.APP_ORIGIN).port),
      logRequests: false,
      cf: false,
      handleStructuredLogs: () => {},
      outboundService: () => new Response(null, { status: 503 }),
      telemetry: { enabled: false },
      resourcePersistencePath: storage,
      name: workerName,
      compatibilityDate: compatibility.date,
      compatibilityFlags: compatibility.flags,
      modules: bundle.files.map((file) => ({
        path: file.path,
        type: file.path.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
        contents:
          typeof file.content === "string"
            ? file.content
            : new Uint8Array(file.content),
      })),
      bindings: settings,
      d1Databases: { DB: databaseId },
      r2Buckets,
      durableObjects: { INBOX_UPDATES: inboxUpdates },
      ratelimits,
      serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
    }),
  );
  try {
    await worker.ready.catch(() => {
      throw new Unavailable(
        "Could not start the Worker with isolated bindings.",
      );
    });
    return await run(worker);
  } finally {
    await worker.dispose();
  }
}
