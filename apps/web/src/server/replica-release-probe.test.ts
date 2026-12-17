import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { itemPageRecords } from "../item-sync-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { probeItemFeed } from "./replica-release-probe.ts";

const setup = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  for (const file of migrations)
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1');
  `);
  return testD1Database(sqlite);
};

const healthy = {
  items: true,
  projects: true,
  tasks: true,
  files: true,
  links: true,
  tags: true,
  contacts: true,
};

it("reads every current-format page from D1 without writing or exposing account data", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  const project = crypto.randomUUID();
  const task = crypto.randomUUID();
  const file = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO task_projects VALUES
      ('${project}','owner','Owned','https://example.net/repo','main',1,'Plan'),
      ('old-id','other','Private','git@example.net:repo','main',1,'Private notes');
    INSERT INTO items VALUES
      ('owner','${task}','task','Track','${crypto.randomUUID()}',1,1),
      ('owner','${file}','file','Notes','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id,description,project_id)
      VALUES ('owner','${task}','Task notes','${project}');
    INSERT INTO files VALUES ('owner','${file}','text/plain',14,NULL,NULL);
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','https://example.net/',41);
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','broken-url',42);
  `);
  const tag = sqlite.query("INSERT INTO tags VALUES ('owner',?,?,?)");
  for (let n = 0; n < itemPageRecords; n++)
    tag.run(crypto.randomUUID(), "Tag " + n, "tag " + n);
  // D1 coverage can be complete even when a first-page URL cannot be rendered.
  expect(await probeItemFeed(db, "owner")).toEqual({
    ...healthy,
    links: false,
  });
  sqlite.exec("DELETE FROM links WHERE url='broken-url'");
  sqlite.exec("PRAGMA query_only = ON");
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);
  expect(await probeItemFeed(db, "other")).toEqual({
    ...healthy,
    projects: false,
  });
});

it("fails closed on broken reads and reports incomplete projections separately", async () => {
  using sqlite = new Database(":memory:");
  const db = await setup(sqlite);
  expect(await probeItemFeed(db, "owner")).toEqual(healthy);
  expect((await probeItemFeed(db, "missing")).items).toBe(false);
  for (const [kind, key] of [
    ["project", "projects"],
    ["file", "files"],
    ["task", "tasks"],
    ["link", "links"],
    ["tag", "tags"],
  ] as const) {
    sqlite.exec(`SAVEPOINT orphan;
      INSERT INTO items VALUES ('owner','${crypto.randomUUID()}','${kind}','Orphan','r',1,1)`);
    expect(await probeItemFeed(db, "owner")).toMatchObject({
      items: true,
      [key]: false,
    });
    sqlite.exec("ROLLBACK TO orphan; RELEASE orphan");
  }
  sqlite.exec("DROP TABLE workspace_item_changes");
  expect(
    Object.values(await probeItemFeed(db, "owner")).every((flag) => !flag),
  ).toBe(true);
});
