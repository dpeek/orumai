import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Manifest } from "../backup/snapshot.ts";
import {
  mirrorSchemaGaps,
  mirrorTableExists,
} from "../task-view-mirror-schema.ts";

export const stagedTaskViewMigrations = new URL(
  "../../apps/web/staged-migrations/",
  import.meta.url,
);
const migration = new URL(
  "20261224000000_retire_task_view_mirror/migration.sql",
  stagedTaskViewMigrations,
);

const canonicalTriggers = [
  "saved_views_require_view",
  "saved_views_change_insert",
  "saved_views_change_update",
  "saved_views_change_delete",
  "view_items_change_update",
  "saved_views_change_links",
  "item_changes_workspace_insert",
  "item_changes_workspace_update",
  "item_changes_workspace_delete",
];

export const retireTaskViewMirror = (db: Database) =>
  db
    .transaction(() => {
      const schema = db.query<{ mirrored: number; gaps: number }, []>(
        `SELECT ${mirrorTableExists} AS mirrored, ${mirrorSchemaGaps} AS gaps`,
      );
      const before = schema.get()!;
      if (!before.mirrored || before.gaps)
        throw new Error("Expected a complete task view mirror schema.");
      if (
        db
          .query<{ count: number }, string[]>(
            `SELECT count(*) AS count FROM sqlite_schema WHERE type = 'trigger'
        AND name IN (${canonicalTriggers.map(() => "?").join(", ")})`,
          )
          .get(...canonicalTriggers)?.count !== canonicalTriggers.length
      )
        throw new Error("Missing canonical saved-view publication triggers.");

      db.exec(readFileSync(migration, "utf8"));
      const after = schema.get()!;
      if (after.mirrored || after.gaps)
        throw new Error("Task view mirror schema remains after retirement.");

      const integrity = db
        .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
        .all();
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok")
        throw new Error(
          "The retired fixture failed its SQLite integrity check.",
        );
      if (db.query("PRAGMA foreign_key_check").get())
        throw new Error("The retired fixture contains broken foreign keys.");
    })
    .immediate();

export const retireRestoredFixture = async (directory: string) => {
  const manifest = Schema.decodeUnknownSync(Manifest)(
    await Bun.file(join(directory, "manifest.json")).json(),
  );
  if (
    manifest.database.bookmark !== "fixture" ||
    manifest.source.account !== "fixture"
  )
    throw new Error("Expected a writable synthetic Soup restore.");
  using db = new Database(join(directory, "database.sqlite"), {
    readwrite: true,
  });
  db.exec("PRAGMA foreign_keys = ON");
  retireTaskViewMirror(db);
};

if (import.meta.main) {
  const [directory, ...extra] = Bun.argv.slice(2);
  if (!directory || directory.startsWith("-") || extra.length)
    throw new Error("Pass the directory of a writable synthetic Soup restore.");
  await retireRestoredFixture(directory);
  console.log("Removed the task view mirror from the synthetic restore.");
}
