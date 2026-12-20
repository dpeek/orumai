import type { RateLimit, SendEmail } from "@cloudflare/workers-types";
import { expect, vi } from "@effect/vitest";
import type { Database } from "bun:sqlite";
import { ConfigProvider, Effect } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { invitationsPath } from "../account-invitation-contract.ts";
import calendarFeedWorker from "./calendar-feed-worker.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { ensureDefaultMailbox, mailDatabase } from "./mailbox.ts";
import { ensureOwner } from "./provision-owner.ts";
import worker from "./worker.ts";
import type { WorkspaceActor } from "./workspace-access.ts";

export const email = "owner@example.net";
export const password = "p".repeat(43);

export const expectD1ReadDepth = async (
  sqlite: Database,
  prepareCalls: readonly [string][],
) => {
  const directory = await mkdtemp(join(tmpdir(), "d1-read-depth-"));
  try {
    const path = join(directory, "fixture.sqlite");
    await Bun.write(path, sqlite.serialize());
    expect(prepareCalls.length).toBeGreaterThan(0);
    const plans = prepareCalls.map(([sql]) => `EXPLAIN QUERY PLAN ${sql};`);
    const result = Bun.spawnSync(
      ["sqlite3", "-batch", "-bail", "-readonly", "-init", "/dev/null", path],
      {
        // SQLite applies expression limits when it prepares each statement.
        stdin: new TextEncoder().encode(
          `.limit expr_depth 100\n${plans.join("\n")}\n`,
        ),
      },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

export const workspaceActorFixture = (sqlite: Database, accountId: string) => {
  const actor = sqlite
    .query<WorkspaceActor, [string]>(
      `SELECT subject_id AS accountId, session_id AS sessionId,
              security_revision AS securityRevision
       FROM oneapp_auth_sessions WHERE subject_id = ?
       ORDER BY issued_at DESC, session_id LIMIT 1`,
    )
    .get(accountId);
  if (!actor) throw new Error("Sign in the workspace fixture account first.");
  return actor;
};

type FixtureBindings = Partial<
  Pick<
    WorkerEnv,
    | "APP_ORIGIN"
    | "EMAIL_FROM"
    | "INBOX_MESSAGES"
    | "INBOX_UPDATES"
    | "INBOX_EMAIL_FROM"
    | "SENT_MESSAGES"
    | "PROFILE_PHOTOS"
    | "FILE_UPLOADS"
    | "PUSH_PUBLIC_KEY"
    | "PUSH_PRIVATE_KEY"
    | "PUSH_SUBJECT"
  >
> & {
  INBOX_SEND?: SendEmail;
  INBOX_SENDING_DOMAINS?: readonly string[];
  INBOX_SEND_LIMIT?: RateLimit;
  receivingAddresses?: readonly string[];
};

export const setupWorker = async (
  sqlite: Database,
  inbox?: FixtureBindings,
  stopBefore?:
    | "mailbox_assignments"
    | "workspaces"
    | "workspace_tasks"
    | "personal_views"
    | "initial_workspace_sharing"
    | "private_mail_relations",
) => {
  const migrationRoot = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(migrationRoot),
  ).sort();
  const upgrade = stopBefore
    ? migrations.findIndex((file) =>
        file.endsWith(`_${stopBefore}/migration.sql`),
      )
    : migrations.length;
  if (upgrade < 0) throw new Error(`Missing migration: ${stopBefore}`);
  const migrate = async (files: string[]) => {
    for (const entry of files)
      sqlite.exec(await Bun.file(migrationRoot + entry).text());
  };
  await migrate(migrations.slice(0, upgrade));
  return {
    ...(await connectWorkerFixture(sqlite, inbox)),
    applyRemainingMigrations: () => migrate(migrations.slice(upgrade)),
  };
};

export const connectWorkerFixture = async (
  sqlite: Database,
  inbox?: FixtureBindings,
) => {
  sqlite.exec("PRAGMA foreign_keys = ON");
  let emailAvailable = true;
  const messages: { from: string; to: string; text: string }[] = [];
  const deliveries: Promise<unknown>[] = [];
  let dropStoredFileResponse = false;
  const objects = new Map<
    string,
    { bytes: Uint8Array<ArrayBuffer>; customMetadata: { sha256: string } }
  >();
  const { receivingAddresses = [], ...bindings } = inbox ?? {};
  const env = {
    CALENDAR_FEEDS: calendarFeedWorker,
    INBOX_MESSAGES: { list: async () => ({ objects: [], truncated: false }) },
    SENT_MESSAGES: { list: async () => ({ objects: [], truncated: false }) },
    VAULT_FILES: {
      put: async (
        id: string,
        bytes: Uint8Array<ArrayBuffer>,
        options: { customMetadata: { sha256: string } },
      ) => {
        if (objects.has(id)) return null;
        const object = {
          bytes: bytes.slice(),
          customMetadata: options.customMetadata,
        };
        objects.set(id, object);
        if (dropStoredFileResponse) {
          dropStoredFileResponse = false;
          throw new Error("Fixture lost response after storing object");
        }
        return object;
      },
      head: async (id: string) => objects.get(id) ?? null,
      get: async (id: string) => {
        const object = objects.get(id);
        return object
          ? { size: object.bytes.length, body: new Response(object.bytes).body }
          : null;
      },
      delete: async (ids: string | string[]) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) objects.delete(id);
      },
    },
    DB: testD1Database(sqlite),
    APP_ORIGIN: "https://oneapp.example",
    AUTH_SECRET: "x".repeat(43),
    MCP_OAUTH_SECRET: "y".repeat(43),
    AUTH_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_EMAIL_LIMIT: { limit: async () => ({ success: true }) },
    CLI_LOGIN_LIMIT: { limit: async () => ({ success: true }) },
    EMAIL_FROM: "accounts@oneapp.example",
    ASSETS: {
      fetch: async (request: Request) =>
        new Response(new URL(request.url).pathname),
    },
    ACCOUNT_EMAIL: {
      send: async (message: { from: string; to: string; text: string }) => {
        if (!emailAvailable) throw new Error("Email unavailable");
        messages.push(message);
      },
    },
    ...bindings,
  } as unknown as WorkerEnv;
  const provision = (config: Record<string, string>) =>
    Effect.runPromise(
      ensureOwner(env.DB).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord(config),
        ),
      ),
    );
  await provision({
    OWNER_EMAIL: email,
    OWNER_PASSWORD: password,
    AUTH_SECRET: env.AUTH_SECRET,
  });

  const requestOrigin = env.APP_ORIGIN;
  const request = (path: string | URL, init: RequestInit) =>
    worker.fetch(new Request(new URL(path, requestOrigin), init), env, {
      waitUntil: (work) => deliveries.push(work),
    });
  const call = (
    path: string | URL,
    body?: object,
    cookie?: string,
    origin = new URL(path, requestOrigin).origin,
  ) =>
    request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        origin,
        ...(cookie ? { cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const signIn = (candidate: string, address = email) =>
    call("/api/auth/signIn", {
      payload: { email: address, password: candidate },
    });
  const cookies = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((header) => header.split(";")[0])
      .join("; ");

  await ensureDefaultMailbox(env.DB, env.INBOX_EMAIL_FROM);
  for (const [index, address] of receivingAddresses.entries()) {
    const id = index === 0 ? "personal" : `test-receiving-${index}`;
    if (index !== 0) {
      sqlite
        .query(
          "INSERT INTO mailboxes (id, owner_account_id, name) VALUES (?, 'owner', ?)",
        )
        .run(id, address);
      sqlite
        .query("INSERT INTO mailbox_grants VALUES ('owner', ?, 1, 0, 1)")
        .run(id);
    }
    sqlite
      .query(
        "INSERT INTO mail_inbound_routes (address, mailbox_id) VALUES (?, ?)",
      )
      .run(address, id);
  }
  return {
    env,
    origin: requestOrigin,
    call,
    db: mailDatabase(env.DB, "personal"),
    request,
    objects,
    finishWork: () => Promise.all(deliveries),
    loseStoredFileResponse: () => {
      dropStoredFileResponse = true;
    },
    signIn,
    cookies,
    messages,
    from: env.EMAIL_FROM,
    provision,
    awaitDeliveries: () => Promise.all(deliveries.splice(0)),
    setEmailAvailable: (available: boolean) => {
      emailAvailable = available;
    },
  };
};

export const pilotEmail = "pilot@example.net";
export const pilotPassword = "example pilot private passphrase";

export const invitePilot = async (
  fixture: Awaited<ReturnType<typeof setupWorker>> & { session: string },
  address = pilotEmail,
) => {
  const response = await fixture.call(
    invitationsPath,
    { email: address },
    fixture.session,
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    accountId: string;
    expiresAt: number;
  };
  expect(body).not.toHaveProperty("link");
  const message = fixture.messages.at(-1);
  expect(message).toMatchObject({ from: fixture.from, to: address });
  const link = new URL(message!.text.match(/https:\/\/\S+/u)![0]);
  expect(link.origin).toBe(fixture.origin);
  expect(link.pathname).toBe("/accept-invitation");
  expect((await fixture.request(link, {})).status).toBe(200);
  return { ...body, secret: link.hash.slice(1) };
};

export const screenPilotPasswords = () => {
  const screening = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.redirect !== "manual")
      throw new TypeError("Unsupported redirect mode for the Worker");
    return new Response("");
  });
  vi.stubGlobal("fetch", screening);
  return screening;
};
