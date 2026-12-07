import {
  calendarEventPath,
  calendarReminderMinutes,
} from "../calendar-contract.ts";
import {
  calendarSeriesReminderWindow,
  currentSeriesReminderStart,
} from "./calendar-ical.ts";
import {
  prepareWebPush,
  pushConfiguration,
  retryDelayForPush,
  type PushEnv,
  type PushSubscription,
} from "./push-delivery.ts";
import { livePushSession } from "./push-store.ts";

type Job = {
  event_id: string;
  subscription_id: string;
  remind_at: number;
  occurrence: string;
  expires_at: number;
  attempts: number;
};

const leadTime = calendarReminderMinutes * 60_000;

const enqueueSeriesReminders = async (db: PushEnv["DB"], now: number) => {
  const { results } = await db
    .prepare(
      `SELECT id, revision, ics, series_remind_at FROM calendar_events
       WHERE series_remind_at <= ? AND deleted = 0 AND series_reminder = 1
       ORDER BY series_remind_at LIMIT 16`,
    )
    .bind(now)
    .all<{
      id: string;
      revision: string;
      ics: string;
      series_remind_at: number;
    }>();
  if (!results.length) return;

  // Writes recompute the cursor with a new revision. Guard both the queue and
  // the advance against intervening edits and concurrent scheduler ticks.
  const guard =
    "id = ? AND revision = ? AND series_remind_at = ? AND deleted = 0 AND series_reminder = 1";
  await db.batch(
    results.flatMap((row) => {
      const { due, next } = calendarSeriesReminderWindow(
        row.ics,
        now,
        now + leadTime,
      );
      const key = [row.id, row.revision, row.series_remind_at];
      const insert = db
        .prepare(
          `INSERT OR IGNORE INTO calendar_push_outbox
         (event_id, subscription_id, remind_at, occurrence, expires_at, next_attempt_at)
       SELECT e.id, p.id, json_extract(d.value, '$.start') - ?,
         json_extract(d.value, '$.occurrence'), json_extract(d.value, '$.start'), ?
       FROM (SELECT id, account_id FROM calendar_events WHERE ${guard}) e
       JOIN push_subscriptions p ON p.account_id = e.account_id
       CROSS JOIN json_each(?) d
       WHERE ${livePushSession}`,
        )
        .bind(leadTime, now, ...key, JSON.stringify(due), now, now);
      const advance = db
        .prepare(
          `UPDATE calendar_events SET series_remind_at = ? WHERE ${guard}`,
        )
        .bind(next === null ? null : next - leadTime, ...key);
      return due.length ? [insert, advance] : [advance];
    }),
  );
};

export const deliverCalendarPush = async (
  env: PushEnv,
  send: (input: string, init: RequestInit) => Promise<Response> = fetch,
  time?: number,
) => {
  const config = pushConfiguration(env);
  if (!config) return;

  const db = env.DB;
  const currentTime = () => time ?? Date.now();
  const now = currentTime();
  await db.batch([
    db
      .prepare("DELETE FROM calendar_push_outbox WHERE expires_at <= ?")
      .bind(now),
    db
      .prepare(
        `INSERT OR IGNORE INTO calendar_push_outbox
         (event_id, subscription_id, remind_at, expires_at, next_attempt_at)
       SELECT e.id, p.id, e.remind_at, e.reminder_ends_at, ?
       FROM calendar_events e JOIN push_subscriptions p ON p.account_id = e.account_id
       WHERE e.deleted = 0 AND e.remind_at > ? AND e.remind_at <= ? AND e.reminder_ends_at > ?
         AND ${livePushSession}`,
      )
      .bind(now, now - leadTime, now, now, now, now),
  ]);
  await enqueueSeriesReminders(db, now);

  const lease = crypto.randomUUID();
  const { results } = await db
    .prepare(
      `UPDATE calendar_push_outbox SET lease = ?, next_attempt_at = ?, attempts = attempts + 1
     WHERE (event_id, subscription_id, remind_at, occurrence) IN (
       SELECT event_id, subscription_id, remind_at, occurrence FROM calendar_push_outbox
       WHERE completed_at IS NULL AND next_attempt_at <= ? AND expires_at > ?
       ORDER BY expires_at, next_attempt_at LIMIT 16
     ) RETURNING event_id, subscription_id, remind_at, occurrence, expires_at, attempts`,
    )
    .bind(lease, now + 60_000, now, now)
    .all<Job>();

  const deliver = async (job: Job) => {
    const key = [
      job.event_id,
      job.subscription_id,
      job.remind_at,
      job.occurrence,
      lease,
    ];
    const guard =
      "event_id = ? AND subscription_id = ? AND remind_at = ? AND occurrence = ? AND lease = ?";
    const complete = () =>
      db
        .prepare(
          `UPDATE calendar_push_outbox SET completed_at = ?, lease = NULL
       WHERE ${guard}`,
        )
        .bind(now, ...key)
        .run();
    const eligibleAt = currentTime();
    const subscription = await db
      .prepare(
        `SELECT p.endpoint, p.p256dh, p.auth, e.ics FROM push_subscriptions p
       JOIN calendar_events e ON e.account_id = p.account_id
       WHERE e.id = ? AND p.id = ? AND e.deleted = 0
         AND (CASE WHEN ? = '' THEN e.remind_at = ? AND e.reminder_ends_at > ?
              ELSE e.series_reminder = 1 END)
         AND ${livePushSession}`,
      )
      .bind(
        job.event_id,
        job.subscription_id,
        job.occurrence,
        job.remind_at,
        eligibleAt,
        eligibleAt,
        eligibleAt,
      )
      .first<PushSubscription & { ics: string }>();
    const occurrence = job.occurrence || undefined;
    const valid =
      subscription &&
      (!occurrence ||
        currentSeriesReminderStart(subscription.ics, occurrence) ===
          job.expires_at);
    const sendAt = currentTime();
    if (!valid || sendAt >= job.expires_at) {
      await db
        .prepare(
          `DELETE FROM calendar_push_outbox
         WHERE ${guard}`,
        )
        .bind(...key)
        .run();
      return;
    }

    let retryAfter = 0;
    try {
      const push = prepareWebPush(
        subscription,
        config,
        {
          type: "calendar",
          tag: `calendar:${job.event_id}:${occurrence ?? job.remind_at}`,
          url: calendarEventPath(job.event_id, occurrence),
        },
        job.expires_at - sendAt,
      );
      const response = await send(push.endpoint, push.request);
      await response.body?.cancel().catch(() => {});
      if (response.ok) {
        await complete();
        return;
      }
      if (response.status === 404 || response.status === 410) {
        await db
          .prepare("DELETE FROM push_subscriptions WHERE id = ?")
          .bind(job.subscription_id)
          .run();
        return;
      }
      retryAfter = retryDelayForPush(response, currentTime());
      console.warn("Calendar push delivery failed", {
        status: response.status,
        attempt: job.attempts,
      });
    } catch {
      console.warn("Calendar push delivery unavailable", {
        attempt: job.attempts,
      });
    }
    const delay = Math.max(
      retryAfter,
      60_000 * 2 ** Math.min(job.attempts - 1, 3),
    );
    const retryAt = currentTime() + delay;
    if (retryAt >= job.expires_at) {
      await complete();
      return;
    }
    await db
      .prepare(
        `UPDATE calendar_push_outbox SET next_attempt_at = ?, lease = NULL
       WHERE ${guard}`,
      )
      .bind(retryAt, ...key)
      .run();
  };

  for (let offset = 0; offset < results.length; offset += 4)
    await Promise.all(results.slice(offset, offset + 4).map(deliver));
};
