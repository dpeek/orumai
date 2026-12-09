import { afterEach, expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  authorizeCalendar,
  commitCalendarDownload,
  nextCalendarDownload,
  readCalendarAccess,
  readCalendarWeek,
} from "../calendar-cache.ts";
import {
  calendarReplicaAccountHeader,
  calendarReplicaApi,
  calendarReplicaPageBytes,
  type CalendarReplicaRequest,
} from "../calendar-contract.ts";
import {
  calendarReplicaPriority,
  writeCalendarEvent,
} from "./calendar-ical.ts";
import { readCalendarReplicaPage } from "./calendar-replica.ts";
import { setupWorker, password } from "./worker-test-fixture.ts";

const id = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const draft = (title: string, start: string) => ({
  title,
  start: `${start}T09:00`,
  end: `${start}T10:00`,
  timeZone: "Australia/Sydney",
  allDay: false,
  location: "",
  description: "",
  reminder: false,
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("ranks an ongoing all-day event ahead of upcoming timed events", () => {
  const start = "2026-12-09";
  const event = writeCalendarEvent(
    {
      ...draft("All day", start),
      allDay: true,
      start,
      end: "2026-12-10",
      timeZone: "",
    },
    "all-day",
  )!;
  const at = Date.parse("2026-12-08T23:00:00Z");
  expect(calendarReplicaPriority(event.ics, at, "Australia/Sydney")).toEqual({
    phase: 0,
    time: at,
  });
});

it("resumes a bounded Calendar download, then reconciles writes after the checkpoint", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  using sqlite = new Database(":memory:");
  const { env, origin, request, cookies, signIn } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const now = Date.parse("2026-12-08T23:00:00Z");
  sqlite.run(
    "INSERT INTO calendars (account_id, id, name, name_key) VALUES ('owner', 'default', 'Personal', 'personal')",
  );
  const put = (
    index: number,
    event: NonNullable<ReturnType<typeof writeCalendarEvent>>,
  ) =>
    sqlite.run(
      `INSERT INTO calendar_events (id, account_id, calendar_id, uid, revision, ics, first_day, last_day)
      VALUES (?, 'owner', 'default', ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
      revision=excluded.revision, ics=excluded.ics, first_day=excluded.first_day, last_day=excluded.last_day`,
      [
        id(index),
        String(index),
        crypto.randomUUID(),
        event.ics,
        event.firstDay,
        event.lastDay,
      ],
    );
  const original = writeCalendarEvent(
    draft("Weekly meeting", "2026-11-24"),
    "1",
    undefined,
    {
      repeat: { frequency: "weekly", until: "2026-12-08" },
    },
  )!;
  const moved = writeCalendarEvent(
    draft("Moved meeting", "2026-12-10"),
    "1",
    original.ics,
    {
      occurrence: "2026-12-07T22:00:00Z",
    },
  )!;
  put(1, moved);
  const large = writeCalendarEvent(
    draft("Long archived event", "2026-12-01"),
    "2",
  )!;
  put(2, {
    ...large,
    ics: large.ics.replace(
      "END:VEVENT",
      `X-ARCHIVE:${"🌏é".repeat(45_000)}\r\nEND:VEVENT`,
    ),
  });
  for (let i = 3; i <= 30; i++)
    put(
      i,
      writeCalendarEvent(draft(`Older event ${i}`, "2026-11-01"), String(i))!,
    );

  const send = (
    input: CalendarReplicaRequest,
    account = "owner",
    session = cookie,
  ) =>
    request(calendarReplicaApi, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [calendarReplicaAccountHeader]: account,
        cookie: session,
        origin,
      },
      body: JSON.stringify(input),
    });
  expect((await send({ mode: "checkpoint" }, "other")).status).toBe(409);
  expect((await send({ mode: "checkpoint" }, "owner", "")).status).toBe(401);
  const response = await send({ mode: "checkpoint" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect((await response.json()).checkpoint).toBe(31);

  vi.spyOn(Date, "now").mockReturnValue(now);
  await authorizeCalendar("owner", "0", now);
  const signal = new AbortController().signal;
  const zone = "Australia/Sydney";
  const step = async () => {
    const download = (await nextCalendarDownload("owner"))!;
    const page = download.next
      ? null
      : await readCalendarReplicaPage(env.DB, "owner", download.request);
    if (page)
      expect(
        new TextEncoder().encode(JSON.stringify(page)).length,
      ).toBeLessThan(calendarReplicaPageBytes);
    await commitCalendarDownload("owner", download, page, signal, zone);
    return { download, page };
  };
  await step(); // Checkpoint.
  await step(); // Calendar metadata.
  await step();
  await step();
  await step();
  await step(); // Last rank page after the oversized definition.
  const firstPage = await step();
  expect(firstPage.download.request).toMatchObject({
    ids: [id(1), id(2), ...Array.from({ length: 22 }, (_, i) => id(i + 3))],
  });
  expect(firstPage.page).toMatchObject({
    records: [{ id: id(1) }, { id: id(2), more: true, offset: 0 }],
  });
  expect(
    (await readCalendarWeek("owner", "2026-12-07", zone))?.week.events,
  ).toMatchObject([
    {
      title: "Moved meeting",
      occurrence: "2026-12-07T22:00:00Z",
      start: "2026-12-09T22:00:00Z",
    },
  ]);
  expect(
    (await readCalendarWeek("owner", "2026-11-30", zone))?.week.events.some(
      ({ id: key }) => key === id(2),
    ),
  ).toBe(false);
  const resumed = (await nextCalendarDownload("owner"))!;
  expect(resumed.request).toMatchObject({
    ids: [id(2), ...Array.from({ length: 23 }, (_, i) => id(i + 3))],
    offset: 24 * 1024,
  });

  const newCalendar = id(99);
  sqlite.run(
    "INSERT INTO calendars (account_id,id,name,name_key) VALUES ('owner',?,'Travel','travel')",
    [newCalendar],
  );
  put(1, writeCalendarEvent(draft("Edited and moved", "2026-12-11"), "1")!);
  sqlite.run("UPDATE calendar_events SET calendar_id=? WHERE id=?", [
    newCalendar,
    id(1),
  ]);
  sqlite.run("DELETE FROM calendar_events WHERE id=?", [id(2)]);
  put(31, writeCalendarEvent(draft("New event", "2026-12-12"), "31")!);
  for (let n = 0; n < 12; n++) await step();
  const week = await readCalendarWeek("owner", "2026-12-07", zone);
  expect(week?.coverage).toBe("complete");
  expect(week?.week.events.map(({ title }) => title)).toEqual([
    "Edited and moved",
    "New event",
  ]);
  expect(week?.week.events[0]?.calendarId).toBe(newCalendar);
  expect(
    (await readCalendarWeek("owner", "2026-11-30", zone))?.week.events,
  ).toEqual([]);

  await authorizeCalendar("other", "0", now);
  expect(await readCalendarWeek("owner", "2026-12-07", zone)).toBeNull();
  expect(await readCalendarAccess()).toMatchObject({ accountId: "other" });
  vi.mocked(Date.now).mockReturnValue(now + 24 * 60 * 60_000);
  expect(await readCalendarAccess()).toBeNull();
  await authorizeCalendar(null, storage.values().next().value!, Date.now());
  expect(await readCalendarAccess()).toBeNull();
});

it("replicates subscription status and removes feed events when unsubscribing", async () => {
  using sqlite = new Database(":memory:");
  const { env } = await setupWorker(sqlite);
  const subscription = id(80);
  const event = id(81);
  const { ics, firstDay, lastDay } = writeCalendarEvent(
    draft("Subscribed meeting", "2026-12-10"),
    "feed",
  )!;
  sqlite.run(
    "INSERT INTO calendars (account_id,id,name,name_key,feed_url) VALUES ('owner',?,'Feed','feed','https://calendar.example/private-url')",
    [subscription],
  );
  sqlite.run(
    `INSERT INTO calendar_events (id,account_id,calendar_id,uid,ics,revision,first_day,last_day)
     VALUES (?,'owner',?,'feed',?,'initial',?,?)`,
    [event, subscription, ics, firstDay, lastDay],
  );
  const snapshot = await readCalendarReplicaPage(env.DB, "owner", {
    mode: "snapshot",
    resource: "calendar",
    checkpoint: 2,
    after: "",
    ids: [],
    offset: 0,
  });
  expect(snapshot).toMatchObject({
    records: [
      {
        calendar: {
          id: subscription,
          subscription: { lastUpdatedAt: null, refreshFailed: false },
        },
      },
    ],
  });
  expect(JSON.stringify(snapshot)).not.toContain("private-url");
  sqlite.run("UPDATE calendars SET feed_updated_at=123 WHERE id=?", [
    subscription,
  ]);
  expect(
    await readCalendarReplicaPage(env.DB, "owner", {
      mode: "changes",
      checkpoint: 3,
      after: 3,
      offset: 0,
    }),
  ).toMatchObject({
    records: [
      {
        calendar: {
          id: subscription,
          subscription: { lastUpdatedAt: 123, refreshFailed: false },
        },
      },
    ],
  });
  sqlite.run("DELETE FROM calendars WHERE account_id='owner' AND id=?", [
    subscription,
  ]);
  const removed = await readCalendarReplicaPage(env.DB, "owner", {
    mode: "changes",
    checkpoint: 5,
    after: 4,
    offset: 0,
  });
  expect(removed).toMatchObject({
    records: expect.arrayContaining([
      { kind: "removed", resource: "calendar", id: subscription },
      { kind: "removed", resource: "event", id: event },
    ]),
  });
});
