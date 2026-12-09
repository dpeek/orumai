import {
  markBrowserSessionChanged,
  readSessionChange,
} from "./browser-session-change.ts";
import {
  calendarReplicaFragment,
  calendarReplicaPageRecords,
  type CalendarReplicaPage,
  type CalendarReplicaRecord,
  type CalendarReplicaRequest,
  type CalendarSummary,
} from "./calendar-contract.ts";
import {
  calendarDays,
  calendarDate,
  calendarWeekStart,
} from "./calendar-time.ts";
import { browserCacheStore, requestResult } from "./replica-cache.ts";
import {
  calendarEventStartDay,
  calendarOccurrences,
  calendarRange,
  type CalendarEventRow,
} from "./server/calendar-ical.ts";

const withStore = browserCacheStore("orumai-calendar-v1");
const accessKey = "access";
export const calendarAccessDuration = 24 * 60 * 60_000;
type Access = { accountId: string; epoch: string; authorizedAt: number };
const access = (store: IDBObjectStore): Promise<Access | undefined> =>
  requestResult(store.get(accessKey));
const usable = (lease: Access | undefined): lease is Access =>
  !!lease &&
  lease.epoch === readSessionChange() &&
  lease.authorizedAt <= Date.now() &&
  Date.now() < lease.authorizedAt + calendarAccessDuration;

export const readCalendarAccess = () =>
  withStore("readonly", async (store) => {
    const lease = await access(store);
    return usable(lease) ? lease : null;
  });

export const authorizeCalendar = (
  accountId: string | null,
  epoch: string | null,
  authorizedAt: number,
) =>
  withStore("readwrite", async (store) => {
    const previous = await access(store);
    if (epoch !== readSessionChange()) return false;
    if (previous?.epoch === epoch && previous.accountId !== accountId)
      epoch = markBrowserSessionChanged();
    if (
      !accountId ||
      previous?.accountId !== accountId ||
      previous.epoch !== epoch
    )
      await requestResult(store.clear());
    if (accountId && epoch !== null)
      await requestResult(
        store.put(
          {
            accountId,
            epoch,
            authorizedAt:
              previous?.accountId === accountId && previous.epoch === epoch
                ? Math.max(authorizedAt, previous.authorizedAt)
                : authorizedAt,
          } satisfies Access,
          accessKey,
        ),
      );
    return true;
  });

export const clearCalendarCache = (keep?: string) =>
  withStore("readwrite", async (store) => {
    const previous = await access(store);
    if (
      !keep ||
      previous?.accountId !== keep ||
      previous.epoch !== readSessionChange()
    )
      await requestResult(store.clear());
  });

export const CalendarCoverage = ["upcoming", "history", "complete"] as const;
export type CalendarCoverage = (typeof CalendarCoverage)[number];
type Position =
  | { phase: "start" }
  | {
      phase: "calendars";
      checkpoint: number;
      at: number;
      zone: string;
      after: string;
    }
  | {
      phase: "rank";
      checkpoint: number;
      at: number;
      zone: string;
      after: string;
    }
  | { phase: "events"; checkpoint: number; offset: number }
  | { phase: "ready"; version: number }
  | { phase: "changes"; checkpoint: number; after: number; offset: number };
type Entry = { token: string; position: Position };
const initial: Entry = { token: "", position: { phase: "start" } };
const coverage = (position: Position, upcoming: boolean): CalendarCoverage =>
  position.phase === "ready" || position.phase === "changes"
    ? "complete"
    : position.phase === "events" && !upcoming
      ? "history"
      : "upcoming";
type RankKey = [string, "rank", 0 | 1, number, string];
export type CalendarDownload = {
  epoch: string;
  entry: Entry;
  request: CalendarReplicaRequest;
  ranks: readonly RankKey[];
  coverage: CalendarCoverage;
  next?: Position;
};
const range = (...prefix: IDBValidKey[]) =>
  IDBKeyRange.bound(prefix, [...prefix, []]);
const statusKey = (account: string) => [account, "status"];
const positionKey = (account: string) => [account, "position"];
const eventKey = (account: string, id: string) => [account, "event", id];
const spanKey = (account: string, firstDay: string | null, id: string) => [
  account,
  "span",
  firstDay ?? "",
  id,
];
const fragmentRange = (account: string) => range(account, "fragment");
type Event = Omit<
  Extract<CalendarReplicaRecord, { kind: "event" }>,
  "more" | "offset" | "kind"
