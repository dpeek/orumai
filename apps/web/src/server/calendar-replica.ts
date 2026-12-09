import type { D1Database } from "@cloudflare/workers-types";
import {
  calendarReplicaFragment,
  calendarReplicaPageBytes,
  calendarReplicaPageRecords,
  type CalendarReplicaPage,
  type CalendarReplicaRecord,
  type CalendarReplicaRequest,
} from "../calendar-contract.ts";
import { calendarTimeZone } from "../calendar-time.ts";
import { calendarSummary, type CalendarSummaryRow } from "./calendar-tables.ts";
import { calendarReplicaPriority } from "./calendar-ical.ts";

const candidates = `FROM calendar_replica_changes r
  LEFT JOIN calendar_events e ON r.resource = 'event' AND e.account_id = r.account_id
    AND e.id = r.id AND e.deleted = 0
  LEFT JOIN calendars c ON r.resource = 'calendar' AND c.account_id = r.account_id AND c.id = r.id
  WHERE r.account_id = ?`;

type Row = {
  version: number;
  id: string;
  resource: "event" | "calendar";
  name: string | null;
  color: string;
  read_only: number;
  feed_updated_at: number | null;
  feed_failures: number;
  calendarId: string | null;
  revision: string;
  remindAt: number | null;
  seriesReminder: number;
  firstDay: string | null;
  lastDay: string | null;
  ics: string | null;
  more: number;
};

const fields = `r.version, r.id, r.resource, c.name, c.color,
  c.feed_url IS NOT NULL AS read_only, c.feed_updated_at, c.feed_failures,
  e.calendar_id AS calendarId, e.revision, e.remind_at AS remindAt,
  e.series_reminder AS seriesReminder, e.first_day AS firstDay, e.last_day AS lastDay`;

const encode = new TextEncoder();
const boundedRecords = (rows: readonly Row[], offset: number) => {
  const records: CalendarReplicaRecord[] = [];
  let bytes = 1024; // Envelope, cursor and JSON delimiters.
  let last: Row | undefined;
  for (const row of rows) {
    const record: CalendarReplicaRecord =
      row.resource === "calendar" && row.name !== null
        ? {
            kind: "calendar",
            calendar: calendarSummary(row as CalendarSummaryRow),
          }
        : row.ics === null || row.calendarId === null
          ? { kind: "removed", resource: row.resource, id: row.id }
          : {
              kind: "event",
              id: row.id,
              version: row.version,
              calendarId: row.calendarId,
              revision: row.revision,
              remindAt: row.remindAt,
              seriesReminder: row.seriesReminder,
              firstDay: row.firstDay,
              lastDay: row.lastDay,
              ics: row.ics,
              offset: last ? 0 : offset,
              more: row.more === 1,
            };
    bytes += encode.encode(JSON.stringify(record)).byteLength + 1;
    if (bytes > calendarReplicaPageBytes) break;
    records.push(record);
    last = row;
    if (record.kind === "event" && record.more) break;
  }
  return { records, last };
};

