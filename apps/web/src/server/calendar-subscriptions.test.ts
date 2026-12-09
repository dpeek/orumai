import { afterEach, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { calendarApi, CalendarWeek } from "../calendar-contract.ts";
import { writableCalendars } from "./calendar.ts";
import calendarFeedWorker from "./calendar-feed-worker.ts";
import { readCalendarInvitation } from "./calendar-ical.ts";
import { saveCalendarInvitation } from "./calendar-invitations.ts";
import worker from "./worker.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

const dns = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn() }));
vi.mock("node:dns/promises", () => dns);
afterEach(() => vi.unstubAllGlobals());

const publication = (events: string[] = [], extra: string[] = []) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Feed fixture//EN",
    ...extra,
    ...events,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
const event = (uid: string, title: string, ...properties: string[]) =>
  [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20300101T000000Z",
    `SUMMARY:${title}`,
    ...properties,
    "END:VEVENT",
  ].join("\r\n");
const allDay = (uid: string, title: string, date: string) =>
  event(uid, title, `DTSTART;VALUE=DATE:${date}`);
const series = event(
  "series",
  "Daily",
  "DTSTART:20300722T090000Z",
  "RRULE:FREQ=DAILY;COUNT=3",
);
const weeklyMinimum = "REFRESH-INTERVAL;VALUE=DURATION:P1W";
const publicUrl = "https://feeds.example.net/calendar.ics?private-feed-id=42";

