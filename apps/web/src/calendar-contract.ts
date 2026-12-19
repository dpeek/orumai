import { workspacePath } from "@orumai/core";
import { Option, Schema } from "effect";
import { Route } from "effect/ui";

export const calendarPath = `${workspacePath}/calendar`;
export const calendarApi = "/api/calendar";
export const calendarImportLimit = 2 * 1024 * 1024;
export const calendarImportLimitLabel = `${calendarImportLimit / (1024 * 1024)} MiB`;
export const calendarReminderMinutes = 10;
export const defaultCalendarId = "default";
export const defaultCalendarName = "Personal";
export const defaultCalendarColor = "#4b43ad";
export const calendarNameLimit = 80;
export const calendarFeedUrlLimit = 4096;
export const calendarExportName = (name: string) =>
  (name
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "_")
    .replace(/^[.]+|[. ]+$/gu, "")
    .toWellFormed() || "orumai-calendar") + ".ics";

export const CalendarId = Schema.String.check(
  Schema.isPattern(
    /^(?:default|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/u,
  ),
);
export const CalendarEventId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u),
);
export const CalendarOccurrenceKey = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z?)?$/u),
);
export const CalendarEventTarget = Schema.Struct({
  eventId: CalendarEventId,
  occurrence: Schema.optionalKey(CalendarOccurrenceKey),
});
export const CalendarRoute = Schema.Struct({
  eventId: Schema.optionalKey(CalendarEventId),
  occurrence: Schema.optionalKey(CalendarOccurrenceKey),
});
const calendarRoutes = Route.union({
  Schedule: Route.make(calendarPath),
  Event: Route.make(`${calendarPath}/event/:eventId`, {
    params: { eventId: CalendarEventId },
  }),
  Occurrence: Route.make(`${calendarPath}/event/:eventId/:occurrence`, {
    params: { eventId: CalendarEventId, occurrence: CalendarOccurrenceKey },
  }),
});

// The push worker validates the literal occurrence key in these paths.
export const calendarEventPath = (id: string, occurrence?: string) =>
  `${calendarPath}/event/${id}${occurrence ? `/${occurrence}` : ""}`;
export const isLegacyCalendarPath = (pathname: string) => {
  const prefix = `${calendarPath}/`;
  const path = pathname.replace(/\/$/u, "");
  return (
    path.startsWith(prefix) && Schema.is(CalendarId)(path.slice(prefix.length))
  );
};

export const calendarRouteFor = (
  pathname: string,
): typeof CalendarRoute.Type | null => {
  if (pathname.includes("//")) return null;
  const route = Option.getOrNull(calendarRoutes.parse(pathname));
  return route?.params ?? null;
};

export const CalendarColor = Schema.String.check(
  Schema.isPattern(/^#[0-9a-f]{6}$/iu),
);
export const CalendarSummary = Schema.Struct({
  id: CalendarId,
  name: Schema.String,
  color: CalendarColor,
  subscription: Schema.optionalKey(
    Schema.Struct({
      lastUpdatedAt: Schema.NullOr(Schema.Number),
      refreshFailed: Schema.Boolean,
    }),
  ),
});
export const CalendarSubscriptionWrite = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(calendarNameLimit)),
  url: Schema.String.check(Schema.isMaxLength(calendarFeedUrlLimit)),
});
export const CalendarPreferencesWrite = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(calendarNameLimit)),
  color: Schema.optional(Schema.String),
});

const text = (limit: number) => Schema.String.check(Schema.isMaxLength(limit));
export const CalendarDraft = Schema.Struct({
  title: text(250),
  location: text(500),
  description: text(8000),
  allDay: Schema.Boolean,
  start: text(32),
  end: text(32),
  timeZone: text(100),
  reminder: Schema.Boolean,
});
export type CalendarDraft = typeof CalendarDraft.Type;

export const CalendarFrequency = Schema.Literals([
  "daily",
  "weekly",
  "monthly",
]);
export const CalendarRepeat = Schema.Struct({
  frequency: CalendarFrequency,
  until: Schema.NullOr(text(10)),
});
export type CalendarRepeat = typeof CalendarRepeat.Type;

