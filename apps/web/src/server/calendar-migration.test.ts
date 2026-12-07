import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { defaultCalendarColor } from "../calendar-contract.ts";

it("preserves populated events and push outboxes through Calendar reminder upgrades", async () => {
  using db = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const upgrade = files.find((file) => file.includes("_calendar_only_push/"))!;
  for (const file of files.filter((file) => file < upgrade))
    db.exec(await Bun.file(root + file).text());

  db.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('pilot', 1, '1');
    INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('mail', 'owner', 'Mail');
    INSERT INTO calendars (account_id, id, name, name_key) VALUES ('owner', 'default', 'Personal', 'personal');
    INSERT INTO calendar_events (id, account_id, calendar_id, uid, ics, revision, remind_at, reminder_ends_at)
      VALUES ('event', 'owner', 'default', 'uid', 'ics', 'revision', 100, 1000);
    INSERT INTO push_subscriptions
      VALUES ('device', 'owner', 'mail', 'session', '1', 'endpoint', 'key', 'auth', 100);
    INSERT INTO mail_push_outbox
      (mailbox_id, message_id, subscription_id, created_at, next_attempt_at, attempts, lease, completed_at)
      VALUES ('mail', 'message', 'device', 100, 300, 2, 'mail-lease', NULL),
        ('mail', 'completed-message', 'device', 100, 300, 1, NULL, 150);
    INSERT INTO calendar_push_outbox
      (event_id, subscription_id, remind_at, expires_at, next_attempt_at, attempts, lease)
      VALUES ('event', 'device', 100, 1000, 200, 1, 'calendar-lease');
  `);
  const tables = [
    "push_subscriptions",
    "mail_push_outbox",
    "calendar_push_outbox",
  ];
  const contents = () =>
    tables.map((table) =>
      db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    );
  const before = contents();
  const migration = await Bun.file(root + upgrade).text();
  db.transaction(() => db.exec(migration))();

  expect(contents()).toEqual(before);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const seriesUpgrade = files.find((file) =>
    file.includes("_calendar_series_reminders/"),
  )!;
  for (const file of files.filter(
    (file) => file > upgrade && file < seriesUpgrade,
  ))
    db.exec(await Bun.file(root + file).text());
  const beforeEvent = db.query("SELECT * FROM calendar_events").get() as object;
  const seriesMigration = await Bun.file(root + seriesUpgrade).text();
  db.transaction(() => db.exec(seriesMigration))();
  expect(db.query("SELECT * FROM calendar_events").all()).toEqual([
    { ...beforeEvent, series_reminder: 0, series_remind_at: null },
  ]);
  expect(contents()).toEqual([
    before[0],
    before[1],
    [{ ...(before[2]![0] as object), occurrence: "" }],
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const subscribe = db.query(
    "INSERT INTO push_subscriptions VALUES (?, 'pilot', NULL, 'session', '1', ?, 'key', 'auth', 100)",
  );
  expect(() => subscribe.run("collision", "endpoint")).toThrow(/UNIQUE/u);
  subscribe.run("pilot-device", "pilot-endpoint");
  db.exec("DELETE FROM push_subscriptions WHERE id = 'device'");
  expect(contents()).toEqual([
    [expect.objectContaining({ id: "pilot-device", mailbox_id: null })],
    [],
    [],
  ]);
});

it("preserves existing events and reminders and gives existing calendars a default colour", async () => {
  using db = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const upgrade = files.find((file) => file.includes("_named_calendars/"))!;
  for (const file of files.filter((file) => file < upgrade))
    db.exec(await Bun.file(root + file).text());

  db.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1');
    INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('mail', 'owner', 'Mail');
    INSERT INTO push_subscriptions
      (id, account_id, mailbox_id, session_id, security_revision, endpoint, p256dh, auth, created_at)
      VALUES ('device', 'owner', 'mail', 'session', '1', 'endpoint', 'key', 'auth', 100);
    INSERT INTO calendar_events
      (id, account_id, uid, ics, revision, remind_at, reminder_ends_at, deleted)
      VALUES ('event', 'owner', 'original-uid', 'original-ics', 'original-revision', 100, 1000, 0),
      ('tombstone', 'owner', 'deleted-uid', '', 'first-revision', NULL, NULL, 1);
    INSERT INTO calendar_push_outbox
      (event_id, subscription_id, remind_at, expires_at, next_attempt_at, attempts, lease)
      VALUES ('event', 'device', 100, 1000, 200, 1, 'in-flight');
  `);
  const migration = await Bun.file(root + upgrade).text();
  db.transaction(() => db.exec(migration))();

  expect(
    db.query("SELECT id, name FROM calendars WHERE account_id = 'owner'").all(),
  ).toEqual([{ id: "default", name: "Personal" }]);
  expect(
    db
      .query(
        "SELECT id, calendar_id, uid, ics, revision, deleted FROM calendar_events ORDER BY id",
      )
      .all(),
  ).toEqual([
    {
      id: "event",
      calendar_id: "default",
      uid: "original-uid",
      ics: "original-ics",
      revision: "original-revision",
      deleted: 0,
    },
    {
      id: "tombstone",
      calendar_id: "default",
      uid: "deleted-uid",
      ics: "",
      revision: "first-revision",
      deleted: 1,
    },
  ]);
  expect(db.query("SELECT * FROM calendar_push_outbox").all()).toEqual([
    {
      event_id: "event",
      subscription_id: "device",
      remind_at: 100,
      expires_at: 1000,
      next_attempt_at: 200,
      attempts: 1,
      lease: "in-flight",
      completed_at: null,
    },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.exec(
    "INSERT INTO calendars (account_id, id, name, name_key) VALUES ('other', 'private', 'Private', 'private')",
  );
  expect(() =>
    db.exec(
      "UPDATE calendar_events SET calendar_id = 'private' WHERE id = 'event'",
    ),
  ).toThrow(/FOREIGN KEY/u);

  const colourUpgrade = files.find((file) =>
    file.includes("_calendar_colour/"),
  )!;
  const colourMigration = await Bun.file(root + colourUpgrade).text();
  db.transaction(() => db.exec(colourMigration))();
  expect(
    db
      .query(
        "SELECT id, color FROM calendars WHERE account_id = 'other' ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "default", color: defaultCalendarColor },
    { id: "private", color: defaultCalendarColor },
  ]);
  expect(db.query("SELECT event_id FROM calendar_push_outbox").all()).toEqual([
    { event_id: "event" },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
});