>;

export const nextCalendarDownload = (
  account: string,
): Promise<CalendarDownload | null> =>
  withStore("readonly", async (store) => {
    const lease = await access(store);
    if (!usable(lease) || lease.accountId !== account) return null;
    const entry: Entry =
      (await requestResult(store.get(positionKey(account)))) ?? initial;
    const { position } = entry;
    const ranks =
      position.phase === "events"
        ? ((await requestResult(
            store.getAllKeys(
              range(account, "rank"),
              calendarReplicaPageRecords,
            ),
          )) as RankKey[])
        : [];
    const status = coverage(position, ranks[0]?.[2] === 0);
    const plan = { epoch: lease.epoch, entry, ranks, coverage: status };
    switch (position.phase) {
      case "start":
      case "ready":
        return { ...plan, request: { mode: "checkpoint" } };
      case "calendars":
        return {
          ...plan,
          request: {
            mode: "snapshot",
            resource: "calendar",
            checkpoint: position.checkpoint,
            ids: [],
            after: position.after,
            offset: 0,
          },
        };
      case "rank":
        return { ...plan, request: { ...position, mode: "rank" } };
      case "events":
        return {
          ...plan,
          request: {
            mode: "snapshot",
            resource: "event",
            checkpoint: position.checkpoint,
            ids: ranks.map((key) => key[4]),
            after: "",
            offset: position.offset,
          },
          ...(ranks.length
            ? {}
            : { next: { phase: "ready", version: position.checkpoint } }),
        };
      case "changes":
        return { ...plan, request: { ...position, mode: "changes" } };
    }
  });

const deleteEvent = async (
  store: IDBObjectStore,
  account: string,
  id: string,
) => {
  const previous: Event | undefined = await requestResult(
    store.get(eventKey(account, id)),
  );
  if (previous) store.delete(spanKey(account, previous.firstDay, id));
  store.delete(eventKey(account, id));
};

const commitRecords = async (
  store: IDBObjectStore,
  account: string,
  records: readonly CalendarReplicaRecord[],
) => {
  let offset = 0;
  for (const record of records) {
    if (record.kind === "calendar") {
      store.put(record.calendar, [account, "calendar", record.calendar.id]);
    } else if (record.kind === "removed") {
      if (record.resource === "event")
        await deleteEvent(store, account, record.id);
      else store.delete([account, "calendar", record.id]);
    } else {
      if (!record.offset) store.delete(fragmentRange(account));
      if (record.more) {
        store.put(record.ics, [account, "fragment", record.offset]);
        // Every nonfinal chunk has the agreed number of code points.
        offset = record.offset + calendarReplicaFragment;
      } else {
        const { kind, more, offset, ...event } = record;
        const prefix: string[] = offset
          ? await requestResult(store.getAll(fragmentRange(account)))
          : [];
        store.delete(fragmentRange(account));
        await deleteEvent(store, account, event.id);
        store.put(
          { ...event, ics: prefix.join("") + event.ics } satisfies Event,
          eventKey(account, event.id),
        );
        store.put(
          { id: event.id, lastDay: event.lastDay },
          spanKey(account, event.firstDay, event.id),
        );
      }
    }
  }
  if (!offset && records.length) store.delete(fragmentRange(account));
  return offset;
};

