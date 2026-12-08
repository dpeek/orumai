import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { createECDH, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { generateVAPIDKeys } from "web-push";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { calendarEventPath, defaultCalendarId } from "../calendar-contract.ts";
import { mailMessagePage } from "../inbox-contract.ts";
import { deliverCalendarPush } from "./calendar-push.ts";
import { ensureDefaultCalendar, importCalendar } from "./calendar.ts";
import {
  deleteCalendarEvent,
  readCalendarImport,
  writeCalendarEvent,
} from "./calendar-ical.ts";
import { ensureDefaultMailbox, mailDatabase } from "./mailbox.ts";
import { indexMail, type IndexedMail } from "./mail-index.ts";
import { deliverMailPush, type PushEnv } from "./push-delivery.ts";
import { recoverIncomingMail } from "./inbox.ts";

const ece = createRequire(import.meta.resolve("web-push"))("http_ece") as {
  decrypt(
    data: Buffer,
    parameters: {
      version: string;
      privateKey: ReturnType<typeof createECDH>;
      authSecret: Buffer;
    },
  ): Buffer;
};
const now = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());
const id = "0-0000000000001-00000000-0000-4000-8000-000000000001.eml";
const mail: IndexedMail = {
  id,
  folder: "inbox",
  timestamp: now,
  from: "sender@example.com",
  to: "mail@example.com",
  subject: "Private subject",
  unread: true,
  messageIds: [],
  notifyIncoming: true,
};

const setup = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  for (const file of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort())
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec("PRAGMA foreign_keys = ON");
  let failBatch = false;
  const statement = (sql: string, values: SQLQueryBindings[] = []) => ({
    bind: (...values: SQLQueryBindings[]) => statement(sql, values),
    execute: () => {
      const results = sqlite.query(sql).all(...values);
      const { changes } = sqlite.query("SELECT changes() AS changes").get() as {
        changes: number;
      };
      return { results, meta: { changes } };
    },
    run: async () => ({ results: sqlite.query(sql).all(...values) }),
    first: async (column?: string) => {
      const row = sqlite.query(sql).get(...values) as Record<
        string,
        unknown
      > | null;
      return column ? (row?.[column] ?? null) : row;
    },
    all: async () => ({ results: sqlite.query(sql).all(...values) }),
  });
  const db = mailDatabase(
    {
      prepare: statement,
      batch: async (statements: ReturnType<typeof statement>[]) =>
        sqlite.transaction(() => {
          const results = statements.map((statement) => statement.execute());
          if (failBatch) {
            failBatch = false;
            throw new Error("Simulated D1 failure");
          }
          return results;
        })(),
    } as unknown as D1Database,
    "personal",
  );
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1')",
  );
  await ensureDefaultMailbox(db);
  await ensureDefaultCalendar(db, "owner");
  sqlite
    .query(
      `INSERT INTO oneapp_auth_sessions (session_id, subject_id, digest, security_revision, issued_at, expires_at, absolute_expires_at, record)
    VALUES ('session', 'owner', 'digest', '1', ?, ?, ?, '{}')`,
    )
    .run(now - 1000, now + 86_400_000, now + 86_400_000);
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  const auth = randomBytes(16);
  const subscribe = (
    id = "device",
    created = now - 1000,
    account = "owner",
    mailbox: string | null = "personal",
    session = "session",
  ) =>
    sqlite
      .query(
        `INSERT INTO push_subscriptions
    (id, account_id, mailbox_id, session_id, security_revision, endpoint, p256dh, auth, created_at)
    VALUES (?, ?, ?, ?, '1', ?, ?, ?, ?)`,
      )
      .run(
        id,
        account,
        mailbox,
        session,
        `https://web.push.apple.com/${id}`,
        receiver.getPublicKey().toString("base64url"),
        auth.toString("base64url"),
        created,
      );
  subscribe();
  const vapid = generateVAPIDKeys();
  const env: PushEnv = {
    DB: db,
    PUSH_PUBLIC_KEY: vapid.publicKey,
    PUSH_PRIVATE_KEY: vapid.privateKey,
    PUSH_SUBJECT: "mailto:mail@example.com",
  };
  const queued = () =>
    sqlite.query("SELECT * FROM mail_push_outbox").all() as {
      attempts: number;
      completed_at: number | null;
      next_attempt_at: number;
      subscription_id: string;
    }[];
  return {
    db,
    env,
    subscribe,
    queued,
    receiver,
    auth,
    fail: () => {
      failBatch = true;
    },
  };
};

