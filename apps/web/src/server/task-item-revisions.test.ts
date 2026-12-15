import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { TaskRunUpdate } from "../task-run-contract.ts";
import { createTaskProject, updateTaskProject } from "./task-projects-store.ts";
import { claimTaskRun, updateTaskRun } from "./task-runs-store.ts";
import { createTask, getTask, taskVersion, updateTask } from "./tasks-store.ts";
import { setupWorker } from "./worker-test-fixture.ts";

const owner = { accountId: "owner", kind: "owner" } as const;
const runner = { accountId: "owner", kind: "oru" } as const;
const project = {
  id: crypto.randomUUID(),
  name: "Launch",
  repositoryUrl: "https://private.example/repo",
  baseBranch: "main",
};

const prepareUpgrade = async (sqlite: Database) => {
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const migration = files.find((file) =>
    file.includes("_task_item_revisions/"),
  )!;
  for (const file of files.filter((file) => file < migration))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id,active,security_revision) VALUES ('owner',1,'r'),('other',1,'r');
  `);
  const sql = await Bun.file(root + migration).text();
  return sqlite.transaction(() => sqlite.exec(sql));
};

const fixture = async (sqlite: Database) => {
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  const id = crypto.randomUUID();
  await createTaskProject(db, "owner", project, 10);
  const { task } = await createTask(
    db,
    owner,
    { id, title: "Run", assignee: "oru", projectId: project.id },
    10,
  );
  const version = (key = id) =>
    sqlite
      .query<{ version: number }, [string]>(
        "SELECT version FROM item_changes WHERE account_id='owner' AND resource='item' AND id=? AND second_id=''",
      )
      .get(key)!.version;
  const read = async () => (await getTask(db, "owner", id))!;
  return { db, id, read, task: task!, version };
};

it("backfills valid task and project keys per account without exposing private fields or reassigning malformed rows", async () => {
  using sqlite = new Database(":memory:");
  const upgrade = await prepareUpgrade(sqlite);
  const task = crypto.randomUUID();
  const missing = crypto.randomUUID();
  const wrong = crypto.randomUUID();
  sqlite.run(
    `INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at)
     VALUES (?, 'owner', ?, ?, ?, 10)`,
    [project.id, project.name, project.repositoryUrl, project.baseBranch],
  );
  sqlite.exec(`
    INSERT INTO items VALUES ('owner','${task}','task','Task','r',2,2),
      ('owner','${missing}','task','No details','r',1,1),('owner','${wrong}','file','Wrong kind','r',1,1),
      ('owner','legacy','task','Old','r',1,1),('other','${missing}','task','Private','r',1,1);
    INSERT INTO tasks (account_id,item_id,project_id) VALUES ('owner','${task}','${project.id}'),
      ('owner','${wrong}',NULL),('owner','legacy',NULL),('other','${missing}',NULL);
    INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at)
    VALUES ('owner','${task}','${crypto.randomUUID()}','claim-secret','implementation',1,1);
    INSERT INTO task_changes (account_id,version) VALUES ('owner',12);
    DELETE FROM item_changes WHERE account_id='owner';
    INSERT INTO item_changes (account_id,resource,id,version) VALUES ('owner','tag','historical',50);
  `);
  const rows = () =>
    ["items", "tasks", "task_projects", "task_runs", "task_changes"].map(
      (table) => sqlite.query("SELECT * FROM " + table + " ORDER BY 1,2").all(),
    );
  const before = rows();
  upgrade();
  expect(rows()).toEqual(before);
  expect(
    sqlite
      .query(
        "SELECT account_id,resource,id,second_id,version FROM item_changes WHERE resource='item' ORDER BY account_id,version",
      )
      .all(),
  ).toEqual([
    {
      account_id: "other",
      resource: "item",
      id: missing,
      second_id: "",
      version: 1,
    },
    ...[task, project.id].sort().map((id, i) => ({
      account_id: "owner",
      resource: "item",
      id,
      second_id: "",
      version: i + 51,
    })),
  ]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("publishes same-millisecond edits and project assignment changes without republishing members on a rename", async () => {
  using sqlite = new Database(":memory:");
  const { db, id, task, version } = await fixture(sqlite);
  const initial = version();
  const updated = await updateTask(db, "owner", id, task, 10);
  expect(updated.status).toBe("updated");
  expect(version()).toBe(initial + 1);
  const changed = version();
  await updateTaskProject(db, "owner", { ...project, name: "Renamed" });
  expect(version(project.id)).toBeGreaterThan(changed);
  expect(version()).toBe(changed);
  sqlite.run(
    "UPDATE tasks SET project_id=NULL WHERE account_id='owner' AND item_id=?",
    [id],
  );
  expect(version()).toBeGreaterThan(version(project.id));
  const unassigned = version();
  sqlite.run(
    "UPDATE tasks SET description='Edited', priority='high' WHERE account_id='owner' AND item_id=?",
    [id],
  );
  expect(version()).toBeGreaterThan(unassigned);
  const edited = version();
  sqlite.run(
    "UPDATE tasks SET status=status, assignee=assignee, project_id=NULL WHERE item_id=?",
    [id],
  );
  expect(version()).toBe(edited);
  expect(await taskVersion(db, "owner")).toBe(2);
});

it("advances the task key on visible run changes but not on lease renewals or private claim bookkeeping", async () => {
  using sqlite = new Database(":memory:");
  const { db, id, task, read, version } = await fixture(sqlite);
  const runId = crypto.randomUUID();
  const request = {
    taskId: id,
    revision: task.revision,
    runId,
    projectId: project.id,
    source: "assignment",
  } as const;
  const initial = version();
  const claim = await claimTaskRun(db, runner, request, 10);
  expect(claim).not.toBeNull();
  expect(version()).toBeGreaterThan(initial);
  const claimed = version();
  expect(await claimTaskRun(db, runner, request, 11)).toBe(claim);
  expect(version()).toBe(claimed);
  expect(await taskVersion(db, "owner")).toBe(2);
  let now = 20;
  const change = async (update: TaskRunUpdate, visible = true) => {
    const before = version();
    const previous = await taskVersion(db, "owner");
    const receipt = await updateTaskRun(db, runner, id, runId, update, ++now);
    expect(version()).toBe(before + Number(visible));
    expect(await taskVersion(db, "owner")).toBe(previous + Number(visible));
    return receipt;
  };
  const lease = await change(
    { phase: "heartbeat", activePhase: "setup" },
    false,
  );
  expect(lease.lease?.runId).toBe(runId);
  const preview = "https://one--r" + runId.replaceAll("-", "") + ".oru.run/";
  await change({ phase: "implementation", summary: preview });
  await change({ phase: "checks" });
  await change({ phase: "implementation" });
  expect((await read()).latestRun?.summary).toBe(preview);
  await change({ phase: "checks", summary: "First" });
  await change({ phase: "checks", summary: "Second" });
  await change({ phase: "deployment" });
  const progress = {
    phase: "heartbeat",
    activePhase: "deployment",
    deploymentUrl: "https://example.net/preview",
  } as const;
  await change(progress);
  await change({ ...progress, reason: "Waiting" });
  await change({ ...progress, reason: "Waiting" }, false);
  expect((await read()).revision).toBe(claim);
  const edited = await updateTask(
    db,
    "owner",
    id,
    { ...(await read()), description: "Manual edit" },
    now,
  );
  expect(edited.status).toBe("updated");
  const revision = (await read()).revision;
  const receipt = await change({ phase: "finished", outcome: "deployed" });
  expect(receipt.status).toBe("completion-skipped");
  expect(await read()).toMatchObject({
    revision,
    latestRun: { phase: "finished", outcome: "deployed" },
  });
  const finished = version();
  expect(
    sqlite
      .query("SELECT resource,id,second_id FROM item_changes ORDER BY id")
      .all(),
  ).toEqual(
    [id, project.id]
      .sort()
      .map((key) => ({ resource: "item", id: key, second_id: "" })),
  );
  sqlite.run(
    "UPDATE task_runs SET claim_revision='private',assignment_request_revision='secret' WHERE task_id=?",
    [id],
  );
  expect(version()).toBe(finished);
  sqlite.run("DELETE FROM task_runs WHERE task_id=?", [id]);
  expect(version()).toBe(finished + 1);
  expect((await read()).latestRun).toBeNull();
  sqlite.run(
    `INSERT INTO task_runs (account_id,task_id,id,claim_revision,phase,started_at,updated_at)
    VALUES ('owner',?,?,'private','setup',1,1)`,
    [id, crypto.randomUUID()],
  );
  expect(version()).toBe(finished + 2);
});