const setup = async (sqlite: Database) => {
  dns.resolve4.mockReset().mockResolvedValue(["1.1.1.1"]);
  dns.resolve6.mockReset().mockResolvedValue([]);
  const fixture = await setupWorker(sqlite);
  const owner = fixture.cookies(await fixture.signIn(password));
  const id = crypto.randomUUID();
  const path = `${calendarApi}/subscriptions/${id}`;
  type FetchFeed = (
    ...args: Parameters<typeof fetch>
  ) => ReturnType<typeof fetch>;
  const feedFetch = vi.fn<FetchFeed>();
  const useFeed = (serve: FetchFeed) => {
    feedFetch.mockImplementation(serve);
    vi.stubGlobal("fetch", feedFetch);
  };
  const serveFeed = (body: string) => useFeed(async () => new Response(body));
  const tick = () => worker.scheduled({ scheduledTime: 60_000 }, fixture.env);
  const due = () =>
    sqlite.query("UPDATE calendars SET feed_next_at = 0 WHERE id = ?").run(id);
  const week = async (session = owner) => {
    const result = await fixture.call(
      `${calendarApi}?start=2030-07-22&timeZone=America%2FLos_Angeles`,
      undefined,
      session,
    );
    expect(result.status).toBe(200);
    const payload = await result.text();
    expect(payload).not.toContain("private-feed-id");
    return Schema.decodeUnknownSync(CalendarWeek)(JSON.parse(payload));
  };
  const write = (
    url: string,
    method: string,
    body?: object,
    session = owner,
    match?: string,
  ) =>
    fixture.request(url, {
      method,
      headers: {
        cookie: session,
        origin: fixture.origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...(match ? { "if-match": match } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return {
    ...fixture,
    owner,
    id,
    path,
    feedFetch,
    useFeed,
    serveFeed,
    tick,
    due,
    week,
    write,
  };
};

it("publishes complete feed revisions, preserves dates and series identity, and backs off on failures", async () => {
  using sqlite = new Database(":memory:");
  const {
    owner,
    path,
    call,
    id,
    due,
    env,
    feedFetch,
    serveFeed,
    useFeed,
    tick,
    week,
    write,
  } = await setup(sqlite);
  const first = publication(
    [
      series,
      allDay("holiday", "Holiday", "20300722"),
      allDay("gone", "Old event", "20300723"),
    ],
    [weeklyMinimum],
  );
  serveFeed(first);
  const subscribe = await call(
    path,
    {
      name: "Local fixture",
      url: publicUrl.replace("https:", "webcal:"),
    },
    owner,
  );
  expect(subscribe.status).toBe(200);
  const subscribed = await subscribe.json();
  expect(subscribed).toMatchObject({
    id,
    name: "Local fixture",
    subscription: { lastUpdatedAt: expect.any(Number), refreshFailed: false },
  });
  expect(JSON.stringify(subscribed)).not.toContain("private-feed-id");
  expect(String(feedFetch.mock.calls[0]![0])).toBe(publicUrl);
  expect(feedFetch.mock.calls[0]![1]).toMatchObject({
    credentials: "omit",
    redirect: "manual",
    headers: { accept: expect.any(String) },
  });
  expect(Object.keys(feedFetch.mock.calls[0]![1]!.headers!)).toEqual([
    "accept",
  ]);
  expect(await writableCalendars(env.DB, "owner")).toMatchObject([
    { id: "default" },
  ]);

  const state = () =>
    sqlite
      .query<
        {
          feed_updated_at: number;
          feed_next_at: number;
          feed_failures: number;
        },
        [string]
      >(
        "SELECT feed_updated_at, feed_next_at, feed_failures FROM calendars WHERE id = ?",
      )
      .get(id)!;
  const confirmed = state();
  expect(confirmed.feed_next_at - confirmed.feed_updated_at).toBe(
    7 * 24 * 60 * 60_000,
  );
  const initial = await week();
  expect(initial.events).toHaveLength(5);
  const holiday = initial.events.find(({ title }) => title === "Holiday")!;
  const daily = initial.events.find(({ title }) => title === "Daily")!;
  expect(holiday).toMatchObject({
    start: "2030-07-22",
    end: "2030-07-23",
    allDay: true,
    draft: null,
  });
  expect(daily).not.toHaveProperty("series");

  await tick();
  expect(feedFetch).toHaveBeenCalledTimes(1);
  useFeed(async () => new Response(null, { status: 503 }));
  due();
  await tick();
  expect((await week()).events).toEqual(initial.events);
  const failed = state();
  expect(failed.feed_updated_at).toBe(confirmed.feed_updated_at);
  expect(failed.feed_failures).toBe(1);
  expect(failed.feed_next_at - Date.now()).toBeGreaterThan(
    6 * 24 * 60 * 60_000,
  );
  const preferencesPath = `${calendarApi}/calendars/${id}`;
  const attemptsBeforeEdit = feedFetch.mock.calls.length;
  expect(
    (await write(preferencesPath, "PUT", { name: " personal " })).status,
  ).toBe(409);
  const edit = await write(preferencesPath, "PUT", {
    name: "  Renamed feed  ",
    color: "#AA3399",
  });
  expect(edit.status).toBe(200);
  const edited = {
    id,
    name: "Renamed feed",
    color: "#aa3399",
    subscription: {
      lastUpdatedAt: confirmed.feed_updated_at,
      refreshFailed: true,
    },
  };
  expect(await edit.json()).toEqual(edited);
  expect(feedFetch).toHaveBeenCalledTimes(attemptsBeforeEdit);
  expect(state()).toEqual(failed);
  const afterEdit = await week();
  expect(afterEdit.calendars.find((entry) => entry.id === id)).toEqual(edited);
  expect(afterEdit.events).toEqual(initial.events);
  expect(await writableCalendars(env.DB, "owner")).toMatchObject([
    { id: "default" },
  ]);

  const next = publication([
    series,
    event(
      "series",
      "Moved meeting",
      "RECURRENCE-ID:20300723T090000Z",
      "DTSTART:20300724T160000Z",
      "DURATION:PT30M",
      "ORGANIZER:mailto:feed@example.net",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:-PT10M",
      "DESCRIPTION:Reminder",
      "END:VALARM",
    ),
    allDay("holiday", "Holiday moved", "20300724"),
    allDay("new", "New event", "20300725"),
  ]);
  serveFeed(next);
  due();
  const attempts = feedFetch.mock.calls.length;
  await Promise.all([tick(), tick(), tick()]);
  expect(feedFetch).toHaveBeenCalledTimes(attempts + 1);
  const recovered = await week();
  expect(recovered.calendars.find((entry) => entry.id === id)).toEqual({
    ...edited,
    subscription: {
      lastUpdatedAt: state().feed_updated_at,
      refreshFailed: false,
    },
  });
  expect(state().feed_next_at - state().feed_updated_at).toBe(6 * 60 * 60_000);
  expect(recovered.events.map(({ title }) => title).sort()).toEqual([
    "Daily",
    "Daily",
    "Holiday moved",
    "Moved meeting",
    "New event",
  ]);
  expect(
    recovered.events.find(({ title }) => title === "Moved meeting"),
  ).toMatchObject({
    id: daily.id,
    occurrence: "2030-07-23T09:00:00Z",
    start: "2030-07-24T16:00:00Z",
    draft: null,
  });
  expect(
    recovered.events.find(({ title }) => title === "Holiday moved"),
  ).toMatchObject({
    id: holiday.id,
    start: "2030-07-24",
    end: "2030-07-25",
  });
  const exported = await call(
    `${calendarApi}/export?calendarId=${id}`,
    undefined,
    owner,
  );
  expect(await exported.text()).not.toMatch(/ORGANIZER|VALARM/u);

  due();
  await tick();
  expect((await week()).events.map(({ revision: _, ...item }) => item)).toEqual(
    recovered.events.map(({ revision: _, ...item }) => item),
  );
  serveFeed(publication());
  due();
  await tick();
  expect((await week()).events).toEqual([]);
  expect(state().feed_failures).toBe(0);

  serveFeed(first);
  due();
  await tick();
  expect(
    (await week()).events.find(({ title }) => title === "Holiday")?.id,
  ).toBe(holiday.id);
});

it("keeps the last publication when a response is malformed, partial, too large, or redirected off public HTTPS", async () => {
  using sqlite = new Database(":memory:");
  const { owner, path, call, due, feedFetch, serveFeed, useFeed, tick, week } =
    await setup(sqlite);
  const ics = publication([allDay("one", "Confirmed", "20300722")]);
  serveFeed(ics);
  expect(
    (await call(path, { name: "Confirmed feed", url: publicUrl }, owner))
      .status,
  ).toBe(200);
  const confirmed = (await week()).events;
  const invalid = [
    () => new Response(ics.replace("END:VCALENDAR", "")),
    () => new Response(ics.replace("END:VEVENT", "END:VTODO")),
    () =>
      new Response(
        publication([
          allDay("two", "Incomplete publication", "20300725"),
          event("bad", "Invalid date", "DTSTART:20300230T000000Z"),
        ]),
      ),
    () => new Response(ics, { status: 206 }),
    () =>
      new Response(ics, {
        headers: { "content-length": String(ics.length + 1) },
      }),
    () => new Response(" ".repeat(1024 * 1024 + 1)),
    () =>
      new Response(
        publication(
          Array.from({ length: 501 }, (_, i) =>
            allDay(String(i), "Holiday", "20300722"),
          ),
        ),
      ),
    () => Response.redirect("https://127.0.0.1/"),
    () => Response.redirect("http://feeds.example.net/"),
    () => Response.redirect("https://user:password@feeds.example.net/"),
    () => Response.redirect("https://private.example.net/"),
  ];
  dns.resolve4.mockImplementation(async (host: string) =>
    host === "private.example.net" ? ["1.1.1.1", "192.168.0.1"] : ["1.1.1.1"],
  );
  for (const response of invalid) {
    const before = feedFetch.mock.calls.length;
    useFeed(async () => response());
    due();
    await tick();
    expect(feedFetch).toHaveBeenCalledTimes(before + 1);
    const latest = await week();
    expect(latest.events).toEqual(confirmed);
    expect(latest.calendars.at(-1)?.subscription?.refreshFailed).toBe(true);
  }

  useFeed(async (target) =>
    String(target) === publicUrl
      ? Response.redirect("https://other.example.net/public.ics")
      : new Response(publication()),
  );
  due();
  await tick();
  expect((await week()).events).toEqual([]);
  expect(String(feedFetch.mock.calls.at(-1)![0])).toBe(
    "https://other.example.net/public.ics",
  );
});

it("keeps subscriptions account-scoped, rejects direct writes, and cannot resurrect an unsubscribed calendar", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setup(sqlite);
  const {
    owner,
    path,
    call,
    db,
    cookies,
    signIn,
    id,
    due,
    serveFeed,
    useFeed,
    tick,
    week,
    write,
  } = fixture;
  const invitation = await invitePilot({ ...fixture, session: owner });
  screenPilotPasswords();
  expect(
    (
      await call(redeemInvitationPath, {
        secret: invitation.secret,
        newPassword: pilotPassword,
      })
    ).status,
  ).toBe(204);
  const pilot = cookies(await signIn(pilotPassword, pilotEmail));
  const ics = publication([allDay("private", "Account event", "20300722")]);
  serveFeed(ics);
  expect(
    (await call(path, { name: "Owner source", url: publicUrl }, owner)).status,
  ).toBe(200);
  expect((await week(pilot)).events).toEqual([]);
  expect((await week(pilot)).calendars.map(({ id }) => id)).toEqual([
    "default",
  ]);
  expect((await write(path, "DELETE", undefined, pilot)).status).toBe(404);
  expect(
    (await call(`${calendarApi}/export?calendarId=${id}`, undefined, pilot))
      .status,
  ).toBe(404);
  const saved = (await week()).events[0]!;
  const eventPath = `${calendarApi}/events/${saved.id}`;
  const draft = {
    title: "Changed",
    description: "",
    location: "",
    allDay: true,
    start: "2030-07-22",
    end: "2030-07-22",
    timeZone: "",
    reminder: false,
  };
  expect(
    (
      await call(
        `${calendarApi}?start=2030-07-22&timeZone=UTC&eventId=${saved.id}`,
        undefined,
        pilot,
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await write(eventPath, "PUT", {
        revision: saved.revision,
        draft,
        calendarId: "default",
      })
    ).status,
  ).toBe(409);
  expect(
    (await write(eventPath, "DELETE", undefined, owner, saved.revision)).status,
  ).toBe(409);
  expect(
    (
      await write(`${calendarApi}/events/${crypto.randomUUID()}`, "PUT", {
        revision: null,
        draft,
        calendarId: id,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await write(
        `${calendarApi}/calendars/${id}`,
        "PUT",
        { name: "Changed" },
        pilot,
      )
    ).status,
  ).toBe(404);
  expect(
    (await call(`${calendarApi}/import`, { ics, calendarId: id }, owner))
      .status,
  ).toBe(409);
  const invite = readCalendarInvitation(
    ics
      .replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:REQUEST")
      .replace(
        "SUMMARY:Account event",
        "SUMMARY:Account event\r\nORGANIZER:mailto:sender@example.net",
      ),
  );
  expect(
    await saveCalendarInvitation(db, "owner", id, "test", invite),
  ).toBeNull();
  expect((await week()).events).toEqual([saved]);

  // A regular account can use the same URL and keep its own calendar and ids.
  expect(
    (await call(path, { name: "Pilot source", url: publicUrl }, pilot)).status,
  ).toBe(200);
  expect((await week(pilot)).events[0]?.id).not.toBe(saved.id);
  const started = Promise.withResolvers<void>();
  const download = Promise.withResolvers<Response>();
  useFeed(async () => {
    started.resolve();
    return download.promise;
  });
  sqlite
    .query(
      "UPDATE calendars SET feed_next_at = 0 WHERE id = ? AND account_id = 'owner'",
    )
    .run(id);
  const refreshing = tick();
  await started.promise;
  expect((await write(path, "DELETE")).status).toBe(204);
  download.resolve(new Response(ics));
  await refreshing;
  expect((await week()).events).toEqual([]);
  expect((await week()).calendars.map(({ id }) => id)).toEqual(["default"]);
  expect((await week(pilot)).events).toHaveLength(1);

  // The public URL guard rejects a private initial URL without making a request.
  expect(
    (
      await call(
        `${calendarApi}/subscriptions/${crypto.randomUUID()}`,
        {
          name: "Private",
          url: "https://[::ffff:127.0.0.1]/hidden",
        },
        owner,
      )
    ).status,
  ).toBe(400);
});

it("processes a bounded number of due subscriptions through a fixed binding URL", async () => {
  using sqlite = new Database(":memory:");
  const { serveFeed, tick, feedFetch } = await setup(sqlite);
  const binding = vi.spyOn(calendarFeedWorker, "fetch");
  try {
    serveFeed(publication());
    const insert = sqlite.query(
      `INSERT INTO calendars (account_id, id, name, name_key, feed_url, feed_next_at)
       VALUES ('owner', ?, ?, ?, ?, ?)`,
    );
    for (let index = 0; index < 7; index++) {
      insert.run(
        crypto.randomUUID(),
        `Feed ${index}`,
        `feed ${index}`,
        publicUrl,
        index,
      );
    }
    await tick();
    expect(feedFetch).toHaveBeenCalledTimes(4);
    for (const [request] of binding.mock.calls) {
      expect(request.url).toBe("https://calendar-feeds.internal/download");
      expect(request.method).toBe("POST");
    }
    await tick();
    expect(feedFetch).toHaveBeenCalledTimes(7);
  } finally {
    binding.mockRestore();
  }
});
