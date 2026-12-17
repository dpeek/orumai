import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";

// Keep the legacy SQL names while previous Workers still read and write the roster.
export const workspaces = sqliteTable(
  "teams",
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    nameRevision: integer("name_revision").notNull().default(0),
    ownerId: text("owner_id")
      .notNull()
      .references(() => accounts.id),
  },
  (table) => [index("teams_owner_id").on(table.ownerId)],
);

export const workspaceMemberships = sqliteTable(
  "team_memberships",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    invitationId: text("invitation_id").notNull().unique(),
    // Pending invitations have no acceptance timestamp. Direct adds start active.
    acceptedAt: integer("accepted_at"),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.accountId] }),
    index("team_memberships_account_id").on(table.accountId),
  ],
);

export const workspaceItemReaders = sqliteTable(
  "workspace_item_readers",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    revision: text()
      .notNull()
      .default(sql`(lower(hex(randomblob(16))))`),
    canEdit: integer("can_edit", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId] }),
    index("workspace_item_readers_account").on(table.accountId),
  ],
);

export const accountInitialWorkspaces = sqliteTable(
  "account_initial_workspaces",
  {
    accountId: text("account_id")
      .primaryKey()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .unique()
      .references(() => workspaces.id, { onDelete: "cascade" })
      .default(sql`(lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) ||
      '-4' || substr(hex(randomblob(2)), 2) || '-' ||
      substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) ||
      '-' || hex(randomblob(6))))`),
  },
);

export const initialWorkspaceSharing = sqliteTable("initial_workspace_sharing", {
  privateWorkspaceId: text("private_workspace_id")
    .primaryKey()
    .notNull()
    .references(() => accountInitialWorkspaces.workspaceId, {
      onDelete: "cascade",
    }),
  sharedWorkspaceId: text("shared_workspace_id")
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
});
