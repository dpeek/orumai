import { expect, it } from "@effect/vitest";
import {
  publicationDatabase,
  publicationKinds,
  publicationSql,
} from "./soup-publication.ts";

const note = {
  kind: "test-note",
  publication: "revision",
  taggable: true,
} as const;

it("keeps the applied publication triggers in sync with the catalog", async () => {
  using db = await publicationDatabase();
  expect(publicationSql(db)).toBe("");
  const sql = publicationSql(db, [
    ...publicationKinds,
    { ...note, publication: "item", taggable: false },
  ]);
  expect(sql).not.toContain("item_tags_change_");
  expect(sql).not.toContain("task_item_revision_change");
  expect(sql).toContain("workspace_item_tags_publish_insert");
});

it("generates an additive migration for both account and workspace writes", async () => {
  using db = await publicationDatabase();
  const catalog = [...publicationKinds, note];
  const statements = publicationSql(db, catalog).split(
    "\n--> statement-breakpoint\n",
  );
  expect(statements).toHaveLength(24);
  for (const sql of statements) db.exec(sql);
  expect(publicationSql(db, catalog)).toBe("");
  expect(() => publicationSql(db)).toThrow(/shrink/);

  db.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'r');
    INSERT INTO teams (id, name, owner_id) VALUES ('team', 'Other', 'owner');
  `);
  const initial = db
    .query<{ id: string }, []>(
      "SELECT workspace_id AS id FROM account_initial_workspaces WHERE account_id = 'owner'",
    )
    .get()!.id;
  const key = db.query<{ version: number }, [string, string, string]>(
    `SELECT version FROM workspace_item_changes
     WHERE workspace_id = ? AND resource = ? AND id = 'a' AND second_id = ?`,
  );
  for (const [prefix, owner, workspace] of [
    ["", "owner", initial],
    ["workspace_", "team", "team"],
  ] as const) {
    const version = (other = "") =>
      key.get(workspace, other ? "related" : "item", other)?.version ?? 0;
    const tag = crypto.randomUUID();
    db.run(`INSERT INTO ${prefix}tags VALUES (?, ?, 'Tag', 'tag')`, [
      owner,
      tag,
    ]);
    db.run(
      `INSERT INTO ${prefix}items VALUES
      (?, 'a', 'test-note', 'First', 'r', 1, 1),
      (?, 'b', 'test-note', 'Second', 'r', 1, 1)`,
      [owner, owner],
    );
    const created = version();
    expect(created).toBeGreaterThan(0);
    db.run(`INSERT INTO ${prefix}item_relations VALUES (?, 'a', 'b')`, [owner]);
    expect(version("b")).toBeGreaterThan(created);
    db.run(`INSERT INTO ${prefix}item_tags VALUES (?, 'a', ?)`, [owner, tag]);
    expect(version()).toBeGreaterThan(version("b"));
    for (const edit of [
      `DELETE FROM ${prefix}item_tags WHERE item_id = 'a'`,
      `UPDATE ${prefix}items SET title = 'Edited' WHERE id = 'a'`,
      `UPDATE ${prefix}items SET revision = 'r2' WHERE id = 'a'`,
      `DELETE FROM ${prefix}items WHERE id = 'a'`,
    ]) {
      const before = version();
      db.exec(edit);
      expect(version()).toBeGreaterThan(before);
    }
  }
});

it("rejects unsafe names and unexpected or missing publication guards", async () => {
  using db = await publicationDatabase();
  expect(() =>
    publicationSql(db, [...publicationKinds, { ...note, kind: "x') OR 1 --" }]),
  ).toThrow(/kind/);
  db.exec("DROP TRIGGER item_relations_change_insert");
  expect(() => publicationSql(db)).toThrow(/item_relations_change_insert/);
  db.exec(`CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task'))
BEGIN
  SELECT 1;
END;`);
  expect(() => publicationSql(db)).toThrow(/item_relations_change_insert/);
});
