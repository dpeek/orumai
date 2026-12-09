import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  applyCalendarInvitation,
  invitationStatuses,
  saveCalendarInvitation,
} from "./calendar-invitations.ts";
import {
  readCalendarInvitation,
  readCalendarMessage,
} from "./calendar-ical.ts";
import { mailDatabase } from "./mailbox.ts";
import {
  calendarApi,
  calendarEventPath,
  calendarRouteFor,
  calendarImportLimit,
  calendarReminderMinutes,
  CalendarWeek,
  defaultCalendarId,
} from "../calendar-contract.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("keeps the series reminder across occurrence edits and resolves links to the current slot", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, origin, signIn, cookies } = await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const id = crypto.randomUUID();
  const draft = {
    title: "Daily check-in",
    location: "",
    description: "",
    allDay: false,
    start: "2030-07-22T09:00",
    end: "2030-07-22T10:00",
    timeZone: "UTC",
    reminder: true,
  };
  const repeat = { frequency: "daily", until: "2030-07-24" };
  const key = "2030-07-23T09:00:00Z";
  expect(calendarRouteFor(calendarEventPath(id, key))).toEqual({
    eventId: id,
    occurrence: key,
  });
  const path = `${calendarApi}/events/${id}`;
  const headers = {
    cookie: session,
    origin,
    "content-type": "application/json",
    "x-effect-auth-csrf": "1",
  };
  const save = (body: object) =>
    request(path, { method: "PUT", headers, body: JSON.stringify(body) });
  const linked = () =>
    call(
      `${calendarApi}?${new URLSearchParams({
        start: "2030-01-01",
        timeZone: "UTC",
        eventId: id,
        occurrence: key,
      })}`,
      undefined,
      session,
    );
  const read = async () => {
    const response = await linked();
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(CalendarWeek)(await response.json());
  };
  expect((await save({ draft, repeat, revision: null })).status).toBe(204);
  const before = (await read()).events.find(
    (event) => event.occurrence === key,
  )!;
  expect(before).toMatchObject({
    draft: { reminder: true },
    series: { draft: { reminder: true } },
  });
  expect(
    (
      await save({
        occurrence: key,
        revision: before.revision,
        draft: {
          ...draft,
          reminder: false,
          title: "Moved check-in",
          start: "2030-08-01T14:00",
          end: "2030-08-01T15:00",
        },
      })
    ).status,
  ).toBe(204);
  const moved = await read();
  expect(moved.focusedDate).toBe("2030-08-01");
  expect(moved.events).toMatchObject([
    {
      occurrence: key,
      title: "Moved check-in",
      start: "2030-08-01T14:00:00Z",
      draft: { reminder: true },
      series: { draft: { reminder: true } },
    },
  ]);
  expect(
    (
      await request(`${path}?${new URLSearchParams({ occurrence: key })}`, {
        method: "DELETE",
        headers: { ...headers, "if-match": moved.events[0]!.revision },
      })
    ).status,
  ).toBe(204);
  expect((await linked()).status).toBe(404);
  const weekResponse = await call(
    `${calendarApi}?start=2030-07-22&timeZone=UTC`,
    undefined,
    session,
  );
  const week = Schema.decodeUnknownSync(CalendarWeek)(
    await weekResponse.json(),
  );
  expect(week.events.filter((event) => event.id === id)).toHaveLength(2);
  expect(
    (
      await save({
        draft: { ...draft, reminder: false },
        repeat,
        revision: week.events[0]!.revision,
      })
    ).status,
  ).toBe(204);
  expect(
    sqlite
      .query(
        "SELECT series_reminder, series_remind_at FROM calendar_events WHERE id = ?",
      )
      .get(id),
  ).toEqual({ series_reminder: 0, series_remind_at: null });
});

