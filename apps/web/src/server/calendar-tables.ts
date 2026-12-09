import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  defaultCalendarColor,
  type CalendarSummary,
} from "../calendar-contract.ts";
import { accounts } from "./database.ts";
import { pushSubscriptions } from "./push-tables.ts";

export const calendars = sqliteTable(
  "calendars",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    id: text().notNull(),
    name: text().notNull(),
    nameKey: text("name_key").notNull(),
    color: text().notNull().default(defaultCalendarColor),
    feedUrl: text("feed_url"),
    feedUpdatedAt: integer("feed_updated_at"),
    feedNextAt: integer("feed_next_at"),
    feedInterval: integer("feed_interval"),
    feedFailures: integer("feed_failures").notNull().default(0),
    feedLease: text("feed_lease"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.id] }),
    uniqueIndex("calendar_name").on(table.accountId, table.nameKey),
    index("calendar_feed_due").on(table.feedNextAt),
  ],
);

type CalendarSummary = typeof CalendarSummary.Type;
export type CalendarSummaryRow = Pick<
  CalendarSummary,
  "id" | "name" | "color"
> & {
  read_only: number;
  feed_updated_at: number | null;
  feed_failures: number;
};
export const calendarSummary = ({
  id,
  name,
  color,
  read_only,
  feed_updated_at,
  feed_failures,
}: CalendarSummaryRow): CalendarSummary => ({
  id,
  name,
  color,
  ...(read_only
    ? {
        subscription: {
          lastUpdatedAt: feed_updated_at,
          refreshFailed: feed_failures > 0,
        },
      }
    : {}),
});

export const calendarEvents = sqliteTable(
  "calendar_events",
  {
    id: text().primaryKey(),
    accountId: text("account_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    uid: text().notNull(),
    ics: text().notNull(),
    revision: text().notNull(),
    firstDay: text("first_day"),
    lastDay: text("last_day"),
    remindAt: integer("remind_at"),
    reminderEndsAt: integer("reminder_ends_at"),
    seriesReminder: integer("series_reminder").notNull().default(0),
    seriesRemindAt: integer("series_remind_at"),
    deleted: integer().notNull().default(0),
  },
  (table) => [
    foreignKey({
      columns: [table.accountId, table.calendarId],
      foreignColumns: [calendars.accountId, calendars.id],
    }).onDelete("cascade"),
    uniqueIndex("calendar_event_uid").on(
      table.accountId,
      table.calendarId,
      table.uid,
    ),
    index("calendar_event_reminder").on(table.remindAt),
    index("calendar_series_reminder").on(table.seriesRemindAt),
    index("calendar_event_range").on(
      table.accountId,
      table.deleted,
      table.firstDay,
    ),
  ],
);

export const calendarEventDeletion =
  "deleted = 1, ics = '', remind_at = NULL, reminder_ends_at = NULL, series_reminder = 0, series_remind_at = NULL, first_day = NULL, last_day = NULL";

// Keep the receipt when the event is deleted, including by calendar removal.
export const calendarInvitations = sqliteTable(
  "calendar_invitations",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    organizer: text().notNull(),
    uid: text().notNull(),
    eventId: text("event_id").notNull(),
    sequence: integer(),
    dtstamp: text(),
    recurring: integer().notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.organizer, table.uid] }),
  ],
);

// A replay into the former calendar must not recreate an event that moved.
export const calendarMovedUids = sqliteTable(
  "calendar_moved_uids",
  {
    accountId: text("account_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    uid: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.calendarId, table.uid] }),
    foreignKey({
      columns: [table.accountId, table.calendarId],
      foreignColumns: [calendars.accountId, calendars.id],
    }).onDelete("cascade"),
  ],
);

export const calendarPushOutbox = sqliteTable(
  "calendar_push_outbox",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => calendarEvents.id, { onDelete: "cascade" }),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    remindAt: integer("remind_at").notNull(),
    occurrence: text().notNull().default(""),
    expiresAt: integer("expires_at").notNull(),
    nextAttemptAt: integer("next_attempt_at").notNull(),
    attempts: integer().notNull().default(0),
    lease: text(),
    completedAt: integer("completed_at"),
  },
  (table) => [
    primaryKey({
      columns: [
        table.eventId,
        table.subscriptionId,
        table.remindAt,
        table.occurrence,
      ],
    }),
    index("calendar_push_pending").on(table.completedAt, table.nextAttemptAt),
    index("calendar_push_expiry").on(table.expiresAt),
  ],
);

export const calendarRowChunks = (rows: readonly object[]) => {
  const chunks: string[] = [];
  const encoder = new TextEncoder();
  let entries: string[] = [];
  let bytes = 0;
  for (const row of rows) {
    const json = JSON.stringify(row);
    const length = encoder.encode(json).byteLength + 1;
    if (entries.length && bytes + length > 96 * 1024) {
      chunks.push(`[${entries.join(",")}]`);
      entries = [];
      bytes = 0;
    }
    entries.push(json);
    bytes += length;
  }
  if (entries.length) chunks.push(`[${entries.join(",")}]`);
  return chunks;
};

// Each account has its own checkpoint. The change index keeps the newest
// version of each resource, including tombstones for physically removed rows.
export const calendarReplicaClocks = sqliteTable("calendar_replica_clocks", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  version: integer().notNull(),
});

export const calendarReplicaChanges = sqliteTable(
  "calendar_replica_changes",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    resource: text().notNull(),
    id: text().notNull(),
    version: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.resource, table.id] }),
    index("calendar_replica_version").on(table.accountId, table.version),
  ],
);
