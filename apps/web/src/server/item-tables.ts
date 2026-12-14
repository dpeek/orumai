import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { SavedViewDefinition } from "../saved-views-contract.ts";
import type { ItemEdge } from "../item-relations-contract.ts";
import { accounts } from "./database.ts";

export const items = sqliteTable(
  "items",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    id: text().notNull(),
    kind: text().notNull(),
    title: text().notNull(),
    revision: text().notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.id] }),
    index("items_kind_updated").on(
      table.accountId,
      table.kind,
      table.updatedAt,
      table.id,
    ),
  ],
);

export const savedViews = sqliteTable(
  "saved_views",
  {
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
    definition: text({ mode: "json" }).$type<SavedViewDefinition>().notNull(),
    deletedReceipt: text("deleted_receipt"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.itemId] }),
    foreignKey({
      columns: [table.accountId, table.itemId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
  ],
);

export const itemRelations = sqliteTable(
  "item_relations",
  {
    accountId: text("account_id").notNull(),
    firstId: text("first_id").notNull(),
    secondId: text("second_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.firstId, table.secondId] }),
    check("item_relations_order", sql`${table.firstId} < ${table.secondId}`),
    foreignKey({
      columns: [table.accountId, table.firstId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.accountId, table.secondId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    index("item_relations_by_second").on(
      table.accountId,
      table.secondId,
      table.firstId,
    ),
  ],
);

// Unlike Related, these links have a direction and a type. Each endpoint
// index starts with the account and item so either deletion can cascade.
export const itemEdges = sqliteTable(
  "item_edges",
  {
    accountId: text("account_id").notNull(),
    kind: text().$type<ItemEdge["kind"]>().notNull(),
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.accountId, table.sourceId, table.kind, table.targetId],
    }),
    check("item_edges_kind", sql`${table.kind} = 'dependency'`),
    check("item_edges_distinct", sql`${table.sourceId} <> ${table.targetId}`),
    foreignKey({
      columns: [table.accountId, table.sourceId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.accountId, table.targetId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    index("item_edges_by_target").on(
      table.accountId,
      table.targetId,
      table.kind,
      table.sourceId,
    ),
  ],
);

export const tags = sqliteTable(
  "tags",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    id: text().notNull(),
    name: text().notNull(),
    nameKey: text("name_key").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.id] }),
    uniqueIndex("tags_name").on(table.accountId, table.nameKey),
  ],
);

export const itemTags = sqliteTable(
  "item_tags",
  {
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
    tagId: text("tag_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.itemId, table.tagId] }),
    foreignKey({
      columns: [table.accountId, table.itemId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.accountId, table.tagId],
      foreignColumns: [tags.accountId, tags.id],
    }).onDelete("cascade"),
    index("item_tags_by_tag").on(table.accountId, table.tagId, table.itemId),
  ],
);

// Each key keeps its latest version even after deletion. The account's
// highest version is therefore also its clock. Only pairs use secondId.
export const itemChanges = sqliteTable(
  "item_changes",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    resource: text().notNull(),
    id: text().notNull(),
    secondId: text("second_id").notNull().default(""),
    version: integer().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.accountId, table.resource, table.id, table.secondId],
    }),
    uniqueIndex("item_changes_version").on(table.accountId, table.version),
  ],
);