it("links to a single saved series after a move and protects it from organizer updates", async () => {
  using sqlite = new Database(":memory:");
  const { env, call, request, origin, signIn, cookies } =
    await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const travel = crypto.randomUUID();
  const subscription = crypto.randomUUID();
  for (const [id, name] of [
    [travel, "Travel"],
    [subscription, "Feed"],
  ])
    expect(
      (await call(`${calendarApi}/calendars/${id}`, { name }, session)).status,
    ).toBe(200);
  sqlite
    .query("UPDATE calendars SET feed_url = ? WHERE id = ?")
    .run("https://example.test/feed.ics", subscription);

  const message = (method: string, sequence: number, ...properties: string[]) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      `METHOD:${method}`,
      "BEGIN:VEVENT",
      "UID:weekly-studio",
      "ORGANIZER:mailto:studio@example.test",
      "ATTENDEE:mailto:reader@example.test",
      "DTSTAMP:20300101T000000Z",
      `SEQUENCE:${sequence}`,
      "DTSTART:20300107T090000Z",
      "DTEND:20300107T093000Z",
      "SUMMARY:Studio review",
      ...properties,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
  const invitation = readCalendarInvitation(
    message("REQUEST", 3, "RRULE:FREQ=WEEKLY", "EXDATE:20300107T090000Z"),
  );
  const db = mailDatabase(env.DB, "personal");
  const save = (calendar: string, id = "copy-a") =>
    saveCalendarInvitation(db, "owner", calendar, id, invitation);
  expect(await save(subscription)).toBeNull();
  const batch = env.DB.batch.bind(env.DB);
  const makeReadOnly = sqlite.query(
    "UPDATE calendars SET feed_url = ? WHERE id = ?",
  );
  const changedDestination = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(async (statements: Parameters<typeof batch>[0]) => {
      makeReadOnly.run("https://example.test/feed.ics", travel);
      return batch(statements);
    });
  try {
    expect(await save(travel)).toBeNull();
    expect(changedDestination).toHaveBeenCalledOnce();
    expect(
      sqlite.query("SELECT event_id FROM calendar_invitations").all(),
    ).toEqual([]);
  } finally {
    changedDestination.mockRestore();
    makeReadOnly.run(null, travel);
  }
  const [saved, duplicate] = await Promise.all([
    save(defaultCalendarId),
    save(travel, "copy-b"),
  ]);
  expect(duplicate).toEqual(saved);
  if (saved?.state !== "saved") throw new Error("Missing saved event");
  const { eventId } = saved;
  expect(sqlite.query("SELECT id FROM calendar_events").all()).toEqual([
    { id: eventId },
  ]);
  expect(
    sqlite
      .query("SELECT sequence, dtstamp, recurring FROM calendar_invitations")
      .all(),
  ).toEqual([{ sequence: 3, dtstamp: "2030-01-01T00:00:00Z", recurring: 1 }]);

  const week = async (start: string, target = "") => {
    const response = await call(
      `${calendarApi}?start=${start}&timeZone=UTC${target}`,
      undefined,
      session,
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(CalendarWeek)(await response.json());
  };
  const linked = () => week("2030-01-07", `&eventId=${eventId}`);
  const firstWeek = await linked();
  expect(firstWeek.focusedDate).toBe("2030-01-14");
  const [first] = firstWeek.events;
  if (!first?.series) throw new Error("Missing recurring event");
  const destination = first.calendarId === travel ? defaultCalendarId : travel;
  const write = (method: string, body?: object, revision?: string) =>
    request(`${calendarApi}/events/${eventId}`, {
      method,
      headers: {
        cookie: session,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(revision ? { "if-match": revision } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  expect(
    (
      await write("PUT", {
        calendarId: destination,
        revision: first.revision,
        draft: { ...first.series.draft, title: "Moved studio review" },
        repeat: first.series.repeat,
      })
    ).status,
  ).toBe(204);
  const [moved] = (await linked()).events;
  expect(moved).toMatchObject({
    id: eventId,
    calendarId: destination,
    recurring: true,
  });
  expect((await week("2030-01-21")).events).toMatchObject([
    { id: eventId, calendarId: destination, start: "2030-01-21T09:00:00Z" },
  ]);

  const followups = [
    readCalendarInvitation(message("REQUEST", 4, "RRULE:FREQ=MONTHLY")),
    readCalendarInvitation(message("REQUEST", 5)),
    readCalendarMessage(message("CANCEL", 6, "STATUS:CANCELLED")),
  ];
  expect(await invitationStatuses(db, "owner", followups)).toEqual(
    followups.map(() => saved),
  );
  for (const followup of followups)
    expect(
      await applyCalendarInvitation(
        db,
        "owner",
        "copy-b",
        followup,
        moved!.revision,
      ),
    ).toEqual({ applied: false, status: saved });
  expect(await save(destination)).toEqual(saved);
  expect((await linked()).events[0]).toEqual(moved);
  expect((await write("DELETE", undefined, moved!.revision)).status).toBe(204);
  expect(await save(destination)).toEqual({ state: "removed" });
});

it("deduplicates invitation saves across calendars and follows edits, moves and deletions", async () => {
  using sqlite = new Database(":memory:");
  const { env, call, request, origin, signIn, cookies } =
    await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const archived = crypto.randomUUID();
  expect(
    (
      await call(
        `${calendarApi}/calendars/${archived}`,
        { name: "Travel" },
        session,
      )
    ).status,
  ).toBe(200);
  const invite = (organizer: string) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:shared-uid",
      `ORGANIZER:mailto:${organizer}`,
      "SEQUENCE:0",
      "DTSTAMP:20300101T120000Z",
      "DTSTART;VALUE=DATE:20300214",
      "DTEND;VALUE=DATE:20300215",
      "SUMMARY:Offsite",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
  const parsed = readCalendarInvitation(invite("casey@example.test"));
  const other = readCalendarInvitation(invite("taylor@example.test"));
  const ordinary = invite("casey@example.test").replace(
    "METHOD:REQUEST",
    "METHOD:PUBLISH",
  );
  expect(
    (await call(`${calendarApi}/import`, { ics: ordinary }, session)).status,
  ).toBe(200);

  const db = mailDatabase(env.DB, "personal");
  const save = (destination: string, invitation = parsed, message = "copy-a") =>
    saveCalendarInvitation(db, "owner", destination, message, invitation);
  expect(await invitationStatuses(db, "owner", [parsed])).toEqual([
    { state: "available" },
  ]);
  const [first, second] = await Promise.all([
    save(defaultCalendarId),
    save(archived, parsed, "copy-b"),
  ]);
  expect(first).toMatchObject({ state: "saved" });
  expect(second).toEqual(first);
  if (first?.state !== "saved") throw new Error("Missing saved event");
  const distinct = await save(defaultCalendarId, other);
  expect(distinct).toMatchObject({ state: "saved" });
  expect(distinct).not.toEqual(first);
  expect(
    sqlite
      .query("SELECT uid FROM calendar_events WHERE uid = 'shared-uid'")
      .all(),
  ).toEqual([{ uid: "shared-uid" }]);
  expect(sqlite.query("SELECT id FROM calendar_events").all()).toHaveLength(3);

  const eventId = first.eventId;
  const linkedWeek = () =>
    call(
      `${calendarApi}?start=2026-11-30&timeZone=UTC&eventId=${eventId}`,
      undefined,
      session,
    );
  const focused = async () => {
    const response = await linkedWeek();
    expect(response.status).toBe(200);
    const week = Schema.decodeUnknownSync(CalendarWeek)(await response.json());
    return { week, event: week.events.find(({ id }) => id === eventId)! };
  };
  const { week, event } = await focused();
  expect(week.focusedDate).toBe("2030-02-14");
  const movedTo =
    event.calendarId === defaultCalendarId ? archived : defaultCalendarId;
  const write = (method: string, body?: object, revision?: string) =>
    request(`${calendarApi}/events/${eventId}`, {
      method,
      headers: {
        cookie: session,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(revision ? { "if-match": revision } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  expect(
    (
      await write("PUT", {
        calendarId: movedTo,
        revision: event.revision,
        draft: {
          ...event.draft,
          title: "Moved offsite",
          allDay: false,
          start: "2030-04-16T14:00",
          end: "2030-04-16T14:30",
          timeZone: "Australia/Sydney",
          location: "Room A",
          reminder: true,
        },
      })
    ).status,
  ).toBe(204);
  const moved = await focused();
  expect(moved.week.focusedDate).toBe("2030-04-16");
  expect(moved.event).toMatchObject({
    id: eventId,
    calendarId: movedTo,
    title: "Moved offsite",
  });
  expect(await save(movedTo)).toEqual(first);

  const rescheduled = (sequence: number, stamp: string, hour: string) =>
    readCalendarInvitation(
      invite("casey@example.test")
        .replace("SEQUENCE:0", `SEQUENCE:${sequence}`)
        .replace("20300101T120000Z", stamp)
        .replace(
          "DTSTART;VALUE=DATE:20300214",
          `DTSTART;TZID=Australia/Sydney:20300416T${hour}0000`,
        )
        .replace(
          "DTEND;VALUE=DATE:20300215",
          `DTEND;TZID=Australia/Sydney:20300416T${hour}3000`,
        )
        .replace(
          "SUMMARY:Offsite",
          "SUMMARY:Studio review\r\nLOCATION:Room B\r\nDESCRIPTION:Bring the draft",
        ),
    );
  const update = rescheduled(2, "20291231T120000Z", "16");
  const cancellation = (sequence: number) =>
    readCalendarMessage(
      invite("CASEY@example.test")
        .replace("METHOD:REQUEST", "METHOD:CANCEL")
        .replace("SEQUENCE:0", `SEQUENCE:${sequence}`)
        .replace("DTSTAMP:20300101T120000Z", "DTSTAMP:20300201T120000Z")
        .replace(/^(?:DTSTART|DTEND|SUMMARY).*\r?\n/gmu, "")
        .replace("END:VEVENT", "STATUS:CANCELLED\r\nEND:VEVENT"),
    );
  const state = async (
    invitation: Parameters<typeof invitationStatuses>[2][number] = update,
  ) => (await invitationStatuses(db, "owner", [invitation]))[0];
  const apply = (
    revision: string,
    invitation: Parameters<typeof applyCalendarInvitation>[3] = update,
    database = db,
  ) =>
    applyCalendarInvitation(database, "owner", "copy-b", invitation, revision);
  expect(await state()).toMatchObject({
    state: "update",
    revision: moved.event.revision,
    orderingUnknown: false,
    current: {
      title: "Moved offsite",
      start: "2030-04-16T14:00:00",
      end: "2030-04-16T14:30:00",
      location: "Room A",
      timeZone: "Australia/Sydney",
    },
  });
  expect((await focused()).event).toEqual(moved.event);
  // Make a local edit after the apply request has read the reviewed revision.
  const racingDb = new Proxy(db, {
    get(target, key) {
      if (key !== "batch") return Reflect.get(target, key);
      return async (statements: Parameters<typeof db.batch>[0]) => {
        expect(
          (
            await write("PUT", {
              revision: moved.event.revision,
              draft: { ...moved.event.draft, location: "Local room" },
            })
          ).status,
        ).toBe(204);
        return db.batch(statements);
      };
    },
  });
  const raced = await apply(moved.event.revision, update, racingDb);
  expect(raced).toMatchObject({
    applied: false,
    status: { state: "update", current: { location: "Local room" } },
  });
  const reviewed = (await focused()).event;
  const applied = await Promise.all([
    apply(reviewed.revision),
    apply(reviewed.revision),
  ]);
  expect(applied.filter((item) => item?.applied)).toHaveLength(1);
  expect(applied.map((item) => item?.status)).toEqual([first, first]);
  const updated = (await focused()).event;
  expect(updated).toMatchObject({
    id: eventId,
    calendarId: movedTo,
    start: "2030-04-16T06:00:00Z",
    end: "2030-04-16T06:30:00Z",
    title: "Studio review",
    location: "Room B",
    description: "Bring the draft",
    draft: { reminder: true },
  });
  const start = Date.parse(updated.start);
  expect(
    sqlite
      .query(
        "SELECT remind_at, reminder_ends_at FROM calendar_events WHERE id = ?",
      )
      .get(eventId),
  ).toEqual({
    remind_at: start - calendarReminderMinutes * 60_000,
    reminder_ends_at: start,
  });
  expect(await state(parsed)).toEqual(first);
  for (const stale of [
    rescheduled(1, "20300130T120000Z", "13"),
    rescheduled(2, "20291231T110000Z", "13"),
    rescheduled(2, "20291231T120000Z", "13"),
  ]) {
    expect(await state(stale)).toEqual(first);
    expect(await apply(updated.revision, stale)).toEqual({
      applied: false,
      status: first,
    });
  }
  const tied = rescheduled(2, "20291231T130000Z", "17");
  expect(await state(tied)).toMatchObject({
    state: "update",
    orderingUnknown: false,
  });
  expect(await apply(updated.revision, tied)).toEqual({
    applied: true,
    status: first,
  });
  const later = (await focused()).event;
  expect(later.start).toBe("2030-04-16T07:00:00Z");

  sqlite
    .query(
      "UPDATE calendar_invitations SET sequence = NULL, dtstamp = NULL WHERE event_id = ?",
    )
    .run(eventId);
  expect(await state(tied)).toMatchObject({
    state: "update",
    orderingUnknown: true,
    current: { start: "2030-04-16T17:00:00" },
  });
  const unversioned = readCalendarInvitation(
    invite("casey@example.test").replace("DTSTAMP:20300101T120000Z\r\n", ""),
  );
  const cancel = cancellation(3);
  const legacy = await state(cancel);
  expect(legacy).toMatchObject({
    state: "cancellation",
    eventId,
    eligibility: "unknown",
  });
  expect(await apply(later.revision, cancel)).toEqual({
    applied: false,
    status: legacy,
  });
  expect(await apply(later.revision, unversioned)).toEqual({
    applied: false,
    status: { ...first, orderingUnknown: true },
  });
  expect(await apply(later.revision, tied)).toEqual({
    applied: true,
    status: first,
  });
  const adopted = (await focused()).event;
  expect(await state(update)).toEqual(first);
  for (const stale of [cancellation(1), cancellation(2)]) {
    const status = await state(stale);
    expect(status).toMatchObject({
      state: "cancellation",
      eligibility: "stale",
    });
    expect(await apply(adopted.revision, stale)).toEqual({
      applied: false,
      status,
    });
  }
  const movedName = movedTo === archived ? "Travel" : "Personal";
  const cancelReview = await state(cancel);
  expect(cancelReview).toMatchObject({
    state: "cancellation",
    eligibility: "remove",
    calendar: movedName,
    current: { title: "Studio review", start: "2030-04-16T17:00:00" },
  });
  expect((await focused()).event).toEqual(adopted);
  const concurrentMove = new Proxy(db, {
    get(target, key) {
      if (key !== "batch") return Reflect.get(target, key);
      return async (statements: Parameters<typeof db.batch>[0]) => {
        expect(
          (
            await write("PUT", {
              calendarId: event.calendarId,
              revision: adopted.revision,
              draft: { ...adopted.draft, title: "Local studio review" },
            })
          ).status,
        ).toBe(204);
        return db.batch(statements);
      };
    },
  });
  expect(await apply(adopted.revision, cancel, concurrentMove)).toMatchObject({
    applied: false,
    status: {
      state: "cancellation",
      eligibility: "remove",
      calendar: movedName === "Travel" ? "Personal" : "Travel",
      current: { title: "Local studio review", start: "2030-04-16T17:00:00" },
    },
  });
  const finalRevision = (await focused()).event.revision;
  const removals = await Promise.all([
    apply(finalRevision, cancel),
    apply(finalRevision, cancel),
  ]);
  expect(removals.filter((item) => item?.applied)).toHaveLength(1);
  expect(removals.map((item) => item?.status)).toEqual([
    { state: "removed" },
    { state: "removed" },
  ]);
  expect(
    sqlite
      .query(
        `SELECT deleted, ics, remind_at, reminder_ends_at, first_day,
    last_day FROM calendar_events WHERE id = ?`,
      )
      .get(eventId),
  ).toEqual({
    deleted: 1,
    ics: "",
    remind_at: null,
    reminder_ends_at: null,
    first_day: null,
    last_day: null,
  });
  expect(
    sqlite
      .query(
        "SELECT sequence, dtstamp FROM calendar_invitations WHERE event_id = ?",
      )
      .get(eventId),
  ).toEqual({
    sequence: 3,
    dtstamp: "2030-02-01T12:00:00Z",
  });
  expect((await linkedWeek()).status).toBe(404);
  expect(await save(movedTo)).toEqual({ state: "removed" });
  expect(await invitationStatuses(db, "owner", [parsed])).toEqual([
    { state: "removed" },
  ]);
  expect(
    sqlite.query("SELECT uid FROM calendar_events WHERE deleted = 0").all(),
  ).toEqual(expect.arrayContaining([{ uid: "shared-uid" }]));
  expect(
    sqlite.query("SELECT id FROM calendar_events WHERE deleted = 0").all(),
  ).toHaveLength(2);
});

it("imports a 2 MiB calendar with an older recurring event", async () => {
  using sqlite = new Database(":memory:");
  const { call, signIn, cookies } = await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const entries = Array.from({ length: 1000 }, (_, index) =>
    [
      "BEGIN:VEVENT",
      `UID:import-limit-${index}`,
      "DTSTAMP:20260101T000000Z",
      index === 0 ? "DTSTART:20150321T003000Z" : "DTSTART:20260101T000000Z",
      ...(index === 0 ? ["RRULE:FREQ=YEARLY"] : []),
      "DESCRIPTION:",
    ].join("\r\n"),
  );
  const render = (description: (index: number) => string) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...entries.map(
        (entry, index) => `${entry}${description(index)}\r\nEND:VEVENT`,
      ),
      "END:VCALENDAR",
      "",
    ].join("\r\n");
  const padding = calendarImportLimit - render(() => "").length;
  const descriptionLength = Math.floor(padding / entries.length);
  const remainder = padding % entries.length;
  const ics = render((index) =>
    '"'.repeat(descriptionLength + Number(index < remainder)),
  );
  expect(ics.length).toBe(2 * 1024 * 1024);
  expect(JSON.stringify({ ics }).length).toBeGreaterThan(calendarImportLimit);

  const report = {
    total: entries.length,
    available: entries.length,
    existing: 0,
    imported: 0,
    warnings: [],
  };
  const preview = await call(`${calendarApi}/import/preview`, { ics }, session);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toEqual(report);

  const imported = await call(`${calendarApi}/import`, { ics }, session);
  expect(imported.status).toBe(200);
  expect(await imported.json()).toEqual({
    ...report,
    imported: entries.length,
  });
  const saved = sqlite
    .query<{ ics: string }, [string]>(
      "SELECT ics FROM calendar_events WHERE uid = ?",
    )
    .get("import-limit-0");
  expect(saved?.ics).toContain("DTSTART:20150321T003000Z");
  expect(saved?.ics).toContain("RRULE:FREQ=YEARLY");

  const oversized = await call(
    `${calendarApi}/import/preview`,
    { ics: `${ics}\n` },
    session,
  );
  expect(oversized.status).toBe(400);
  expect(await oversized.json()).toMatchObject({
    error: "Choose an .ics file up to 2 MiB.",
  });
});

it("isolates Calendar reads and writes for the owner and an invited account", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite);
  const { call, request, signIn, cookies, origin } = fixture;
  const owner = cookies(await signIn(password));
  const readWeek = async (cookie: string) => {
    const response = await call(
      `${calendarApi}?start=2026-09-28&timeZone=UTC`,
      undefined,
      cookie,
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(CalendarWeek)(await response.json());
  };
  const calendar = (id: string) => `${calendarApi}/calendars/${id}`;
  const event = (id: string) => `${calendarApi}/events/${id}`;
  const exportPath = (id: string) => `${calendarApi}/export?calendarId=${id}`;
  const write = (
    cookie: string,
    path: string,
    method: "PUT" | "DELETE",
    value: unknown,
    revision?: string,
  ) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(revision ? { "if-match": revision } : {}),
      },
      body: JSON.stringify(value),
    });
  const draft = (title: string) => ({
    title,
    location: "",
    description: "",
    allDay: true,
    start: "2026-09-29",
    end: "2026-09-30",
    timeZone: "UTC",
    reminder: false,
  });
  const createCalendar = async (cookie: string, title: string) => {
    const calendarId = crypto.randomUUID();
    const id = crypto.randomUUID();
    expect(
      (await call(calendar(calendarId), { name: "Plans" }, cookie)).status,
    ).toBe(200);
    expect(
      (
        await write(cookie, event(id), "PUT", {
          calendarId,
          draft: draft(title),
          revision: null,
        })
      ).status,
    ).toBe(204);
    return { calendarId, id, title };
  };

  const ownerRecord = await createCalendar(owner, "Owner plans");
  const invitation = await invitePilot({ ...fixture, session: owner });
  screenPilotPasswords();
  try {
    expect(
      (
        await call(redeemInvitationPath, {
          secret: invitation.secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = cookies(await signIn(pilotPassword, pilotEmail));
  expect(await readWeek(pilot)).toMatchObject({
    calendars: [{ id: defaultCalendarId, name: "Personal" }],
    events: [],
  });
  const pilotRecord = await createCalendar(pilot, "Invited plans");
  const accounts = [
    { cookie: owner, record: ownerRecord },
    { cookie: pilot, record: pilotRecord },
  ] as const;

  const checkWeek = async (
    cookie: string,
    { calendarId, id, title }: typeof ownerRecord,
  ) => {
    const week = await readWeek(cookie);
    expect(week.calendars).toMatchObject([
      { id: defaultCalendarId, name: "Personal" },
      { id: calendarId, name: "Plans" },
    ]);
    expect(week.events).toMatchObject([{ id, calendarId, title }]);
    return week.events[0]!.revision;
  };

  for (const [account, other] of [
    accounts,
    [accounts[1], accounts[0]],
  ] as const) {
    const { cookie, record } = account;
    const foreign = other.record;
    const revision = await checkWeek(cookie, record);
    const foreignRevision = await checkWeek(other.cookie, foreign);
    const foreignLink = await call(
      `${calendarApi}?start=2026-09-28&timeZone=UTC&eventId=${foreign.id}`,
      undefined,
      cookie,
    );
    expect(foreignLink.status).toBe(404);
    expect(await foreignLink.json()).toEqual({
      error: "This event is unavailable.",
    });
    const exported = await call(
      exportPath(record.calendarId),
      undefined,
      cookie,
    );
    expect(exported.status).toBe(200);
    const ics = await exported.text();
    expect(ics).toContain(`SUMMARY:${record.title}`);
    expect(
      (await call(exportPath(foreign.calendarId), undefined, cookie)).status,
    ).toBe(404);
    for (const path of ["/import/preview", "/import"]) {
      expect(
        (
          await call(
            calendarApi + path,
            { calendarId: foreign.calendarId, ics },
            cookie,
          )
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await write(cookie, calendar(foreign.calendarId), "PUT", {
          name: "Renamed",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await write(cookie, event(crypto.randomUUID()), "PUT", {
          calendarId: foreign.calendarId,
          draft: draft("Created in foreign calendar"),
          revision: null,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await write(cookie, event(record.id), "PUT", {
          calendarId: foreign.calendarId,
          draft: draft("Moved to foreign calendar"),
          revision,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await write(cookie, event(foreign.id), "PUT", {
          draft: draft("Edited foreign event"),
          revision: foreignRevision,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await write(
          cookie,
          event(foreign.id),
          "DELETE",
          undefined,
          foreignRevision,
        )
      ).status,
    ).toBe(204);
    expect(await checkWeek(cookie, record)).toBe(revision);
    expect(await checkWeek(other.cookie, foreign)).toBe(foreignRevision);
  }

  const edited = { ...pilotRecord, title: "Updated invited plans" };
  const revision = await checkWeek(pilot, pilotRecord);
  expect(
    (
      await write(pilot, event(edited.id), "PUT", {
        draft: draft(edited.title),
        revision,
      })
    ).status,
  ).toBe(204);
  const editedRevision = await checkWeek(pilot, edited);
  expect(
    (await write(pilot, event(edited.id), "DELETE", undefined, editedRevision))
      .status,
  ).toBe(204);
  expect((await readWeek(pilot)).events).toEqual([]);
  await checkWeek(owner, ownerRecord);
});
