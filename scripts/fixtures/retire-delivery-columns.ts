import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";

export const deliveryColumnsMigration = new URL(
  "../../apps/web/drizzle/20270101220836_retire_task_file_delivery_columns/migration.sql",
  import.meta.url,
);

export const retireDeliveryColumns = (db: Database) =>
  db.transaction(() =>
    db.exec(readFileSync(deliveryColumnsMigration, "utf8")),
  )();