export const commitCalendarDownload = (
  account: string,
  download: CalendarDownload,
  page: CalendarReplicaPage | null,
  signal: AbortSignal,
  zone: string,
) =>
  withStore("readwrite", async (store) => {
    const lease = await access(store);
    const entry: Entry =
      (await requestResult(store.get(positionKey(account)))) ?? initial;
    if (
      signal.aborted ||
      !usable(lease) ||
      lease.accountId !== account ||
      lease.epoch !== download.epoch ||
      entry.token !== download.entry.token
    )
      return null;
    const position = entry.position;
    let next = download.next;
    if (page?.mode === "checkpoint") {
      if (position.phase === "start")
        next = {
          phase: "calendars",
          checkpoint: page.checkpoint,
          at: page.at,
          zone,
          after: "",
        };
      if (position.phase === "ready" && page.checkpoint > position.version)
        next = {
          phase: "changes",
          checkpoint: page.checkpoint,
          after: position.version + 1,
          offset: 0,
        };
      if (!next) return download.coverage;
    } else if (page?.mode === "rank" && position.phase === "rank") {
      for (const rank of page.ranks)
        store.put(1, [account, "rank", rank.phase, rank.time, rank.id]);
      next =
        page.next === null
          ? { phase: "events", checkpoint: position.checkpoint, offset: 0 }
          : { ...position, after: page.next };
    } else if (page?.mode === "snapshot" && position.phase === "calendars") {
      await commitRecords(store, account, page.records);
      next =
        page.next === null
          ? { ...position, phase: "rank", after: "" }
          : { ...position, after: page.next };
    } else if (page?.mode === "snapshot" && position.phase === "events") {
      const offset = await commitRecords(store, account, page.records);
      const delivered = page.records.length - Number(offset !== 0);
      for (const key of download.ranks.slice(0, delivered)) store.delete(key);
      next = { ...position, offset };
    } else if (page?.mode === "changes" && position.phase === "changes") {
      const offset = await commitRecords(store, account, page.records);
      if (page.next === null) store.delete(fragmentRange(account));
      next =
        page.next === null
          ? { phase: "ready", version: position.checkpoint }
          : { ...position, after: page.next, offset };
    }
    if (!next) throw new Error("Unexpected Calendar replica page");
    const upcoming =
      next.phase === "events" &&
      (await requestResult(store.count(range(account, "rank", 0)))) > 0;
    const status = coverage(next, upcoming);
    store.put(status, statusKey(account));
    store.put(
      { position: next, token: crypto.randomUUID() } satisfies Entry,
      positionKey(account),
    );
    return status;
  });

export const readCalendarWeek = async (
  account: string,
  start: string,
  zone: string,
  target?: { eventId: string; occurrence?: string },
) => {
  const saved = await withStore("readonly", async (store) => {
    const lease = await access(store);
    if (!usable(lease) || lease.accountId !== account) return null;
    const focused: Event | undefined = target
      ? await requestResult(store.get(eventKey(account, target.eventId)))
      : undefined;
    let focusedDate: string | null = null;
    if (focused) {
      try {
        focusedDate = calendarEventStartDay(
          focused.ics,
          zone,
          target?.occurrence,
        );
      } catch {
        /* The regular week can still be opened. */
      }
    }
    const week = calendarRange(
      focusedDate
        ? calendarWeekStart(calendarDate(focusedDate)).toString()
        : start,
      zone,
    );
    const spans: { id: string; lastDay: string | null }[] = await requestResult(
      store.getAll(
        IDBKeyRange.bound(
          [account, "span"],
          [account, "span", calendarDays(week.end, 1), []],
        ),
      ),
    );
    const first = calendarDays(week.start, -1);
    const [rows, calendars, status] = await Promise.all([
      Promise.all(
        spans
          .filter((span) => !span.lastDay || span.lastDay >= first)
          .map(
            ({ id }) =>
              requestResult(store.get(eventKey(account, id))) as Promise<Event>,
          ),
      ),
      requestResult(store.getAll(range(account, "calendar"))) as Promise<
        (typeof CalendarSummary.Type)[]
      >,
      requestResult(store.get(statusKey(account))) as Promise<
        CalendarCoverage | undefined
      >,
    ]);
    return { lease, rows, calendars, status, focusedDate, week };
  });
  if (!saved || !usable(saved.lease)) return null;
  const events = [];
  let incomplete = false;
  for (const row of saved.rows) {
    try {
      const event: CalendarEventRow = {
        ...row,
        calendar_id: row.calendarId,
        remind_at: row.remindAt,
        series_reminder: row.seriesReminder,
        read_only: Number(
          saved.calendars.some(
            (calendar) =>
              calendar.id === row.calendarId && calendar.subscription,
          ),
        ),
      };
      const result = calendarOccurrences(event, saved.week);
      events.push(...result.events);
      incomplete ||= result.incomplete;
    } catch {
      incomplete = true;
    }
  }
  if (!usable(saved.lease)) return null;
  return {
    coverage: saved.status ?? "upcoming",
    week: {
      calendars: saved.calendars,
      events: events.sort(
        (a, b) =>
          Number(b.allDay) - Number(a.allDay) ||
          a.start.localeCompare(b.start) ||
          a.title.localeCompare(b.title),
      ),
      incomplete,
      remindersAvailable: false,
      ...(saved.focusedDate ? { focusedDate: saved.focusedDate } : {}),
    },
  } as const;
};
