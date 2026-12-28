import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";

export const deliveryColumnsMigration = new URL(
  "../../apps/web/drizzle-staged/retire-task-file-delivery-columns/migration.sql",
  import.meta.url,
);

export const retireDeliveryColumns = (db: Database) =>
  db.transaction(() =>
    db.exec(readFileSync(deliveryColumnsMigration, "utf8")),
  )();
