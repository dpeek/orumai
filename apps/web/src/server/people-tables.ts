import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";

export const people = sqliteTable(
  "people",
  {
    id: text().primaryKey(),
    accountId: text("account_id")
      .unique()
      .references(() => accounts.id),
    directoryOwnerId: text("directory_owner_id").references(() => accounts.id, {
      onDelete: "cascade",
    }),
    name: text().notNull().default(""),
    kind: text({ enum: ["person", "company"] })
      .notNull()
      .default("person"),
    photo: text(),
    avatarStyle: text("avatar_style", { enum: ["website", "fit", "fill"] }),
    revision: text().notNull(),
  },
  (table) => [index("people_directory_owner").on(table.directoryOwnerId)],
);

export const personAddresses = sqliteTable(
  "person_addresses",
  {
    email: text().notNull(),
    ownerAccountId: text("owner_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    personId: text("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.ownerAccountId, table.email] }),
    index("person_addresses_person").on(table.personId),
  ],
);

export const companyDomains = sqliteTable(
  "company_domains",
  {
    domain: text().primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    position: integer().notNull().default(0),
  },
  (table) => [index("company_domains_company").on(table.companyId)],
);

export const contactDeletions = sqliteTable(
  "contact_deletions",
  {
    id: text().primaryKey(),
    directoryOwnerId: text("directory_owner_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    receipt: text().notNull().unique(),
    revision: text().notNull(),
    name: text().notNull(),
    kind: text({ enum: ["person", "company"] }).notNull(),
    photo: text(),
    avatarStyle: text("avatar_style", { enum: ["website", "fit", "fill"] }),
    addresses: text().notNull(),
    domains: text().notNull(),
    expiresAt: integer("expires_at").notNull(),
    itemCreatedAt: integer("item_created_at"),
    itemRelations: text("item_relations"),
  },
  (table) => [
    index("contact_deletions_expiry").on(table.expiresAt),
    index("contact_deletions_directory_owner").on(table.directoryOwnerId),
  ],
);
