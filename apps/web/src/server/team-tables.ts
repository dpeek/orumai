import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { accounts } from "./database.ts";

export const teams = sqliteTable(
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

export const teamMemberships = sqliteTable(
  "team_memberships",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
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
