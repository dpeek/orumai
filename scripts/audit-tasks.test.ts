import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { auditTasks } from "./audit-tasks.ts";
import { retireDeliveryColumns } from "./fixtures/retire-delivery-columns.ts";

const migrate = async (db: Database) => {
  const root = new URL("../apps/web/drizzle/", import.meta.url).pathname;
  for (const file of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort())
    db.exec(await Bun.file(root + file).text());
  retireDeliveryColumns(db);
  db.exec(`INSERT INTO accounts (id, active, security_revision)
    VALUES ('owner',1,'1'),('reader',1,'1'),('other',1,'1')`);
};

it("checks each account and reports only totals for task rows and live leases", async () => {
  using db = new Database(":memory:");
  await migrate(db);
  const id = crypto.randomUUID();
  db.exec(`
    INSERT INTO items VALUES ('owner','${id}','task','Private','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id,description) VALUES ('owner','${id}','Private notes');
    INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at,expires_at,summary)
      VALUES ('owner','${id}','${crypto.randomUUID()}','private','checks',1,2,8000000000000000,'Private summary');
  `);
  const initial = auditTasks(db);
  expect(initial).toEqual({
    accounts: 1,
    tasks: 1,
    items: 1,
    runs: 1,
    activeRuns: 1,
    incompleteAccounts: 0,
    missingItems: 0,
    orphanItems: 0,
    missingItemKeys: 0,
    legacyIds: 0,
    invalidMetadata: 0,
    missingCounters: 1,
    invalidCounters: 0,
  });
  // The counts balance globally despite one missing source and one wrong kind.
  db.exec(`
    INSERT INTO items VALUES
      ('reader','${id}','file','Wrong','${crypto.randomUUID()}',1,1),
      ('other','${id}','task','Extra','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id) VALUES ('reader','${id}');
    UPDATE task_runs SET expires_at = 3;
    INSERT INTO task_changes (account_id, version) VALUES ('owner',3),('reader',2),('other',0);
    PRAGMA query_only=ON;
  `);
  expect(auditTasks(db)).toEqual({
    ...initial,
    accounts: 3,
    tasks: 2,
    items: 2,
    activeRuns: 0,
    incompleteAccounts: 2,
    missingItems: 1,
    orphanItems: 1,
    missingCounters: 0,
  });
});

it("flags old keys, invalid task and run metadata, cross-account projects and corrupt counters", async () => {
  using db = new Database(":memory:");
  await migrate(db);
  const revision = crypto.randomUUID();
  const project = crypto.randomUUID();
  const run = crypto.randomUUID();
  const missing = crypto.randomUUID();
  db.exec(`
    INSERT INTO task_projects (id,account_id,name,repository_url,base_branch,created_at)
      VALUES ('${project}','reader','Private project','private','main',1);
    INSERT INTO items VALUES
      ('owner','legacy','task','Old','${revision}',1,1),
      ('owner','${crypto.randomUUID()}','task','Revision','old',1,1),
      ('owner','${crypto.randomUUID()}','task','Foreign project','${revision}',1,1),
      ('owner','${crypto.randomUUID()}','task','Invalid date','${revision}',1,1),
      ('owner','${run}','task','Run','${revision}',1,1),
      ('owner','${missing}','task','Missing key','${revision}',1,1);
    INSERT INTO tasks (account_id,item_id,project_id,due_on)
      SELECT account_id, id, CASE WHEN title='Foreign project' THEN '${project}' END,
        CASE WHEN title='Invalid date' THEN '2026-02-29' END
      FROM items WHERE kind='task';
    INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at)
      VALUES ('owner','${run}','${crypto.randomUUID()}','private','invalid',1,2);
    DELETE FROM item_changes WHERE id='${missing}';
    INSERT INTO task_changes (account_id, version) VALUES ('owner',3),('reader',-1),('other',9007199254740992);
    PRAGMA query_only=ON;
  `);
  expect(auditTasks(db)).toEqual({
    accounts: 3,
    tasks: 6,
    items: 6,
    runs: 1,
    activeRuns: 0,
    incompleteAccounts: 1,
    missingItems: 0,
    orphanItems: 0,
    missingItemKeys: 1,
    legacyIds: 1,
    invalidMetadata: 4,
    missingCounters: 0,
    invalidCounters: 2,
  });
});
