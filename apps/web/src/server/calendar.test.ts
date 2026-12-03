import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  invitationStatuses,
  saveCalendarInvitation,
} from "./calendar-invitations.ts";
import { readCalendarInvitation } from "./calendar-ical.ts";
import { mailDatabase } from "./mailbox.ts";
import {
  calendarApi,
  calendarImportLimit,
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
  expect(await invitationStatuses(db, "owner", [parsed.identity])).toEqual([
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
          start: "2030-04-16",
          end: "2030-04-17",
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
  expect((await write("DELETE", undefined, moved.event.revision)).status).toBe(
    204,
  );
  expect((await linkedWeek()).status).toBe(404);
  expect(await save(movedTo)).toEqual({ state: "removed" });
  expect(await invitationStatuses(db, "owner", [parsed.identity])).toEqual([
    { state: "removed" },
  ]);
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