it("atomically indexes and enqueues once per subscribed device, without replaying imports or old mail", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  store.subscribe("second");
  store.subscribe("later", now + 1000);
  store.fail();
  await expect(indexMail(store.db, mail)).rejects.toThrow("D1 failure");
  expect(store.queued()).toHaveLength(0);
  expect(sqlite.query("SELECT id FROM mail_index_messages").all()).toHaveLength(
    0,
  );
  await indexMail(store.db, mail);
  await indexMail(store.db, mail);
  expect(store.queued()).toHaveLength(2);
  await indexMail(store.db, {
    ...mail,
    id: "import",
    notifyIncoming: undefined,
  });
  await indexMail(store.db, {
    ...mail,
    id: "old",
    timestamp: now - 2 * 86_400_000,
  });
  await indexMail(store.db, { ...mail, id: "sent", folder: "sent" });
  expect(store.queued()).toHaveLength(2);
});

it("recovers the live-mail marker from R2 after failed indexing, without alerting for historical mail", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  store.fail();
  await expect(indexMail(store.db, mail)).rejects.toThrow();
  sqlite.exec(
    "INSERT INTO mail_index_scans (mailbox_id, folder, cursor, scanned_at, ready) VALUES ('personal', 'inbox:list-mail', 'historical-import-cursor', 1, 1)",
  );
  const bytes = new TextEncoder().encode(
    "From: sender@example.com\r\nTo: mail@example.com\r\nSubject: Private subject\r\n\r\nBody",
  );
  const object = {
    key: id,
    uploaded: new Date(now),
    size: bytes.length,
    customMetadata: {
      initialUnread: "1",
      notifyIncoming: "1",
      envelopeFrom: mail.from,
      envelopeTo: mail.to,
      subject: mail.subject,
    },
  };
  const inbox = {
    list: async (options: { prefix?: string; cursor?: string }) => {
      expect(options.prefix).toBe("0-");
      expect(options.cursor).toBeUndefined();
      return { objects: [object], truncated: false };
    },
    get: async () => ({
      ...object,
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.buffer,
    }),
  } as unknown as R2Bucket;
  await recoverIncomingMail({
    DB: store.db,
    INBOX_MESSAGES: inbox,
    SENT_MESSAGES: {
      list: async () => ({ objects: [], truncated: false }),
    } as unknown as R2Bucket,
    mailboxAddresses: [],
  } as unknown as Parameters<typeof recoverIncomingMail>[0]);
  expect(store.queued()).toHaveLength(1);
  await recoverIncomingMail({
    DB: store.db,
    INBOX_MESSAGES: inbox,
    SENT_MESSAGES: {
      list: async () => ({ objects: [], truncated: false }),
    } as unknown as R2Bucket,
    mailboxAddresses: [],
  } as unknown as Parameters<typeof recoverIncomingMail>[0]);
  expect(store.queued()).toHaveLength(1);
});

it("sends an encrypted privacy-preserving alert with the real message route, then never resends a completed job", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await indexMail(store.db, mail);
  const send = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toMatch(/^vapid /);
    expect(headers.get("content-encoding")).toBe("aes128gcm");
    expect(init?.redirect).toBe("manual");
    const payload = JSON.parse(
      ece
        .decrypt(Buffer.from(init!.body as Uint8Array), {
          version: "aes128gcm",
          privateKey: store.receiver,
          authSecret: store.auth,
        })
        .toString(),
    );
    expect(payload.url).toBe(mailMessagePage("all", id));
    expect(payload.title).toBe("New mail");
    expect(JSON.stringify(payload)).not.toContain(mail.subject);
    expect(JSON.stringify(payload)).not.toContain(mail.from);
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  await deliverMailPush(store.env, send, now + 1000);
  expect(store.queued()[0]?.completed_at).toBe(now + 1000);
  await deliverMailPush(store.env, send, now + 2000);
  expect(send).toHaveBeenCalledTimes(1);
});

