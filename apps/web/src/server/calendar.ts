import type { D1Database } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  calendarApi,
  calendarReplicaAccountHeader,
  calendarReplicaApi,
  CalendarReplicaRequest,
  calendarExportName,
  calendarImportLimit,
  calendarImportLimitLabel,
  calendarReminderMinutes,
  CalendarEventId,
  CalendarOccurrenceKey,
  CalendarId,
  CalendarColor,
  CalendarPreferencesWrite,
  CalendarSubscriptionWrite,
  defaultCalendarColor,
  CalendarSummary,
  defaultCalendarId,
  defaultCalendarName,
  CalendarWrite,
  type CalendarOccurrence,
} from "../calendar-contract.ts";
import {
  calendarDate,
  calendarDays,
  calendarTimeZone,
  calendarWeekStart,
} from "../calendar-time.ts";
import {
  attachmentDisposition,
  jsonError,
  privateHeaders,
} from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";
import {
  calendarOccurrences,
  calendarEventStartDay,
  calendarRange,
  calendarSeriesReminderWindow,
  combineCalendarEvents,
  deleteCalendarEvent,
  readCalendarImport,
  writeCalendarEvent,
  type CalendarEventRow,
} from "./calendar-ical.ts";
import {
  calendarEventDeletion,
  calendarRowChunks,
  calendarSummary,
  type CalendarSummaryRow,
} from "./calendar-tables.ts";
import { calendarFeedUrl } from "./calendar-feed-url.ts";
import {
  refreshCalendarSubscription,
  type CalendarFeedEnv,
} from "./calendar-subscriptions.ts";
import { readCalendarReplicaPage } from "./calendar-replica.ts";
import { pushConfiguration, type PushEnv } from "./push-delivery.ts";
import { livePushSession } from "./push-store.ts";

const query = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    start: Schema.String,
    timeZone: Schema.String,
    eventId: Schema.optionalKey(CalendarEventId),
    occurrence: Schema.optionalKey(CalendarOccurrenceKey),
  }),
).pipe(Effect.option);
const replicaBody = HttpServerRequest.schemaBodyJson(
  CalendarReplicaRequest,
).pipe(
  Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(4)),
  Effect.option,
);
const deleteQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ occurrence: Schema.optionalKey(CalendarOccurrenceKey) }),
).pipe(Effect.option);
const importBody = HttpServerRequest.schemaBodyJson(
  Schema.Struct({
    ics: Schema.String,
    calendarId: Schema.optional(CalendarId),
  }),
).pipe(
  // A JSON escape can take six bytes, and the object has other fields.
  Effect.provideService(
    HttpServerRequest.MaxBodySize,
    ByteSize.bytes(calendarImportLimit * 6 + 1024),
  ),
  Effect.option,
);
const exportQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ calendarId: Schema.optional(CalendarId) }),
).pipe(Effect.option);
const preferencesBody = HttpServerRequest.schemaBodyJson(
  CalendarPreferencesWrite,
).pipe(
  Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(2)),
  Effect.option,
);
const subscriptionBody = HttpServerRequest.schemaBodyJson(
  CalendarSubscriptionWrite,
).pipe(
  Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(32)),
  Effect.option,
);
const editBody = HttpServerRequest.schemaBodyJson(CalendarWrite).pipe(
  Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(64)),
  Effect.option,
);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const errorText = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

const nextSeriesRemindAt = (ics: string, enabled: boolean) => {
  if (!enabled) return null;
  const { next } = calendarSeriesReminderWindow(ics, Date.now());
  return next === null ? null : next - calendarReminderMinutes * 60_000;
};

type CalendarSummary = typeof CalendarSummary.Type;
const summaryFields = `id, name, color, feed_url IS NOT NULL AS read_only,
  feed_updated_at, feed_failures`;
const isCalendarId = Schema.is(CalendarId);
const isCalendarColor = Schema.is(CalendarColor);
const calendarName = (value: string) => {
  const name = value.trim().normalize("NFC");
  return name && !/[\u0000-\u001f\u007f]/u.test(name) ? name : null;
};

