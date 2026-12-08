import { sql } from "drizzle-orm";
import {
  check,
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

export const chatConversations = sqliteTable(
  "chat_conversations",
  {
    id: text().primaryKey().notNull(),
    lastSequence: integer("last_sequence").notNull().default(0),
    channelId: text("channel_id")
      .unique()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    participantOneId: text("participant_one_id").references(() => accounts.id),
    participantTwoId: text("participant_two_id").references(() => accounts.id),
  },
  (table) => [
    check(
      "chat_conversation_type",
      sql`(${table.channelId} IS NOT NULL AND ${table.channelId} = ${table.id}
         AND ${table.participantOneId} IS NULL AND ${table.participantTwoId} IS NULL)
        OR (${table.channelId} IS NULL
         AND ${table.participantOneId} IS NOT NULL AND ${table.participantTwoId} IS NOT NULL
         AND ${table.participantOneId} < ${table.participantTwoId})`,
    ),
    unique().on(table.participantOneId, table.participantTwoId),
    index("chat_conversations_participant_two").on(table.participantTwoId),
  ],
);

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    sequence: integer().notNull(),
    authorId: text("author_id")
      .notNull()
      .references(() => accounts.id),
    requestId: text("request_id").notNull(),
    body: text().notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.sequence] }),
    unique().on(table.conversationId, table.authorId, table.requestId),
  ],
);

// Channel management is scoped to channel owners and explicit members.
export const chatChannelMembers = sqliteView("chat_channel_members", {
  channelId: text("channel_id").notNull(),
  accountId: text("account_id").notNull(),
}).as(sql`
  SELECT id AS channel_id, owner_id AS account_id FROM ${chatChannels}
  UNION ALL
  SELECT channel_id, account_id FROM ${chatChannelMemberships}
`);

// Conversation access shared by history, posting, and socket delivery.
export const chatConversationMembers = sqliteView("chat_conversation_members", {
  conversationId: text("conversation_id").notNull(),
  accountId: text("account_id").notNull(),
}).as(sql`
  SELECT channel_id AS conversation_id, account_id FROM ${chatChannelMembers}
  UNION ALL
  SELECT id, participant_one_id FROM ${chatConversations} WHERE participant_one_id IS NOT NULL
  UNION ALL
  SELECT id, participant_two_id FROM ${chatConversations} WHERE participant_two_id IS NOT NULL
`);