it("retries transient failures, respects Retry-After, and removes expired subscriptions", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await indexMail(store.db, mail);
  const send = vi.fn(
    async () =>
      new Response(null, { status: 503, headers: { "retry-after": "120" } }),
  ) as unknown as typeof fetch;
  await deliverMailPush(store.env, send, now + 1000);
  expect(store.queued()[0]).toMatchObject({
    attempts: 1,
    completed_at: null,
    next_attempt_at: now + 121_000,
  });
  await deliverMailPush(store.env, send, now + 61_000);
  expect(send).toHaveBeenCalledTimes(1);
  await deliverMailPush(
    store.env,
    async () => new Response(null, { status: 410 }),
    now + 121_000,
  );
  expect(store.queued()).toHaveLength(0);
  expect(sqlite.query("SELECT id FROM push_subscriptions").all()).toHaveLength(
    0,
  );
});

it("leases jobs across overlapping deliveries and recovers abandoned leases", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await indexMail(store.db, mail);
  const send = vi.fn(async () => {
    await deliverMailPush(
      store.env,
      async () => {
        throw new Error("Lease was not respected");
      },
      now + 1000,
    );
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  await Promise.all([
    deliverMailPush(store.env, send, now + 1000),
    deliverMailPush(store.env, send, now + 1000),
  ]);
  expect(send).toHaveBeenCalledTimes(1);
  sqlite
    .query(
      "UPDATE mail_push_outbox SET completed_at = NULL, lease = 'crashed', next_attempt_at = ?",
    )
    .run(now + 60_000);
  await deliverMailPush(store.env, send, now + 60_000);
  expect(send).toHaveBeenCalledTimes(2);
});

it("does not follow push service redirects or mark them delivered", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await indexMail(store.db, mail);
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.redirect).toBe("manual");
    return new Response(null, {
      status: 307,
      headers: { location: "https://untrusted.example/push" },
    });
  });
  await deliverMailPush(store.env, send, now + 1000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.queued()[0]).toMatchObject({
    completed_at: null,
    next_attempt_at: now + 61_000,
  });
});

it("logs useful delivery errors without exposing endpoints or signing keys", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await indexMail(store.db, mail);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await deliverMailPush(
      store.env,
      async (endpoint) => {
        throw new Error(
          `Network failed for ${endpoint} with ${store.env.PUSH_PRIVATE_KEY}`,
        );
      },
      now + 1000,
    );
    expect(warn).toHaveBeenCalledWith("Mail push delivery unavailable", {
      attempt: 1,
      stage: "send",
      reason: "Network failed for [redacted] with [redacted]",
    });
    expect(store.queued()[0]?.completed_at).toBeNull();
  } finally {
    warn.mockRestore();
  }
});

it.each(["logout", "password-change", "expired", "read", "deleted"])(
  "suppresses pending alerts after %s",
  async (change) => {
    using sqlite = new Database(":memory:");
    const store = await setup(sqlite);
    await indexMail(store.db, mail);
    if (change === "logout") sqlite.exec("DELETE FROM oneapp_auth_sessions");
    if (change === "password-change")
      sqlite.exec("UPDATE accounts SET security_revision = '2'");
    if (change === "expired")
      sqlite.exec("UPDATE oneapp_auth_sessions SET expires_at = 0");
    if (change === "read")
      sqlite.exec("UPDATE mail_index_messages SET unread = 0");
    if (change === "deleted")
      sqlite.exec("UPDATE mail_index_messages SET deleted = 1");
    const send = vi.fn(
      async () => new Response(null, { status: 201 }),
    ) as unknown as typeof fetch;
    await deliverMailPush(store.env, send, now + 1000);
    expect(send).not.toHaveBeenCalled();
  },
);

