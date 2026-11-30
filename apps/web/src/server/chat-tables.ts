import { sql } from "drizzle-orm";
import {
  integer,
  primaryKey,
  sqliteTable,
  sqliteView,
  text,
  unique,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";
import { teams, teamMemberships } from "./team-tables.ts";

export const chatChannels = sqliteTable(
  "chat_channels",
  {
    id: text().primaryKey().notNull(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    name: text().notNull(),
  },
  (table) => [unique().on(table.teamId, table.name)],
);

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    sequence: integer().notNull(),
    authorId: text("author_id")
      .notNull()
      .references(() => accounts.id),
    requestId: text("request_id").notNull(),
    body: text().notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.sequence] }),
    unique().on(table.channelId, table.authorId, table.requestId),
  ],
);

// Channel access policy shared by list, history, posting, and socket delivery.
export const chatChannelMembers = sqliteView("chat_channel_members", {
  channelId: text("channel_id").notNull(),
  accountId: text("account_id").notNull(),
}).as(sql`
  SELECT c.id AS channel_id, t.owner_id AS account_id
  FROM ${chatChannels} c JOIN ${teams} t ON t.id = c.team_id
  WHERE c.name = 'general'
  UNION ALL
  SELECT c.id, m.account_id
  FROM ${chatChannels} c JOIN ${teamMemberships} m ON m.team_id = c.team_id
  WHERE c.name = 'general' AND m.accepted_at IS NOT NULL
`);