export const CalendarOccurrence = Schema.Struct({
  id: Schema.String,
  calendarId: CalendarId,
  occurrence: Schema.String,
  title: Schema.String,
  location: Schema.String,
  description: Schema.String,
  allDay: Schema.Boolean,
  start: Schema.String,
  end: Schema.String,
  recurring: Schema.Boolean,
  draft: Schema.NullOr(CalendarDraft),
  series: Schema.optional(
    Schema.Struct({ draft: CalendarDraft, repeat: CalendarRepeat }),
  ),
  revision: Schema.String,
});
export type CalendarOccurrence = typeof CalendarOccurrence.Type;

export const CalendarWeek = Schema.Struct({
  calendars: Schema.Array(CalendarSummary),
  events: Schema.Array(CalendarOccurrence),
  incomplete: Schema.Boolean,
  remindersAvailable: Schema.Boolean,
  focusedDate: Schema.optionalKey(Schema.String),
});
export const CalendarImportReport = Schema.Struct({
  total: Schema.Number,
  available: Schema.Number,
  existing: Schema.Number,
  imported: Schema.Number,
  warnings: Schema.Array(Schema.String),
});

export const CalendarWrite = Schema.Struct({
  calendarId: Schema.optional(CalendarId),
  draft: CalendarDraft,
  revision: Schema.NullOr(Schema.String),
  repeat: Schema.optional(Schema.NullOr(CalendarRepeat)),
  occurrence: Schema.optional(CalendarOccurrenceKey),
});

export const calendarReplicaApi = `${calendarApi}/replica`;
export const calendarReplicaAccountHeader = "x-orumai-calendar-account";
export const calendarReplicaPageRecords = 24;
export const calendarReplicaPageBytes = 192 * 1024;
// Count Unicode code points, the same unit SQLite uses for TEXT substr().
export const calendarReplicaFragment = 24 * 1024;

export const CalendarReplicaRecord = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("calendar"),
    calendar: CalendarSummary,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    id: CalendarEventId,
    version: Schema.Natural,
    calendarId: CalendarId,
    revision: Schema.String,
    remindAt: Schema.NullOr(Schema.Number),
    seriesReminder: Schema.Int,
    firstDay: Schema.NullOr(Schema.String),
    lastDay: Schema.NullOr(Schema.String),
    offset: Schema.Natural,
    ics: Schema.String,
    more: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("removed"),
    resource: Schema.Literals(["calendar", "event"]),
    id: CalendarId,
  }),
]);
export type CalendarReplicaRecord = typeof CalendarReplicaRecord.Type;

export const CalendarReplicaRank = Schema.Struct({
  id: CalendarEventId,
  phase: Schema.Literals([0, 1]),
  time: Schema.Int,
});
export type CalendarReplicaRank = typeof CalendarReplicaRank.Type;

export const CalendarReplicaRequest = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("checkpoint") }),
  Schema.Struct({
    mode: Schema.Literal("rank"),
    checkpoint: Schema.Natural,
    at: Schema.Natural,
    zone: text(100),
    after: Schema.Union([Schema.Literal(""), CalendarEventId]),
  }),
  Schema.Struct({
    mode: Schema.Literal("snapshot"),
    checkpoint: Schema.Natural,
    resource: Schema.Literals(["calendar", "event"]),
    after: Schema.Union([Schema.Literal(""), CalendarId]),
    ids: Schema.Array(CalendarEventId).check(
      Schema.isMaxLength(calendarReplicaPageRecords),
    ),
    offset: Schema.Natural,
  }),
  Schema.Struct({
    mode: Schema.Literal("changes"),
    checkpoint: Schema.Natural,
    after: Schema.Natural,
    offset: Schema.Natural,
  }),
]);
export type CalendarReplicaRequest = typeof CalendarReplicaRequest.Type;

export const CalendarReplicaPage = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("checkpoint"),
    checkpoint: Schema.Natural,
    at: Schema.Natural,
  }),
  Schema.Struct({
    mode: Schema.Literal("rank"),
    ranks: Schema.Array(CalendarReplicaRank),
    next: Schema.NullOr(CalendarEventId),
  }),
  Schema.Struct({
    mode: Schema.Literal("snapshot"),
    records: Schema.Array(CalendarReplicaRecord),
    next: Schema.NullOr(CalendarId),
  }),
  Schema.Struct({
    mode: Schema.Literal("changes"),
    records: Schema.Array(CalendarReplicaRecord),
    next: Schema.NullOr(Schema.Natural),
  }),
]);
export type CalendarReplicaPage = typeof CalendarReplicaPage.Type;
