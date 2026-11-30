import type { RateLimit, SendEmail } from "@cloudflare/workers-types";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { ConfigProvider, Effect } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { ensureDefaultMailbox, mailDatabase } from "./mailbox.ts";
import { ensureOwner } from "./provision-owner.ts";
import worker from "./worker.ts";

export const email = "owner@example.net";
export const password = "p".repeat(43);

export const setupWorker = async (
  sqlite: Database,
  inbox?: Partial<
    Pick<
      WorkerEnv,
      | "APP_ORIGIN"
      | "APP_ALIAS_ORIGIN"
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
    INBOX_SEND_LIMIT?: RateLimit;
    receivingAddresses?: readonly string[];
  },
  requestOrigin = inbox?.APP_ORIGIN ?? "https://oneapp.example",
) => {
  const migrationRoot = new URL("../../drizzle/", import.meta.url).pathname;
  for (const entry of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(migrationRoot),
  ).sort()) {
    sqlite.exec(await Bun.file(migrationRoot + entry).text());
  }

  sqlite.exec("PRAGMA foreign_keys = ON");
  const totalChanges = sqlite.query<{ changes: number }, []>(
    "SELECT total_changes() AS changes",
  );
  const bind = (sql: string, params: SQLQueryBindings[]) => {
    const execute = () => {
      const before = totalChanges.get()!.changes;
      const results = sqlite.query(sql).all(...params);
      return {
        results,
        meta: { changes: totalChanges.get()!.changes - before },
      };
    };
    return {
      execute,
      all: async () => execute(),
      run: async () => execute(),
      first: async (column?: string) => {
        const row = sqlite
          .query<Record<string, unknown>, SQLQueryBindings[]>(sql)
          .get(...params);
        return column === undefined ? row : (row?.[column] ?? null);
      },
      raw: async () => sqlite.query(sql).values(...params),
    };
  };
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
    INBOX_MESSAGES: {},
    SENT_MESSAGES: {},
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
    DB: {
      prepare: (sql: string) => ({
        ...bind(sql, []),
        bind: (...params: SQLQueryBindings[]) => bind(sql, params),
      }),
      batch: async (statements: ReturnType<typeof bind>[]) =>
        sqlite.transaction(() =>
          statements.map((statement) => statement.execute()),
        )(),
    },
    APP_ORIGIN: "https://oneapp.example",
    AUTH_SECRET: "x".repeat(43),
    MCP_OAUTH_SECRET: "y".repeat(43),
    AUTH_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_EMAIL_LIMIT: { limit: async () => ({ success: true }) },
    CLI_LOGIN_LIMIT: { limit: async () => ({ success: true }) },
    EMAIL_FROM: "accounts@oneapp.example",
    ASSETS: { fetch: async () => new Response("<html></html>") },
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
  for (const address of receivingAddresses)
    sqlite
      .query(
        "INSERT INTO mail_inbound_routes (address, mailbox_id) VALUES (?, 'personal')",
      )
      .run(address);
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
