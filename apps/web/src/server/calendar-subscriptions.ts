import type { D1Database } from "@cloudflare/workers-types";
import localFeedWorker from "./calendar-feed-worker.ts";
import { readCalendarFeed } from "./calendar-ical.ts";
import { calendarRowChunks } from "./calendar-tables.ts";

const hour = 60 * 60_000;
const defaultInterval = 6 * hour;
const maxDue = 4;

export type CalendarFeedEnv = {
  DB: D1Database;
  APP_ORIGIN: string;
  CALENDAR_FEEDS?: { fetch(request: Request): Promise<Response> };
};

const fetchFeed = async (env: CalendarFeedEnv, source: string) => {
  const feedWorker =
    env.CALENDAR_FEEDS ??
    (/^http:\/\/localhost(?::\d+)?$/u.test(env.APP_ORIGIN)
      ? localFeedWorker
      : null);
  if (!feedWorker) throw new Error("Calendar downloads are unavailable.");
  const response = await feedWorker.fetch(
    new Request("https://calendar-feeds.internal/download", {
      method: "POST",
      body: JSON.stringify({ source, appOrigin: env.APP_ORIGIN }),
    }),
  );
  if (!response.ok) throw new Error("Could not download calendar.");
  return readCalendarFeed(await response.text());
};

type FeedIdentity = { account_id: string; id: string };
type Feed = {
  feed_url: string;
  feed_interval: number | null;
  feed_failures: number;
};
const ownsLease = `EXISTS (
  SELECT 1 FROM calendars WHERE account_id = ?1 AND id = ?2 AND feed_lease = ?3
)`;

const seriesId = async (account: string, calendar: string, uid: string) => {
  const input = new TextEncoder().encode(
    JSON.stringify([account, calendar, uid]),
  );
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", input),
  ).toHex();
  // Custom UUID version 8 with the RFC 9562 variant.
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

export const refreshCalendarSubscription = async (
  env: CalendarFeedEnv,
  { account_id: account, id }: FeedIdentity,
  now = Date.now(),
) => {
  const db = env.DB;
  const lease = crypto.randomUUID();
  const feed = await db
    .prepare(
      `UPDATE calendars SET feed_lease = ?3, feed_next_at = ?4
       WHERE account_id = ?1 AND id = ?2 AND feed_next_at <= ?5 AND feed_url IS NOT NULL
       RETURNING feed_url, feed_interval, feed_failures`,
    )
    .bind(account, id, lease, now + 60_000, now)
    .first<Feed>();
  if (!feed) return;

  try {
    const { events, minimumInterval } = await fetchFeed(env, feed.feed_url);
    const interval = Math.max(defaultInterval, minimumInterval);
    const rows = await Promise.all(
      events.map(async (event) => ({
        ...event,
        id: await seriesId(account, id, event.uid),
      })),
    );
    const finished = Date.now();
    // D1 applies this batch as one transaction. Every statement checks the
    // lease so an expired attempt or a removed subscription cannot write.
    await db.batch([
      ...calendarRowChunks(rows).map((chunk) =>
        db
          .prepare(
            `INSERT INTO calendar_events (account_id, calendar_id, uid, ics, id, revision, first_day, last_day)
             SELECT ?1, ?2, value ->> '$.uid', value ->> '$.ics', value ->> '$.id', ?3,
               value ->> '$.firstDay', value ->> '$.lastDay'
             FROM json_each(?4) WHERE ${ownsLease}
             ON CONFLICT (account_id, calendar_id, uid) DO UPDATE SET
               ics = excluded.ics, revision = excluded.revision,
               first_day = excluded.first_day, last_day = excluded.last_day`,
          )
          .bind(account, id, lease, chunk),
      ),
      db
        .prepare(
          `DELETE FROM calendar_events WHERE account_id = ?1 AND calendar_id = ?2
           AND revision <> ?3 AND ${ownsLease}`,
        )
        .bind(account, id, lease),
      db
        .prepare(
          `UPDATE calendars SET feed_updated_at = ?4, feed_next_at = ?5, feed_interval = ?6,
             feed_failures = 0, feed_lease = NULL
           WHERE account_id = ?1 AND id = ?2 AND feed_lease = ?3`,
        )
        .bind(
          account,
          id,
          lease,
          finished,
          nextRefreshAt(finished, interval),
          interval,
        ),
    ]);
  } catch {
    const failures = feed.feed_failures + 1;
    const retry = Math.min(
      24 * hour,
      15 * 60_000 * 2 ** Math.min(failures - 1, 7),
    );
    const interval = (feed.feed_interval ?? 0) + retry;
    await db
      .prepare(
        `UPDATE calendars SET feed_failures = ?4, feed_next_at = ?5, feed_lease = NULL
         WHERE account_id = ?1 AND id = ?2 AND feed_lease = ?3`,
      )
      .bind(account, id, lease, failures, nextRefreshAt(Date.now(), interval))
      .run();
  }
};

const nextRefreshAt = (now: number, interval: number) =>
  Math.min(Number.MAX_SAFE_INTEGER, now + interval);

export const refreshDueCalendarSubscriptions = async (env: CalendarFeedEnv) => {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT account_id, id FROM calendars WHERE feed_next_at <= ? AND feed_url IS NOT NULL
       ORDER BY feed_next_at, account_id, id LIMIT ?`,
  )
    .bind(now, maxDue)
    .all<FeedIdentity>();
  await Promise.all(
    results.map((feed) => refreshCalendarSubscription(env, feed, now)),
  );
};