export const readCalendarReplicaPage = async (
  db: D1Database,
  account: string,
  input: CalendarReplicaRequest,
): Promise<CalendarReplicaPage> => {
  if (input.mode === "checkpoint") {
    const checkpoint = await db
      .prepare(
        "SELECT version FROM calendar_replica_clocks WHERE account_id = ?",
      )
      .bind(account)
      .first<number>("version");
    return { mode: "checkpoint", checkpoint: checkpoint ?? 0, at: Date.now() };
  }
  if (input.mode === "rank") {
    const zone = calendarTimeZone(input.zone);
    const { results } = await db
      .prepare(
        `SELECT r.id, length(CAST(e.ics AS BLOB)) AS bytes, e.first_day IS NULL AS recurring ${candidates}
       AND r.resource = 'event' AND r.version <= ? AND r.id > ? AND e.id IS NOT NULL
       ORDER BY r.id LIMIT ?`,
      )
      .bind(
        account,
        input.checkpoint,
        input.after,
        calendarReplicaPageRecords + 1,
      )
      .all<{ id: string; bytes: number; recurring: number }>();
    let size = 0;
    let recurringCount = 0;
    const batch = results
      .slice(0, calendarReplicaPageRecords)
      .filter(({ bytes, recurring }, index) => {
        size += bytes;
        recurringCount += recurring;
        // A single D1 row can be up to 2 MB.
        return index === 0 || (size <= 256 * 1024 && recurringCount <= 4);
      });
    if (!batch.length) return { mode: "rank", ranks: [], next: null };
    const { results: definitions } = await db
      .prepare(
        `SELECT r.id, e.ics ${candidates}
       AND r.resource = 'event' AND r.version <= ? AND r.id IN (${batch.map(() => "?").join(",")})
       AND e.id IS NOT NULL`,
      )
      .bind(account, input.checkpoint, ...batch.map(({ id }) => id))
      .all<{ id: string; ics: string }>();
    return {
      mode: "rank",
      ranks: definitions.map(({ id, ics }) => {
        try {
          return { id, ...calendarReplicaPriority(ics, input.at, zone) };
        } catch {
          return { id, phase: 1, time: 0 };
        }
      }),
      next: results.length > batch.length ? batch.at(-1)!.id : null,
    };
  }

  if (input.mode === "snapshot" && input.resource === "calendar") {
    const { results } = await db
      .prepare(
        `SELECT ${fields}, NULL AS ics, 0 AS more ${candidates}
       AND r.resource = 'calendar' AND r.version <= ? AND r.id > ? AND c.id IS NOT NULL
       ORDER BY r.id LIMIT ?`,
      )
      .bind(
        account,
        input.checkpoint,
        input.after,
        calendarReplicaPageRecords + 1,
      )
      .all<Row>();
    const { records, last } = boundedRecords(
      results.slice(0, calendarReplicaPageRecords),
      0,
    );
    return {
      mode: "snapshot",
      records,
      next: results.length > records.length ? last!.id : null,
    };
  }

  if (input.mode === "snapshot") {
    if (!input.ids.length) return { mode: "snapshot", records: [], next: null };
    const start = `(CASE WHEN r.id = ?1 THEN ?2 ELSE 0 END)`;
    const { results } = await db
      .prepare(
        `SELECT ${fields}, substr(e.ics, ${start} + 1, ${calendarReplicaFragment}) AS ics,
        length(e.ics) > ${start} + ${calendarReplicaFragment} AS more
       ${candidates.replace("r.account_id = ?", "r.account_id = ?3")}
       AND r.resource = 'event' AND r.version <= ?4 AND r.id IN (${input.ids.map(() => "?").join(",")})`,
      )
      .bind(input.ids[0], input.offset, account, input.checkpoint, ...input.ids)
      .all<Row>();
    const rows = new Map(results.map((row) => [row.id, row]));
    const { records } = boundedRecords(
      input.ids.map(
        (id) => rows.get(id) ?? ({ id, resource: "event", ics: null } as Row),
      ),
      input.offset,
    );
    return { mode: "snapshot", records, next: null };
  }

  // Keep the active version in the selection while transferring its fragments.
  // If another write replaced it, the first new version starts at offset zero.
  const start = `(CASE WHEN r.version = ?2 THEN ?3 ELSE 0 END)`;
  const { results } = await db
    .prepare(
      `SELECT ${fields}, substr(e.ics, ${start} + 1, ${calendarReplicaFragment}) AS ics,
      length(e.ics) > ${start} + ${calendarReplicaFragment} AS more
     ${candidates.replace("r.account_id = ?", "r.account_id = ?1")}
     AND r.version >= ?2 AND r.version <= ?4 ORDER BY r.version LIMIT ?5`,
    )
    .bind(
      account,
      input.after,
      input.offset,
      input.checkpoint,
      calendarReplicaPageRecords + 1,
    )
    .all<Row>();
  // The cursor is inclusive. A deleted or superseded active version has no row.
  const offset = results[0]?.version === input.after ? input.offset : 0;
  const { records, last } = boundedRecords(
    results.slice(0, calendarReplicaPageRecords),
    offset,
  );
  const partial = records.at(-1);
  return {
    mode: "changes",
    records,
    next:
      last &&
      (results.length > records.length ||
        (partial?.kind === "event" && partial.more))
        ? last.version + Number(!(partial?.kind === "event" && partial.more))
        : null,
  };
};