export const ensureDefaultCalendar = (db: D1Database, account: string) =>
  db
    .prepare(
      `INSERT INTO calendars (account_id, id, name, name_key) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, id) DO NOTHING`,
    )
    .bind(
      account,
      defaultCalendarId,
      defaultCalendarName,
      defaultCalendarName.toLowerCase(),
    )
    .run();

const getCalendar = async (db: D1Database, account: string, id: string) => {
  if (id === defaultCalendarId) await ensureDefaultCalendar(db, account);
  const row = await db
    .prepare(
      `SELECT ${summaryFields} FROM calendars WHERE account_id = ? AND id = ?`,
    )
    .bind(account, id)
    .first<CalendarSummaryRow>();
  return row && calendarSummary(row);
};

const loadRows = (db: D1Database, account: string, calendarId: string) =>
  db
    .prepare(
      `SELECT id, calendar_id, revision, ics, remind_at, series_reminder FROM calendar_events
     WHERE account_id = ? AND calendar_id = ? AND deleted = 0`,
    )
    .bind(account, calendarId)
    .all<CalendarEventRow>();

const calendarSummariesQuery = (
  db: D1Database,
  account: string,
  writable: boolean,
) =>
  db
    .prepare(
      `SELECT ${summaryFields} FROM calendars WHERE account_id = ?
       ${writable ? "AND feed_url IS NULL" : ""} ORDER BY id <> ?, name_key, id`,
    )
    .bind(account, defaultCalendarId);

const calendarSummaries = (rows: CalendarSummaryRow[]) => {
  const summaries = rows.map(calendarSummary);
  if (!summaries.some(({ id }) => id === defaultCalendarId))
    summaries.unshift({
      id: defaultCalendarId,
      name: defaultCalendarName,
      color: defaultCalendarColor,
    });
  return summaries;
};

export const writableCalendars = async (db: D1Database, account: string) => {
  const { results } = await calendarSummariesQuery(
    db,
    account,
    true,
  ).all<CalendarSummaryRow>();
  return calendarSummaries(results);
};

export const loadCalendarOccurrences = async (
  db: D1Database,
  account: string,
  range: ReturnType<typeof calendarRange>,
  calendarId: string | null = null,
) => {
  const [rows, sources] = await db.batch<CalendarSummaryRow | CalendarEventRow>(
    [
      // Bounds are UTC dates (or calendar dates for floating and all-day
      // events). Allow an extra day for viewing from a different time zone.
      db
        .prepare(
          `SELECT e.id, calendar_id, revision, ics, remind_at, series_reminder,
           c.feed_url IS NOT NULL AS read_only FROM calendar_events e
       JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id
       WHERE e.account_id = ? AND deleted = 0
         AND (? IS NULL OR calendar_id = ?)
         AND (first_day IS NULL OR first_day <= ?)
         AND (last_day IS NULL OR last_day >= ?)`,
        )
        .bind(
          account,
          calendarId,
          calendarId,
          calendarDays(range.end, 1),
          calendarDays(range.start, -1),
        ),
      calendarSummariesQuery(db, account, false),
    ],
  );
  const events: CalendarOccurrence[] = [];
  let incomplete = false;
  for (const row of rows?.results ?? []) {
    if (!("ics" in row)) continue;
    try {
      const result = calendarOccurrences(row, range);
      events.push(...result.events);
      incomplete ||= result.incomplete;
    } catch {
      incomplete = true;
    }
  }
  const calendars = calendarSummaries(
    sources?.results.filter(
      (row): row is CalendarSummaryRow => "name" in row,
    ) ?? [],
  );
  return { calendars, events, incomplete };
};

