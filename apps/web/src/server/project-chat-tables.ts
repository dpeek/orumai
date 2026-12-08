import { sql } from "drizzle-orm";
import {
  integer,
  index,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { taskProjects } from "./task-tables.ts";
import { fileObjects } from "./file-tables.ts";
import type { ImageMediaType } from "../image-upload.ts";

export const projectChatSessions = sqliteTable("project_chat_sessions", {
  projectId: text("project_id")
    .primaryKey()
    .notNull()
    .references(() => taskProjects.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  repositoryUrl: text("repository_url").notNull(),
  branch: text().notNull(),
});

export const projectChatTurns = sqliteTable(
  "project_chat_turns",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => taskProjects.id, { onDelete: "cascade" }),
    sequence: integer().notNull(),
    requestId: text("request_id").notNull(),
    sessionId: text("session_id").notNull(),
    body: text().notNull(),
    status: text().notNull(),
    activity: text(),
    sentAt: integer("sent_at").notNull(),
    reply: text().notNull().default(""),
    repliedAt: integer("replied_at"),
    branch: text(),
    commit: text("commit_sha"),
    leaseId: text("lease_id"),
    leaseTokenId: text("lease_token_id"),
    leaseUntil: integer("lease_until"),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.sequence] }),
    uniqueIndex("project_chat_request").on(table.projectId, table.requestId),
    uniqueIndex("project_chat_pending")
      .on(table.projectId)
      .where(
        sql`${table.status} IN ('queued', 'active', 'stopping', 'interrupted')`,
      ),
  ],
);

export const projectChatImages = sqliteTable(
  "project_chat_images",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => taskProjects.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull(),
    id: text().notNull(),
    name: text().notNull(),
    mediaType: text("media_type").$type<typeof ImageMediaType.Type>().notNull(),
    size: integer().notNull(),
    objectKey: text("object_key")
      .notNull()
      .references(() => fileObjects.key, { onDelete: "cascade" }),
    position: integer(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.requestId, table.id] }),
    index("project_chat_images_object").on(table.objectKey),
  ],
);