it("suppresses queued and future mail pushes when the owner revokes their grant", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  sqlite.exec(`
    INSERT INTO mailboxes VALUES ('work', 'owner', 'Work');
    INSERT INTO mail_inbound_routes VALUES ('work@orumai.app', 'work');
    INSERT INTO mailbox_grants VALUES ('owner', 'work', 1, 0, 0);
  `);
  const work = mailDatabase(store.env.DB, "work");
  await indexMail(work, mail);
  expect(store.queued()).toHaveLength(1);

  sqlite.exec(
    "DELETE FROM mailbox_grants WHERE account_id = 'owner' AND mailbox_id = 'work'",
  );
  await indexMail(work, {
    ...mail,
    id: "0-0000000000001-00000000-0000-4000-8000-000000000002.eml",
  });
  expect(store.queued()).toHaveLength(1);
  const send = vi.fn(async () => new Response(null, { status: 201 }));
  await deliverMailPush(store.env, send, now + 1000);
  expect(send).not.toHaveBeenCalled();
  expect(store.queued()[0]?.completed_at).toBe(now + 1000);
});

it("replays an import without overwriting an edit or restoring a deleted event", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  const parsed = readCalendarImport(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:unchanged",
      "DTSTART:20261124T090000Z",
      "SUMMARY:Original",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:deleted",
      "DTSTART:20261124T100000Z",
      "SUMMARY:Removed",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  );
  expect(
    await importCalendar(store.db, "owner", defaultCalendarId, parsed, false),
  ).toMatchObject({
    available: 2,
    imported: 0,
  });
  expect(
    await importCalendar(store.db, "owner", defaultCalendarId, parsed, true),
  ).toMatchObject({
    imported: 2,
  });
  sqlite.exec(
    "UPDATE calendar_events SET ics = 'edited' WHERE uid = 'unchanged'",
  );
  sqlite.exec(
    "UPDATE calendar_events SET ics = '', deleted = 1 WHERE uid = 'deleted'",
  );
  expect(
    await importCalendar(store.db, "owner", defaultCalendarId, parsed, true),
  ).toMatchObject({
    imported: 0,
    existing: 2,
  });
  expect(
    sqlite
      .query("SELECT uid, deleted, ics FROM calendar_events ORDER BY uid")
      .all(),
  ).toEqual([
    { uid: "deleted", deleted: 1, ics: "" },
    { uid: "unchanged", deleted: 0, ics: "edited" },
  ]);
});

const calendarEventId = "00000000-0000-4000-8000-000000000001";
const scheduleCalendarEvent = (
  sqlite: Database,
  remindAt: number,
  account = "owner",
  eventId = calendarEventId,
) =>
  sqlite
    .query(
      `INSERT INTO calendar_events (id, account_id, calendar_id, uid, ics, revision, remind_at, reminder_ends_at)
     VALUES (?, ?, ?, ?, 'Confidential event', 'rev', ?, ?)`,
    )
    .run(
      eventId,
      account,
      defaultCalendarId,
      eventId,
      remindAt,
      remindAt + 10 * 60_000,
    );

const addCalendarAccount = async (
  sqlite: Database,
  db: D1Database,
  account: string,
) => {
  sqlite
    .query(
      "INSERT INTO accounts (id, active, security_revision) VALUES (?, 1, '1')",
    )
    .run(account);
  await ensureDefaultCalendar(db, account);
  sqlite
    .query(
      `INSERT INTO oneapp_auth_sessions
    (session_id, subject_id, digest, security_revision, issued_at, expires_at, absolute_expires_at, record)
    VALUES (?, ?, ?, '1', ?, ?, ?, '{}')`,
    )
    .run(
      account,
      account,
      account,
      now - 1000,
      now + 86_400_000,
      now + 86_400_000,
    );
};