export const listCalendarWeek = async (
  env: PushEnv,
  account: string,
  range: ReturnType<typeof calendarRange>,
) => {
  await ensureDefaultCalendar(env.DB, account);
  const [data, subscription] = await Promise.all([
    loadCalendarOccurrences(env.DB, account, range),
    pushConfiguration(env)
      ? env.DB.prepare(
          `SELECT 1 FROM push_subscriptions p WHERE p.account_id = ?
             AND ${livePushSession} LIMIT 1`,
        )
          .bind(account, Date.now(), Date.now())
          .first()
      : null,
  ]);
  data.events.sort(
    (a, b) =>
      Number(b.allDay) - Number(a.allDay) ||
      a.start.localeCompare(b.start) ||
      a.title.localeCompare(b.title),
  );
  return {
    ...data,
    remindersAvailable: Boolean(subscription),
  };
};

export const importCalendar = async (
  db: D1Database,
  account: string,
  calendarId: string,
  parsed: ReturnType<typeof readCalendarImport>,
  commit: boolean,
) => {
  const { events, total, warnings } = parsed;
  if (commit && events.length) {
    const rows = events.map((event) => ({
      ...event,
      id: crypto.randomUUID(),
      revision: crypto.randomUUID(),
    }));
    const result = await db.batch(
      calendarRowChunks(rows).map((chunk) =>
        db
          .prepare(
            `INSERT INTO calendar_events (account_id, calendar_id, uid, ics, id, revision, first_day, last_day)
             SELECT ?1, ?2, value ->> '$.uid', value ->> '$.ics', value ->> '$.id', value ->> '$.revision',
               value ->> '$.firstDay', value ->> '$.lastDay'
             FROM json_each(?3) AS input
             WHERE NOT EXISTS (
               SELECT 1 FROM calendar_moved_uids
               WHERE account_id = ?1 AND calendar_id = ?2 AND uid = input.value ->> '$.uid'
             )
             ON CONFLICT (account_id, calendar_id, uid) DO NOTHING RETURNING id`,
          )
          .bind(account, calendarId, chunk),
      ),
    );
    const imported = result.reduce((sum, item) => sum + item.results.length, 0);
    return {
      total,
      available: imported,
      existing: events.length - imported,
      imported,
      warnings,
    };
  }
  const known = events.length
    ? await db
        .prepare(
          `SELECT COUNT(*) AS total FROM json_each(?3) AS input
           WHERE EXISTS (
             SELECT 1 FROM calendar_events WHERE account_id = ?1 AND calendar_id = ?2 AND uid = input.value
           ) OR EXISTS (
             SELECT 1 FROM calendar_moved_uids WHERE account_id = ?1 AND calendar_id = ?2 AND uid = input.value
           )`,
        )
        .bind(
          account,
          calendarId,
          JSON.stringify(events.map((event) => event.uid)),
        )
        .first<number>("total")
    : 0;
  const existing = known ?? 0;
  return {
    total,
    available: events.length - existing,
    existing,
    imported: 0,
    warnings,
  };
};

const json = (value: unknown) =>
  HttpServerResponse.json(value, { headers: privateHeaders });
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });
const missing = () => jsonError(404, "Calendar not found.");
const readOnly = () => jsonError(409, "This calendar is read-only.");
const stale = () =>
  jsonError(409, "This event changed. Refresh the calendar and try again.");

