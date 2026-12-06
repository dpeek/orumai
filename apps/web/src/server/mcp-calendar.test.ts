import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { calendarApi, defaultCalendarId } from "../calendar-contract.ts";
import { calendarReadScope, mcpGrantsPath } from "../mcp-access-contract.ts";
import { setupMcp } from "./mcp-test-fixture.ts";
import {
  invitePilot,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
} from "./worker-test-fixture.ts";

it("lists only the authorized account's calendar occurrences with an explicit read grant", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupMcp(sqlite, {
    APP_ORIGIN: "https://orumai.app",
    EMAIL_FROM: "team@orumai.app",
  });
  const {
    call,
    request,
    session,
    origin,
    connect,
    names,
    useTool,
    listGrants,
  } = fixture;
  const tool = "list_calendar_events";
  const range = {
    start: "2026-09-28",
    end: "2026-10-13",
    timeZone: "Australia/Sydney",
  };

  const invitation = await invitePilot(fixture);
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
  const pilot = fixture.cookies(
    await fixture.signIn(pilotPassword, pilotEmail),
  );
  expect(pilot).toBeTruthy();
  for (const account of [session, pilot]) {
    const defaultGrant = (await connect(undefined, account)).access_token;
    expect(await names(defaultGrant)).not.toContain(tool);
    expect((await useTool(defaultGrant, tool, range)).error).toBeDefined();
  }
  const defaultGrants = await listGrants(pilot);
  expect(defaultGrants).toHaveLength(1);
  const regularToken = (await connect([calendarReadScope], pilot)).access_token;
  expect(await names(regularToken)).toEqual([tool]);
  const token = (await connect([calendarReadScope])).access_token;
  expect(await names(token)).toEqual([tool]);
  const list = (filters = {}) => useTool(token, tool, { ...range, ...filters });
  const empty = await list({ calendarId: defaultCalendarId });
  expect(empty.result?.structuredContent).toMatchObject({
    calendars: [{ id: defaultCalendarId, name: "Personal" }],
    events: [],
  });
  expect(sqlite.query("SELECT id FROM calendars").all()).toEqual([]);

  const team = crypto.randomUUID();
  const created = await call(
    `${calendarApi}/calendars/${team}`,
    { name: "Team" },
    session,
  );
  expect(created.status).toBe(200);
  const importEvents = async (
    calendarId: string,
    entries: string[][],
    account = session,
  ) => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...entries.flatMap((lines) => [
        "BEGIN:VEVENT",
        "DTSTAMP:20260101T000000Z",
        ...lines,
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    const response = await call(
      `${calendarApi}/import`,
      { calendarId, ics },
      account,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ warnings: [] });
  };
  await importEvents(defaultCalendarId, [
    [
      "UID:overlap",
      "SUMMARY:Overnight maintenance",
      "DTSTART:20260927T130000Z",
      "DTEND:20260927T150000Z",
    ],
    [
      "UID:holiday",
      "SUMMARY:Holiday",
      "DTSTART;VALUE=DATE:20260929",
      "DTEND;VALUE=DATE:20260930",
    ],
    [
      "UID:floating",
      "SUMMARY:Floating appointment",
      "DTSTART:20261008T090000",
      "DTEND:20261008T100000",
    ],
    [
      "UID:outside",
      "SUMMARY:At the exclusive end",
      "DTSTART;TZID=Australia/Sydney:20261013T000000",
    ],
  ]);
  await importEvents(team, [
    [
      "UID:standup",
      "DTSTART;TZID=Australia/Sydney:20260928T090000",
      "DTEND;TZID=Australia/Sydney:20260928T100000",
      "RRULE:FREQ=WEEKLY;COUNT=3",
      "SUMMARY:Stand-up",
      "LOCATION:Meeting room",
      "DESCRIPTION:Bring updates",
    ],
    [
      "UID:standup",
      "RECURRENCE-ID;TZID=Australia/Sydney:20261005T090000",
      "DTSTART;TZID=Australia/Sydney:20261006T110000",
      "DTEND;TZID=Australia/Sydney:20261006T120000",
      "SUMMARY:Rescheduled stand-up",
    ],
    [
      "UID:standup",
      "RECURRENCE-ID;TZID=Australia/Sydney:20261012T090000",
      "STATUS:CANCELLED",
    ],
  ]);

  const privateCalendar = crypto.randomUUID();
  expect(
    (
      await call(
        `${calendarApi}/calendars/${privateCalendar}`,
        { name: "Private" },
        pilot,
      )
    ).status,
  ).toBe(200);
  await importEvents(
    defaultCalendarId,
    [["UID:holiday", "SUMMARY:Schedule review", "DTSTART;VALUE=DATE:20260929"]],
    pilot,
  );
  await importEvents(
    privateCalendar,
    [
      [
        "UID:private",
        "SUMMARY:Personal planning",
        "DTSTART;VALUE=DATE:20260930",
      ],
    ],
    pilot,
  );
  expect((await request(calendarApi, {})).status).toBe(401);
  const listRegular = (filters = {}) =>
    useTool(regularToken, tool, { ...range, ...filters });
  for (const missing of [
    await list({ calendarId: privateCalendar }),
    await listRegular({ calendarId: team }),
  ]) {
    expect(missing.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Calendar not found." }],
    });
    expect(missing.result?.structuredContent).toBeUndefined();
  }
  const regularCalendars = [
    { id: defaultCalendarId, name: "Personal" },
    { id: privateCalendar, name: "Private" },
  ];
  const regularEvents = [
    { calendarId: defaultCalendarId, title: "Schedule review" },
    { calendarId: privateCalendar, title: "Personal planning" },
  ];
  expect((await listRegular()).result?.structuredContent).toMatchObject({
    calendars: regularCalendars,
    events: regularEvents,
    url: `${origin}/app/calendar`,
    nextOffset: null,
    incomplete: false,
  });
  for (const event of regularEvents) {
    expect(
      (await listRegular({ calendarId: event.calendarId })).result
        ?.structuredContent,
    ).toMatchObject({
      calendars: regularCalendars,
      events: [event],
      url: `${origin}/app/calendar/${event.calendarId}`,
      nextOffset: null,
      incomplete: false,
    });
  }

  const { result: all } = await list();
  const events = [
    {
      title: "Overnight maintenance",
      start: "2026-09-27T13:00:00Z",
      end: "2026-09-27T15:00:00Z",
      allDay: false,
    },
    {
      title: "Stand-up",
      calendarId: team,
      start: "2026-09-27T23:00:00Z",
      occurrence: "2026-09-27T23:00:00Z",
    },
    {
      title: "Holiday",
      calendarId: defaultCalendarId,
      start: "2026-09-29",
      end: "2026-09-30",
      allDay: true,
    },
    {
      title: "Rescheduled stand-up",
      calendarId: team,
      start: "2026-10-06T00:00:00Z",
      end: "2026-10-06T01:00:00Z",
      occurrence: "2026-10-04T22:00:00Z",
      location: "Meeting room",
      description: "Bring updates",
    },
    {
      title: "Floating appointment",
      start: "2026-10-07T22:00:00Z",
      end: "2026-10-07T23:00:00Z",
    },
  ];
  expect(all?.structuredContent).toMatchObject({
    calendars: [
      { id: defaultCalendarId, name: "Personal" },
      { id: team, name: "Team" },
    ],
    events,
    url: `${origin}/app/calendar`,
    nextOffset: null,
    incomplete: false,
  });
  const occurrences = (all?.structuredContent as { events: { id: string }[] })
    .events;
  expect(occurrences[1]?.id).toBeTruthy();
  expect(occurrences[3]?.id).toBe(occurrences[1]?.id);
  expect(
    (await list({ calendarId: team })).result?.structuredContent,
  ).toMatchObject({
    events: [events[1], events[3]],
    url: `${origin}/app/calendar/${team}`,
    incomplete: false,
  });
  expect((await list({ limit: 2 })).result?.structuredContent).toMatchObject({
    events: events.slice(0, 2),
    nextOffset: 2,
  });
  expect(
    (await list({ limit: 3, offset: 2 })).result?.structuredContent,
  ).toMatchObject({
    events: events.slice(2),
    nextOffset: null,
  });
  for (const filters of [
    { start: "2026-02-30" },
    { end: "2026-09-28" },
    { end: "2026-09-27" },
    { end: "2026-10-30" },
    { timeZone: "+10:00" },
    { timeZone: "Nonexistent/Zone" },
  ]) {
    expect((await list(filters)).result?.isError, JSON.stringify(filters)).toBe(
      true,
    );
  }
  expect(
    (await useTool(token, tool, { start: range.start, end: range.end })).result
      ?.isError,
  ).toBe(true);

  await importEvents(defaultCalendarId, [
    [
      "UID:long-running",
      "DTSTART;VALUE=DATE:19000101",
      "RRULE:FREQ=DAILY",
      "SUMMARY:Long-running series",
    ],
  ]);
  expect((await list()).result?.structuredContent).toMatchObject({
    events,
    nextOffset: null,
    incomplete: true,
  });
  expect(
    (await list({ calendarId: team })).result?.structuredContent,
  ).toMatchObject({
    events: [events[1], events[3]],
    incomplete: false,
  });
  const existingGrants = await listGrants(pilot);
  expect(existingGrants).toHaveLength(2);
  const grant = existingGrants.find(({ id }) => id !== defaultGrants[0]!.id);
  expect(grant).toBeDefined();
  const revoke = await request(`${mcpGrantsPath}/${grant!.id}`, {
    method: "DELETE",
    headers: { cookie: pilot, origin, "x-effect-auth-csrf": "1" },
  });
  expect(revoke.status).toBe(204);
  expect(await listGrants(pilot)).toEqual(defaultGrants);
  for (const [method, params] of [
    ["tools/list", {}],
    ["tools/call", { name: tool, arguments: range }],
  ] as const) {
    const revoked = await request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${regularToken}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(revoked.status).toBe(401);
  }
  expect(await names(token)).toEqual([tool]);
});