it("keeps Calendar-only devices live and isolates reminders and Mail by account and binding", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await addCalendarAccount(sqlite, store.db, "first");
  await addCalendarAccount(sqlite, store.db, "second");
  store.subscribe("first-device", now - 1000, "first", null, "first");
  store.subscribe("second-device", now - 1000, "second", null, "second");
  sqlite.exec(
    "INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('pilot-mail', 'first', 'Pilot'), ('other-mail', 'owner', 'Other')",
  );
  store.subscribe("wrong-mailbox", now - 1000, "owner", "pilot-mail");
  store.subscribe("other-mailbox", now - 1000, "owner", "other-mail");

  await indexMail(store.db, mail);
  await indexMail(mailDatabase(store.db, "pilot-mail"), mail);
  expect(store.queued().map((job) => job.subscription_id)).toEqual(["device"]);
  sqlite
    .query(
      `INSERT INTO mail_push_outbox
    (mailbox_id, message_id, subscription_id, created_at, next_attempt_at)
    VALUES ('pilot-mail', ?, 'first-device', ?, ?), ('personal', ?, 'wrong-mailbox', ?, ?),
      ('personal', ?, 'other-mailbox', ?, ?)`,
    )
    .run(id, now, now, id, now, now, id, now, now);
  const send = vi.fn(
    async (_url: string) => new Response(null, { status: 201 }),
  );
  await deliverMailPush(store.env, send, now);
  expect(send.mock.calls).toEqual([
    ["https://web.push.apple.com/device", expect.anything()],
  ]);

  scheduleCalendarEvent(sqlite, now, "first");
  sqlite
    .query(
      `INSERT INTO calendar_push_outbox
    (event_id, subscription_id, remind_at, expires_at, next_attempt_at)
    VALUES (?, 'second-device', ?, ?, ?)`,
    )
    .run(calendarEventId, now, now + 60_000, now);
  send.mockClear();
  await deliverCalendarPush(store.env, send, now);
  expect(send.mock.calls).toEqual([
    ["https://web.push.apple.com/first-device", expect.anything()],
  ]);
  expect(
    sqlite.query("SELECT subscription_id FROM calendar_push_outbox").all(),
  ).toEqual([{ subscription_id: "first-device" }]);
});

it.each([
  [
    "revoked session",
    "DELETE FROM oneapp_auth_sessions WHERE session_id = 'first'",
  ],
  [
    "changed security revision",
    "UPDATE accounts SET security_revision = '2' WHERE id = 'first'",
  ],
  [
    "idle expiry",
    "UPDATE oneapp_auth_sessions SET expires_at = 0 WHERE session_id = 'first'",
  ],
  [
    "absolute expiry",
    "UPDATE oneapp_auth_sessions SET absolute_expires_at = 0 WHERE session_id = 'first'",
  ],
] as const)(
  "suppresses both new and pending Calendar reminders after %s",
  async (_change, revoke) => {
    using sqlite = new Database(":memory:");
    const store = await setup(sqlite);
    await addCalendarAccount(sqlite, store.db, "first");
    store.subscribe("first-device", now - 1000, "first", null, "first");
    scheduleCalendarEvent(sqlite, now, "first");
    scheduleCalendarEvent(sqlite, now, "first", crypto.randomUUID());
    sqlite
      .query(
        `INSERT INTO calendar_push_outbox
    (event_id, subscription_id, remind_at, expires_at, next_attempt_at)
    VALUES (?, 'first-device', ?, ?, ?)`,
      )
      .run(calendarEventId, now, now + 60_000, now);
    sqlite.exec(revoke);

    const send = vi.fn(async () => new Response(null, { status: 201 }));
    await deliverCalendarPush(store.env, send, now);
    expect(send).not.toHaveBeenCalled();
    expect(
      sqlite.query("SELECT subscription_id FROM calendar_push_outbox").all(),
    ).toEqual([]);
  },
);

it("delivers private calendar reminders when due and once per device", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  store.subscribe("second");
  scheduleCalendarEvent(sqlite, now + 60_000);
  const send = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 201 }),
  );
  await deliverCalendarPush(store.env, send, now);
  expect(send).not.toHaveBeenCalled();
  await Promise.all([
    deliverCalendarPush(store.env, send, now + 60_000),
    deliverCalendarPush(store.env, send, now + 60_000),
  ]);
  await deliverCalendarPush(store.env, send, now + 120_000);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, init] of send.mock.calls) {
    const payload = ece.decrypt(Buffer.from(init.body as Uint8Array), {
      version: "aes128gcm",
      privateKey: store.receiver,
      authSecret: store.auth,
    });
    expect(JSON.parse(payload.toString())).toEqual({
      type: "calendar",
      tag: `calendar:${calendarEventId}:${now + 60_000}`,
      url: calendarEventPath(calendarEventId),
    });
  }
});

