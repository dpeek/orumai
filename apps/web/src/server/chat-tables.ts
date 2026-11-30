import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  sqliteView,
  text,
  unique,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";

export const chatChannels = sqliteTable("chat_channels", {
  id: text().primaryKey().notNull(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => accounts.id),
  name: text().notNull(),
});

export const chatChannelMemberships = sqliteTable(
  "chat_channel_memberships",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.accountId] }),
    index("chat_channel_memberships_account_id").on(table.accountId),
  ],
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
  SELECT id AS channel_id, owner_id AS account_id FROM ${chatChannels}
  UNION ALL
  SELECT channel_id, account_id FROM ${chatChannelMemberships}
`);
