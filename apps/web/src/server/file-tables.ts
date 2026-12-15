import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type { StoredFile } from "../files-contract.ts";
import { accounts } from "./database.ts";
import { items, workspaceItems } from "./item-tables.ts";
import { workspaces } from "./team-tables.ts";

export const fileChanges = sqliteTable("file_changes", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  version: integer().notNull(),
  projectedVersion: integer("projected_version").notNull().default(0),
});

export const files = sqliteTable(
  "files",
  {
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
    mediaType: text("media_type").notNull(),
    size: integer().notNull(),
    previewType: text("preview_type").$type<StoredFile["previewType"]>(),
    documentKey: text("document_key"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.itemId] }),
    foreignKey({
      columns: [table.accountId, table.itemId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
  ],
);

// Keep object reservations and cleanup records after the owning item is deleted.
export const fileObjects = sqliteTable(
  "file_objects",
  {
    key: text().primaryKey(),
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
    kind: text()
      .$type<"body" | "image" | "upload" | "project-chat-image">()
      .notNull(),
    state: text().$type<"pending" | "staged" | "live" | "removed">().notNull(),
    expiresAt: integer("expires_at"),
  },
  (table) => [
    index("file_objects_owner").on(table.accountId, table.itemId),
    index("file_objects_expiration").on(table.expiresAt),
  ],
);

// The account tables remain available to the previous Worker. The workspace
// tables own the lookup from an item to its physical bytes.
export const workspaceFiles = sqliteTable(
  "workspace_files",
  {
    workspaceId: text("workspace_id").notNull(),
    itemId: text("item_id").notNull(),
    mediaType: text("media_type").notNull(),
    size: integer().notNull(),
    previewType: text("preview_type").$type<StoredFile["previewType"]>(),
    documentKey: text("document_key"),
    uploadKey: text("upload_key").unique(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.itemId] }),
    foreignKey({
      columns: [table.workspaceId, table.itemId],
      foreignColumns: [workspaceItems.workspaceId, workspaceItems.id],
    }).onDelete("cascade"),
    index("workspace_files_document_key").on(table.documentKey),
  ],
);

// Reservations and cleanup can outlive both the item and its uploader.
export const workspaceFileObjects = sqliteTable(
  "workspace_file_objects",
  {
    key: text().primaryKey().notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: text("item_id").notNull(),
    imageId: text("image_id"),
    kind: text().$type<"body" | "image" | "upload">().notNull(),
    state: text().$type<"pending" | "staged" | "live" | "removed">().notNull(),
    expiresAt: integer("expires_at"),
  },
  (table) => [
    index("workspace_file_objects_item").on(
      table.workspaceId,
      table.itemId,
      table.imageId,
    ),
    index("workspace_file_objects_expiration").on(table.expiresAt),
  ],
);