it("retries a reminder and suppresses it after the event is rescheduled or the session is revoked", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  scheduleCalendarEvent(sqlite, now);
  const send = vi.fn(
    async () =>
      new Response(null, {
        status: 429,
        headers: { "retry-after": "120" },
      }),
  );
  await deliverCalendarPush(store.env, send, now);
  await deliverCalendarPush(store.env, send, now + 60_000);
  expect(send).toHaveBeenCalledTimes(1);
  sqlite
    .query(
      "UPDATE calendar_events SET remind_at = ?, reminder_ends_at = ? WHERE id = ?",
    )
    .run(now + 180_000, now + 780_000, calendarEventId);
  await deliverCalendarPush(store.env, send, now + 120_000);
  expect(send).toHaveBeenCalledTimes(1);
  sqlite.exec(
    "UPDATE accounts SET security_revision = 'revoked' WHERE id = 'owner'",
  );
  await deliverCalendarPush(store.env, send, now + 180_000);
  expect(send).toHaveBeenCalledTimes(1);
});

const seriesDraft = {
  title: "Confidential planning",
  location: "Private room",
  description: "",
  start: "2026-09-28T09:00",
  end: "2026-09-28T10:00",
  allDay: false,
  reminder: true,
  timeZone: "Australia/Sydney",
};
const seriesRepeat = { frequency: "weekly", until: "2026-10-12" } as const;
const firstSlot = "2026-09-27T23:00:00Z";
const secondSlot = "2026-10-04T22:00:00Z";
const excludedSlot = "2026-10-11T22:00:00Z";
const lead = 10 * 60_000;
const seriesDue = Date.parse(firstSlot) - lead;
const createSeries = (sqlite: Database, account = "owner") => {
  const { ics } = writeCalendarEvent(seriesDraft, "series", undefined, {
    repeat: seriesRepeat,
  })!;
  sqlite
    .query(
      `INSERT INTO calendar_events (id, account_id, calendar_id, uid, ics, revision, series_reminder, series_remind_at)
     VALUES (?, ?, 'default', 'series', ?, 'rev', 1, ?)`,
    )
    .run(calendarEventId, account, ics, seriesDue);
  return ics;
};

it("delivers consecutive series occurrences across DST with a moved slot, exclusion, retries and two invited-account devices", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  await addCalendarAccount(sqlite, store.db, "invited");
  store.subscribe("invited-a", seriesDue - 1000, "invited", null, "invited");
  store.subscribe("invited-b", seriesDue - 1000, "invited", null, "invited");
  let ics = createSeries(sqlite, "invited");
  ics = writeCalendarEvent(
    {
      ...seriesDraft,
      start: "2026-10-06T09:30",
      end: "2026-10-06T10:00",
      reminder: false,
    },
    "series",
    ics,
    { occurrence: secondSlot, seriesReminder: true },
  )!.ics;
  ics = deleteCalendarEvent(ics, excludedSlot)!.ics!;
  sqlite
    .query("UPDATE calendar_events SET ics = ? WHERE id = ?")
    .run(ics, calendarEventId);
  const send = vi
    .fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 201 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  const tick = (time: number) => deliverCalendarPush(store.env, send, time);
  const payload = (request: RequestInit) =>
    JSON.parse(
      ece
        .decrypt(Buffer.from(request.body as Uint8Array), {
          version: "aes128gcm",
          privateKey: store.receiver,
          authSecret: store.auth,
        })
        .toString(),
    );
  const expected = (key: string) => ({
    type: "calendar",
    tag: `calendar:${calendarEventId}:${key}`,
    url: calendarEventPath(calendarEventId, key),
  });
  await tick(seriesDue - 1);
  expect(send).not.toHaveBeenCalled();
  await Promise.all([tick(seriesDue), tick(seriesDue)]);
  expect(send).toHaveBeenCalledTimes(2);
  await tick(seriesDue + 60_000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls[2]![0]).toBe(send.mock.calls[0]![0]);
  for (const [, request] of send.mock.calls)
    expect(payload(request)).toEqual(expected(firstSlot));
  expect(new Headers(send.mock.calls[2]![1].headers).get("ttl")).toBe("540");

  await tick(Date.parse(secondSlot) - lead);
  expect(send).toHaveBeenCalledTimes(3);
  const movedStart = Date.parse("2026-10-05T22:30:00Z");
  await tick(movedStart - lead);
  expect(send).toHaveBeenCalledTimes(5);
  expect(
    send.mock.calls.slice(3).map(([, request]) => payload(request)),
  ).toEqual([expected(secondSlot), expected(secondSlot)]);
  await tick(Date.parse(excludedSlot) - lead);
  expect(send).toHaveBeenCalledTimes(5);
  expect(
    sqlite.query("SELECT series_remind_at FROM calendar_events").get(),
  ).toEqual({ series_remind_at: null });
});

