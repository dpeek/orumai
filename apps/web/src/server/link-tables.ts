import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { workspaces } from "./team-tables.ts";

export const workspaceLinks = sqliteTable(
  "workspace_links",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    id: text().notNull(),
    url: text().notNull(),
    savedAt: integer("saved_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    index("workspace_links_saved_at").on(
      table.workspaceId,
      table.savedAt,
      table.id,
    ),
  ],
);