export const calendarRoutes = (
  http: ReturnType<typeof authHttp>,
  env: PushEnv & CalendarFeedEnv,
) => {
  const db = env.DB;
  const session = Effect.gen(function* () {
    const auth = yield* AppAuth;
    return yield* auth.requireSession;
  });
  const handle = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((error) => {
        const tag =
          typeof error === "object" && error !== null && "_tag" in error
            ? error._tag
            : null;
        return tag === "AuthenticationRequired"
          ? jsonError(401, "Sign in required")
          : tag === "HookDenied"
            ? jsonError(403, "Request not allowed")
            : jsonError(503, "Calendar is unavailable. Try again.");
      }),
    );

  const importRoute = (commit: boolean) =>
    handle(
      http.protect(
        Effect.gen(function* () {
          const account = yield* session;
          const body = yield* importBody;
          if (
            body._tag === "None" ||
            new TextEncoder().encode(body.value.ics).byteLength >
              calendarImportLimit
          )
            return yield* jsonError(
              400,
              `Choose an .ics file up to ${calendarImportLimitLabel}.`,
            );
          const calendarId = body.value.calendarId ?? defaultCalendarId;
          const calendar = yield* Effect.tryPromise(() =>
            getCalendar(db, account.subjectId, calendarId),
          );
          if (!calendar) return yield* missing();
          if (calendar.subscription) return yield* readOnly();
          let parsed: ReturnType<typeof readCalendarImport>;
          try {
            parsed = readCalendarImport(body.value.ics);
          } catch (error) {
            return yield* jsonError(
              400,
              errorText(error, "Could not read this calendar file."),
            );
          }
          const report = yield* Effect.tryPromise(() =>
            importCalendar(db, account.subjectId, calendarId, parsed, commit),
          );
          return yield* json(report);
        }),
      ),
    );

  const writePreferences = (create: boolean) =>
    handle(
      http.protect(
        Effect.gen(function* () {
          const { subjectId } = yield* session;
          const { id } = yield* HttpRouter.params;
          if (!isCalendarId(id) || (create && id === defaultCalendarId))
            return yield* missing();
          const body = yield* preferencesBody;
          const name = body._tag === "Some" && calendarName(body.value.name);
          if (!name)
            return yield* jsonError(
              400,
              "Enter a calendar name up to 80 characters.",
            );
          const color = body._tag === "Some" ? body.value.color : undefined;
          if (color !== undefined && !isCalendarColor(color))
            return yield* jsonError(400, "Choose an opaque colour.");
          const normalizedColor = color?.toLowerCase();
          const nameKey = name.toLowerCase();
          yield* Effect.tryPromise(() => ensureDefaultCalendar(db, subjectId));
          const result = yield* Effect.tryPromise(() =>
            (create
              ? db
                  .prepare(
                    `INSERT INTO calendars (account_id, id, name, name_key, color)
                     VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id, name, color`,
                  )
                  .bind(
                    subjectId,
                    id,
                    name,
                    nameKey,
                    normalizedColor ?? defaultCalendarColor,
                  )
              : db
                  .prepare(
                    `UPDATE OR IGNORE calendars SET name = ?, name_key = ?, color = COALESCE(?, color)
                     WHERE account_id = ? AND id = ? AND feed_url IS NULL RETURNING id, name, color`,
                  )
                  .bind(name, nameKey, normalizedColor ?? null, subjectId, id)
            ).first<CalendarSummary>(),
          );
          if (result) return yield* json(result);
          const existing = yield* Effect.tryPromise(() =>
            getCalendar(db, subjectId, id),
          );
          if (existing?.subscription) return yield* readOnly();
          if (
            create &&
            existing?.name === name &&
            (normalizedColor === undefined ||
              existing.color === normalizedColor)
          )
            return yield* json(existing);
          if (!create && !existing) return yield* missing();
          return yield* jsonError(
            409,
            "A calendar with that name already exists.",
          );
        }),
      ),
    );

  return Layer.mergeAll(
    HttpRouter.add(
      "POST",
      calendarReplicaApi,
      handle(
        Effect.gen(function* () {
          const { subjectId } = yield* session;
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.headers[calendarReplicaAccountHeader] !== subjectId)
            return yield* jsonError(409, "The Calendar account changed.");
          const input = yield* replicaBody;
          if (input._tag === "None")
            return yield* jsonError(400, "Invalid Calendar replica request.");
          if (input.value.mode === "rank") {
            try {
              calendarTimeZone(input.value.zone);
            } catch {
              return yield* jsonError(400, "Choose a valid time zone.");
            }
          }
          const page = yield* Effect.tryPromise(async () => {
            if (input.value.mode === "checkpoint")
              await ensureDefaultCalendar(db, subjectId);
            return readCalendarReplicaPage(db, subjectId, input.value);
          });
          return yield* json(page);
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${calendarApi}/subscriptions/:id`,
      handle(
        http.protect(
          Effect.gen(function* () {
            const { subjectId } = yield* session;
            const { id } = yield* HttpRouter.params;
            if (!id || !uuid.test(id)) return yield* missing();
            const body = yield* subscriptionBody;
            const name = body._tag === "Some" && calendarName(body.value.name);
            if (!name)
              return yield* jsonError(
                400,
                "Enter a calendar name up to 80 characters.",
              );
            const url = body._tag === "Some" && calendarFeedUrl(body.value.url);
            if (!url)
              return yield* jsonError(
                400,
                "Enter a public HTTPS or webcal:// calendar URL.",
              );
            yield* Effect.tryPromise(() =>
              ensureDefaultCalendar(db, subjectId),
            );
            const sameFeed = yield* Effect.tryPromise(async () => {
              const result = await db
                .prepare(
                  `INSERT INTO calendars (account_id, id, name, name_key, feed_url, feed_next_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0) ON CONFLICT DO NOTHING`,
                )
                .bind(subjectId, id, name, name.toLowerCase(), url.href)
                .run();
              return (
                result.meta.changes > 0 ||
                Boolean(
                  await db
                    .prepare(
                      "SELECT 1 FROM calendars WHERE account_id = ? AND id = ? AND name = ? AND feed_url = ?",
                    )
                    .bind(subjectId, id, name, url.href)
                    .first(),
                )
              );
            });
            if (!sameFeed)
              return yield* jsonError(
                409,
                "That calendar name or ID is already in use.",
              );
            yield* Effect.tryPromise(() =>
              refreshCalendarSubscription(env, {
                account_id: subjectId,
                id,
              }),
            );
            const calendar = yield* Effect.tryPromise(() =>
              getCalendar(db, subjectId, id),
            );
            return calendar?.subscription
              ? yield* json(calendar)
              : yield* missing();
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      `${calendarApi}/subscriptions/:id`,
      handle(
        http.protect(
          Effect.gen(function* () {
            const { subjectId } = yield* session;
            const { id } = yield* HttpRouter.params;
            if (!id || !uuid.test(id)) return yield* missing();
            const result = yield* Effect.tryPromise(() =>
              db
                .prepare(
                  "DELETE FROM calendars WHERE account_id = ? AND id = ? AND feed_url IS NOT NULL",
                )
                .bind(subjectId, id)
                .run(),
            );
            return result.meta.changes ? noContent() : yield* missing();
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${calendarApi}/calendars/:id`,
      writePreferences(true),
    ),
    HttpRouter.add(
      "PUT",
      `${calendarApi}/calendars/:id`,
      writePreferences(false),
    ),
    HttpRouter.add(
      "GET",
      calendarApi,
      handle(
        Effect.gen(function* () {
          const account = yield* session;
          const input = yield* query;
          if (input._tag === "None")
            return yield* jsonError(400, "Choose a week and a time zone.");
          let range: ReturnType<typeof calendarRange>;
          try {
            range = calendarRange(
              input.value.start,
              calendarTimeZone(input.value.timeZone),
            );
          } catch {
            return yield* jsonError(400, "Choose a valid week and time zone.");
          }
          const { eventId, occurrence } = input.value;
          if (eventId) {
            const focusedDate = yield* Effect.tryPromise(async () => {
              const ics = await db
                .prepare(
                  "SELECT ics FROM calendar_events WHERE account_id = ? AND id = ? AND deleted = 0",
                )
                .bind(account.subjectId, eventId)
                .first<string>("ics");
              return ics
                ? calendarEventStartDay(ics, range.timeZone, occurrence)
                : null;
            });
            if (!focusedDate)
              return yield* jsonError(404, "This event is unavailable.");
            const focusedRange = calendarRange(
              calendarWeekStart(calendarDate(focusedDate)).toString(),
              range.timeZone,
            );
            const week = yield* Effect.tryPromise(() =>
              listCalendarWeek(env, account.subjectId, focusedRange),
            );
            if (
              !week.events.some(
                (event) =>
                  event.id === eventId &&
                  (occurrence === undefined || event.occurrence === occurrence),
              )
            )
              return yield* jsonError(404, "This event is unavailable.");
            return yield* json({ ...week, focusedDate });
          }
          const week = yield* Effect.tryPromise(() =>
            listCalendarWeek(env, account.subjectId, range),
          );
          return yield* json(week);
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${calendarApi}/export`,
      handle(
        Effect.gen(function* () {
          const account = yield* session;
          const query = yield* exportQuery;
          if (query._tag === "None") return yield* missing();
          const calendarId = query.value.calendarId ?? defaultCalendarId;
          const calendar = yield* Effect.tryPromise(() =>
            getCalendar(db, account.subjectId, calendarId),
          );
          if (!calendar) return yield* missing();
          const rows = yield* Effect.tryPromise(() =>
            loadRows(db, account.subjectId, calendarId),
          );
          return HttpServerResponse.text(
            combineCalendarEvents(
              rows.results.map((row) => row.ics),
              calendar.name,
            ),
            {
              contentType: "text/calendar; charset=utf-8",
              headers: {
                ...privateHeaders,
                "content-disposition": attachmentDisposition(
                  calendarExportName(calendar.name),
                ),
              },
            },
          );
        }),
      ),
    ),
    HttpRouter.add("POST", `${calendarApi}/import/preview`, importRoute(false)),
    HttpRouter.add("POST", `${calendarApi}/import`, importRoute(true)),
    HttpRouter.add(
      "PUT",
      `${calendarApi}/events/:id`,
      handle(
        http.protect(
          Effect.gen(function* () {
            const account = yield* session;
            const { id } = yield* HttpRouter.params;
            const input = yield* editBody;
            if (!id || !uuid.test(id) || input._tag === "None")
              return yield* jsonError(400, "Invalid event.");
            const { draft, revision, repeat, occurrence } = input.value;
            const row =
              revision === null
                ? null
                : yield* Effect.tryPromise(() =>
                    db
                      .prepare(
                        `SELECT e.uid, e.ics, e.revision, e.calendar_id, e.series_reminder,
                           c.feed_url IS NOT NULL AS read_only FROM calendar_events e
                         JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id
                         WHERE e.account_id = ? AND e.id = ? AND e.deleted = 0`,
                      )
                      .bind(account.subjectId, id)
                      .first<{
                        uid: string;
                        ics: string;
                        revision: string;
                        calendar_id: string;
                        series_reminder: number;
                        read_only: number;
                      }>(),
                  );
            if (row?.read_only) return yield* readOnly();
            if (revision !== null && row?.revision !== revision)
              return yield* stale();
            const calendarId =
              input.value.calendarId ?? row?.calendar_id ?? defaultCalendarId;
            if (
              occurrence !== undefined &&
              (!row || calendarId !== row.calendar_id)
            )
              return yield* jsonError(
                400,
                "Edit the entire series to change calendars.",
              );
            const calendar = yield* Effect.tryPromise(() =>
              getCalendar(db, account.subjectId, calendarId),
            );
            if (!calendar) return yield* missing();
            if (calendar.subscription) return yield* readOnly();
            const uid = row?.uid ?? `${id}@oneapp`;
            let next: ReturnType<typeof writeCalendarEvent>;
            try {
              next = writeCalendarEvent(draft, uid, row?.ics, {
                repeat,
                occurrence,
                seriesReminder: row?.series_reminder === 1,
              });
            } catch (error) {
              return yield* jsonError(
                400,
                errorText(error, "Check the event dates and title."),
              );
            }
            if (!next) return yield* jsonError(409, "This event is read-only.");
            const moving = row !== null && row.calendar_id !== calendarId;
            const changes = yield* Effect.tryPromise(async () => {
              const nextRevision = crypto.randomUUID();
              const values = [
                next.ics,
                nextRevision,
                next.remindAt,
                next.reminderEndsAt,
                Number(next.seriesReminder),
                nextSeriesRemindAt(next.ics, next.seriesReminder),
                next.firstDay,
                next.lastDay,
                calendarId,
                account.subjectId,
                id,
              ] as const;
              if (revision === null) {
                const result = await db
                  .prepare(
                    `INSERT INTO calendar_events (ics, revision, remind_at, reminder_ends_at,
                      series_reminder, series_remind_at, first_day, last_day, calendar_id, account_id, id, uid)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
                  )
                  .bind(...values, uid)
                  .run();
                return result.meta.changes;
              }
              const write = db
                .prepare(
                  `UPDATE OR IGNORE calendar_events SET ics = ?, revision = ?, remind_at = ?,
                    reminder_ends_at = ?, series_reminder = ?, series_remind_at = ?,
                    first_day = ?, last_day = ?, calendar_id = ?
                 WHERE account_id = ? AND id = ? AND revision = ? AND deleted = 0`,
                )
                .bind(...values, revision);
              if (!moving) return (await write.run()).meta.changes;
              // Keep the original calendar's import identity only when this
              // revision was actually moved. The event ID and outbox stay put.
              const [result] = await db.batch([
                write,
                db
                  .prepare(
                    `INSERT INTO calendar_moved_uids (account_id, calendar_id, uid)
                   SELECT ?, ?, ? WHERE EXISTS (
                     SELECT 1 FROM calendar_events WHERE account_id = ? AND id = ? AND revision = ?
                   ) ON CONFLICT DO NOTHING`,
                  )
                  .bind(
                    account.subjectId,
                    row.calendar_id,
                    uid,
                    account.subjectId,
                    id,
                    nextRevision,
                  ),
              ]);
              return result!.meta.changes;
            });
            if (changes) return noContent();
            if (moving) {
              const collision = yield* Effect.tryPromise(() =>
                db
                  .prepare(
                    "SELECT 1 FROM calendar_events WHERE account_id = ? AND calendar_id = ? AND uid = ?",
                  )
                  .bind(account.subjectId, calendarId, uid)
                  .first(),
              );
              if (collision)
                return yield* jsonError(
                  409,
                  "The destination calendar already has a copy of this event.",
                );
            }
            return yield* stale();
          }),
        ),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      `${calendarApi}/events/:id`,
      handle(
        http.protect(
          Effect.gen(function* () {
            const account = yield* session;
            const { id } = yield* HttpRouter.params;
            const request = yield* HttpServerRequest.HttpServerRequest;
            const revision = request.headers["if-match"];
            const input = yield* deleteQuery;
            if (
              !id ||
              !uuid.test(id) ||
              !revision ||
              !uuid.test(revision) ||
              input._tag === "None"
            )
              return yield* jsonError(400, "Invalid event.");
            const row = yield* Effect.tryPromise(() =>
              db
                .prepare(
                  `SELECT e.ics, e.revision, e.series_reminder, c.feed_url IS NOT NULL AS read_only
                   FROM calendar_events e JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id
                   WHERE e.account_id = ? AND e.id = ? AND e.deleted = 0`,
                )
                .bind(account.subjectId, id)
                .first<{
                  ics: string;
                  revision: string;
                  series_reminder: number;
                  read_only: number;
                }>(),
            );
            if (!row) return noContent();
            if (row.read_only) return yield* readOnly();
            if (row.revision !== revision) return yield* stale();
            const next = deleteCalendarEvent(row.ics, input.value.occurrence);
            if (!next) return yield* jsonError(409, "This event is read-only.");
            const result = yield* Effect.tryPromise(() => {
              const guard =
                "WHERE account_id = ? AND id = ? AND revision = ? AND deleted = 0";
              const write =
                next.ics === null
                  ? db
                      .prepare(
                        `UPDATE calendar_events SET ${calendarEventDeletion} ${guard}`,
                      )
                      .bind(account.subjectId, id, revision)
                  : db
                      .prepare(
                        `UPDATE calendar_events SET ics = ?, revision = ?, series_remind_at = ? ${guard}`,
                      )
                      .bind(
                        next.ics,
                        crypto.randomUUID(),
                        nextSeriesRemindAt(next.ics, row.series_reminder === 1),
                        account.subjectId,
                        id,
                        revision,
                      );
              return write.run();
            });
            return result.meta.changes ? noContent() : yield* stale();
          }),
        ),
      ),
    ),
  );
};