it.each([
  [
    "paused series",
    "UPDATE calendar_events SET series_reminder = 0, series_remind_at = NULL",
  ],
  [
    "deleted series",
    "UPDATE calendar_events SET deleted = 1, series_remind_at = NULL",
  ],
  ["expired session", "UPDATE oneapp_auth_sessions SET expires_at = 0"],
  ["revoked session", "DELETE FROM oneapp_auth_sessions"],
  ["moved occurrence", "moved"],
  ["deleted occurrence", "excluded"],
  ["occurrence start", ""],
])("drops a queued series reminder after %s", async (_condition, update) => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  const ics = createSeries(sqlite);
  const send = vi.fn(async () => new Response(null, { status: 503 }));
  await deliverCalendarPush(store.env, send, seriesDue);
  expect(send).toHaveBeenCalledTimes(1);
  if (update === "moved" || update === "excluded") {
    const current =
      update === "moved"
        ? writeCalendarEvent(
            {
              ...seriesDraft,
              start: "2026-09-28T10:00",
              end: "2026-09-28T11:00",
            },
            "series",
            ics,
            { occurrence: firstSlot, seriesReminder: true },
          )!.ics
        : deleteCalendarEvent(ics, firstSlot)!.ics;
    sqlite.query("UPDATE calendar_events SET ics = ?").run(current);
  } else if (update) sqlite.exec(update);
  await deliverCalendarPush(
    store.env,
    send,
    seriesDue + (update ? 60_000 : lead),
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(sqlite.query("SELECT * FROM calendar_push_outbox").all()).toEqual([]);
});

it("keeps separate reminders when two occurrences start at the same instant", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  const ics = createSeries(sqlite);
  const moved = writeCalendarEvent(seriesDraft, "series", ics, {
    occurrence: secondSlot,
    seriesReminder: true,
  })!;
  sqlite.query("UPDATE calendar_events SET ics = ?").run(moved.ics);
  const send = vi.fn(async () => new Response(null, { status: 201 }));
  await deliverCalendarPush(store.env, send, seriesDue);
  expect(send).toHaveBeenCalledTimes(2);
  expect(
    sqlite
      .query("SELECT occurrence FROM calendar_push_outbox ORDER BY occurrence")
      .all(),
  ).toEqual([{ occurrence: firstSlot }, { occurrence: secondSlot }]);
});

it("deduplicates imports within their destination and skips moved event identities", async () => {
  using sqlite = new Database(":memory:");
  const store = await setup(sqlite);
  const named = crypto.randomUUID();
  sqlite
    .query(
      "INSERT INTO calendars (account_id, id, name, name_key) VALUES ('owner', ?, 'Work', 'work')",
    )
    .run(named);
  const parsed = readCalendarImport(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:common",
      "DTSTART:20261124T090000Z",
      "SUMMARY:Event",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  );

  expect(
    await importCalendar(store.db, "owner", defaultCalendarId, parsed, true),
  ).toMatchObject({ imported: 1 });
  expect(
    await importCalendar(store.db, "owner", named, parsed, true),
  ).toMatchObject({ imported: 1 });
  const event = sqlite
    .query("SELECT id FROM calendar_events WHERE calendar_id = ?")
    .get(named) as { id: string };
  expect(event.id).toBeTruthy();
  expect(
    await importCalendar(store.db, "owner", named, parsed, false),
  ).toMatchObject({ available: 0, existing: 1 });
  sqlite.query("DELETE FROM calendar_events WHERE id = ?").run(event.id);
  sqlite
    .query(
      "INSERT INTO calendar_moved_uids (account_id, calendar_id, uid) VALUES ('owner', ?, 'common')",
    )
    .run(named);
  expect(
    await importCalendar(store.db, "owner", named, parsed, false),
  ).toMatchObject({ available: 0, existing: 1 });
  expect(
    await importCalendar(store.db, "owner", named, parsed, true),
  ).toMatchObject({ imported: 0, existing: 1 });
});
