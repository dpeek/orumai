import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";
import { mailboxes } from "./mailbox-tables.ts";
import { items } from "./item-tables.ts";
import { sql } from "drizzle-orm";

export const mailChanges = sqliteTable("mail_changes", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => mailboxes.id, { onDelete: "cascade" }),
  version: integer().notNull(),
});

export const mailConversations = sqliteTable(
  "mail_conversations",
  {
    mailboxId: text("mailbox_id").notNull(),
    threadId: text("thread_id").notNull(),
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.threadId] }),
    uniqueIndex("mail_conversations_item").on(table.accountId, table.itemId),
    foreignKey({
      columns: [table.accountId, table.itemId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.mailboxId, table.accountId],
      foreignColumns: [mailboxes.id, mailboxes.ownerAccountId],
    }),
  ],
);

// A contact is physically removed during its Undo window. Keep its Mail
// links here until the deletion receipt is consumed or expires.
export const deletedContactMailRelations = sqliteTable(
  "deleted_contact_mail_relations",
  {
    accountId: text("account_id").notNull(),
    conversationItemId: text("conversation_item_id").notNull(),
    contactId: text("contact_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.accountId, table.conversationItemId, table.contactId],
    }),
    foreignKey({
      columns: [table.accountId, table.conversationItemId],
      foreignColumns: [mailConversations.accountId, mailConversations.itemId],
    }).onDelete("cascade"),
    index("deleted_contact_mail_relations_by_contact").on(
      table.contactId,
      table.accountId,
    ),
  ],
);

export const mailIndexMessages = sqliteTable(
  "mail_index_messages",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .default("personal")
      .references(() => mailboxes.id),
    id: text().notNull(),
    envelopeRecipient: text("envelope_recipient"),
    threadId: text("thread_id").notNull(),
    folder: text().notNull(),
    sender: text().notNull(),
    recipient: text().notNull(),
    subject: text().notNull(),
    timestamp: integer().notNull(),
    deleted: integer().notNull().default(0),
    deletedAt: integer("deleted_at"),
    trashBatch: text("trash_batch"),
    unread: integer().notNull().default(0),
    archived: integer().notNull().default(0),
    people: text(),
    listMail: integer("list_mail"),
    bodyPreview: text("body_preview"),
    bodyIndexed: integer("body_indexed").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.id] }),
    index("mail_index_deleted_date").on(
      table.mailboxId,
      table.deleted,
      table.deletedAt,
    ),
    index("mail_index_trash_batch")
      .on(table.mailboxId, table.trashBatch)
      .where(sql`trash_batch IS NOT NULL`),
    index("mail_index_folder_date").on(
      table.mailboxId,
      table.folder,
      table.deleted,
      table.timestamp,
      table.id,
    ),
    index("mail_index_thread_folder_date").on(
      table.mailboxId,
      table.threadId,
      table.folder,
      table.deleted,
      table.timestamp,
      table.id,
    ),
    index("mail_index_unread")
      .on(table.mailboxId, table.threadId)
      .where(sql`folder = 'inbox' AND deleted = 0 AND unread = 1`),
    index("mail_index_inbox_archive_date")
      .on(table.mailboxId, table.archived, table.timestamp, table.id)
      .where(sql`folder = 'inbox' AND deleted = 0`),
    index("mail_index_all_date")
      .on(table.mailboxId, table.timestamp, table.id)
      .where(sql`deleted = 0`),
    index("mail_index_all_thread_date")
      .on(table.mailboxId, table.threadId, table.timestamp, table.id)
      .where(sql`deleted = 0`),
    index("mail_index_body_pending")
      .on(table.mailboxId, table.id)
      .where(sql`deleted = 0 AND body_indexed = 0`),
  ],
);

export const mailReaderStatus = sqliteTable(
  "mail_reader_status",
  {
    mailboxId: text("mailbox_id").notNull(),
    messageId: text("message_id").notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    unread: integer().notNull(),
    revision: integer().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.mailboxId, table.messageId, table.accountId],
    }),
    index("mail_reader_status_account").on(table.accountId, table.mailboxId),
    foreignKey({
      columns: [table.mailboxId, table.messageId],
      foreignColumns: [mailIndexMessages.mailboxId, mailIndexMessages.id],
    }).onDelete("cascade"),
  ],
);

export const mailBodyText = sqliteTable(
  "mail_body_text",
  {
    mailboxId: text("mailbox_id").notNull(),
    messageId: text("message_id").notNull(),
    body: text().notNull(),
    words: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.messageId] }),
    foreignKey({
      columns: [table.mailboxId, table.messageId],
      foreignColumns: [mailIndexMessages.mailboxId, mailIndexMessages.id],
    }).onDelete("cascade"),
  ],
);

export const mailBodyTerms = sqliteTable(
  "mail_body_terms",
  {
    mailboxId: text("mailbox_id").notNull(),
    term: text().notNull(),
    messageId: text("message_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.term, table.messageId] }),
    index("mail_body_terms_message").on(table.mailboxId, table.messageId),
    foreignKey({
      columns: [table.mailboxId, table.messageId],
      foreignColumns: [mailBodyText.mailboxId, mailBodyText.messageId],
    }).onDelete("cascade"),
  ],
);

export const mailIndexKeys = sqliteTable(
  "mail_index_keys",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .default("personal")
      .references(() => mailboxes.id),
    identity: text().notNull(),
    threadId: text("thread_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.identity] }),
    index("mail_index_keys_thread").on(table.mailboxId, table.threadId),
  ],
);

export const mailIndexScans = sqliteTable(
  "mail_index_scans",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .default("personal")
      .references(() => mailboxes.id),
    folder: text().notNull(),
    cursor: text(),
    scannedAt: integer("scanned_at").notNull(),
    ready: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.mailboxId, table.folder] })],
);

export const mailSenderRules = sqliteTable(
  "mail_sender_rules",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .default("personal")
      .references(() => mailboxes.id),
    address: text().notNull(),
    priority: text({ enum: ["signal", "noise"] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.mailboxId, table.address] })],
);

export const mailSenderAvatars = sqliteTable(
  "mail_sender_avatars",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .default("personal")
      .references(() => mailboxes.id),
    address: text().notNull(),
    kind: text({ enum: ["person", "service"] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.mailboxId, table.address] })],
);

export const mailSendRequests = sqliteTable(
  "mail_send_requests",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailboxes.id),
    requestId: text("request_id").notNull(),
    fingerprint: text().notNull(),
    outcome: text(),
  },
  (table) => [primaryKey({ columns: [table.mailboxId, table.requestId] })],
);
