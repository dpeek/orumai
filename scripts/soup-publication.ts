import { Database } from "bun:sqlite";
import {
  itemCatalog,
  itemKinds,
  type ItemRegistration,
} from "../apps/web/src/items-contract.ts";

export const publicationDatabase = async () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const root = new URL("../apps/web/drizzle/", import.meta.url).pathname;
  for (const path of [...new Bun.Glob("*/migration.sql").scanSync(root)].sort())
    db.exec(await Bun.file(root + path).text());
  return db;
};

type PublicationKind = Pick<ItemRegistration, "taggable" | "publication"> & {
  kind: string;
};

export const publicationKinds = itemKinds.map((kind) => ({
  kind,
  taggable: itemCatalog[kind].taggable,
  publication: itemCatalog[kind].publication,
}));

// Match the complete guard before extending its literal lists. A change to
// visibility, endpoint selection or publication timing needs manual review.
const endpoint = (id: string, row = "NEW") =>
  `EXISTS (SELECT 1 FROM items WHERE account_id = ${row}.account_id AND id = ${row}.${id} AND kind IN (#))`;
const workspaceTag = (row: "OLD" | "NEW") =>
  `EXISTS ( SELECT 1 FROM workspace_items WHERE workspace_id = ${row}.workspace_id AND id = ${row}.item_id AND kind IN (#) )`;

export const publicationSql = (
  db: Database,
  catalog: readonly PublicationKind[] = publicationKinds,
) => {
  const nameOf = ({ kind }: PublicationKind) => kind;
  const all = catalog.map(nameOf);
  if (
    new Set(all).size !== all.length ||
    all.some((kind) => !/^[a-z][a-z0-9_-]*$/u.test(kind))
  )
    throw new Error("Invalid or duplicate item kind.");
  const items = catalog
    .filter((entry) => entry.publication !== "view")
    .map(nameOf);
  // Files already use a dedicated file_item_revision_change trigger.
  const revisions = catalog
    .filter(
      (entry) => entry.publication === "revision" && entry.kind !== "file",
    )
    .map(nameOf);
  const tags = catalog.filter((entry) => entry.taggable).map(nameOf);
  const statements: string[] = [];
  const trigger = db.query<{ sql: string }, [string]>(
    "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?",
  );
  const extend = (name: string, expected: string, kinds: string[]) => {
    const sql = trigger.get(name)?.sql;
    if (!sql) throw new Error(`Missing publication trigger ${name}.`);
    const body = sql.indexOf("\nBEGIN\n");
    const header = sql.slice(0, body);
    const lists =
      /\bkind IN \(('[a-z][a-z0-9_-]*'(?:, '[a-z][a-z0-9_-]*')*)\)/gu;
    const shape = header.replace(lists, "kind IN (#)").replace(/\s+/gu, " ");
    if (body < 0 || shape !== `CREATE TRIGGER ${name} AFTER ${expected}`)
      throw new Error(`Unexpected publication guard in ${name}.`);
    const allowed = kinds.map((kind) => `'${kind}'`);
    const next = header.replace(lists, (_, values: string) => {
      const existing = values.split(", ");
      if (new Set(existing).size !== existing.length)
        throw new Error(`Duplicate kind in ${name}.`);
      if (existing.some((value) => !allowed.includes(value)))
        throw new Error(`Refusing to shrink the publication list in ${name}.`);
      const additions = allowed.filter((value) => !existing.includes(value));
      return `kind IN (${[...existing, ...additions].join(", ")})`;
    });
    if (next !== header)
      statements.push(`DROP TRIGGER ${name};`, `${next}${sql.slice(body)};`);
  };

  // Initial workspaces mirror the old account feed. Saved views publish
  // separately there when their definition is visible.
  extend("items_change_insert", "INSERT ON items WHEN NEW.kind IN (#)", items);
  extend(
    "items_change_update",
    "UPDATE OF title, updated_at ON items WHEN NEW.kind IN (#) AND (OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at)",
    items,
  );
  extend(
    "task_item_revision_change",
    "UPDATE OF revision, created_at ON items WHEN NEW.kind IN (#) AND OLD.title IS NEW.title AND OLD.updated_at IS NEW.updated_at AND (OLD.revision IS NOT NEW.revision OR OLD.created_at IS NOT NEW.created_at)",
    revisions,
  );
  extend(
    "items_change_delete",
    "DELETE ON items WHEN OLD.kind IN (#) AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)",
    items,
  );
  extend(
    "item_relations_change_insert",
    `INSERT ON item_relations WHEN ${endpoint("first_id")} AND ${endpoint("second_id")}`,
    all,
  );
  extend(
    "item_tags_change_insert",
    `INSERT ON item_tags WHEN ${endpoint("item_id")}`,
    tags,
  );
  extend(
    "item_tags_change_delete",
    `DELETE ON item_tags WHEN ${endpoint("item_id", "OLD")}`,
    tags,
  );

  extend(
    "workspace_items_publish_insert",
    "INSERT ON workspace_items WHEN NEW.kind IN (#)",
    all,
  );
  extend(
    "workspace_items_publish_update",
    "UPDATE ON workspace_items WHEN NEW.kind IN (#) AND (OLD.title IS NOT NEW.title OR OLD.revision IS NOT NEW.revision OR OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at)",
    all,
  );
  extend(
    "workspace_items_publish_delete",
    "DELETE ON workspace_items WHEN OLD.kind IN (#)",
    all,
  );
  extend(
    "workspace_item_tags_publish_insert",
    `INSERT ON workspace_item_tags WHEN ${workspaceTag("NEW")}`,
    all,
  );
  extend(
    "workspace_item_tags_publish_delete",
    `DELETE ON workspace_item_tags WHEN ${workspaceTag("OLD")}`,
    all,
  );
  return statements.join("\n--> statement-breakpoint\n");
};

if (import.meta.main) {
  using db = await publicationDatabase();
  const sql = publicationSql(db);
  if (sql) console.log(sql);
}
