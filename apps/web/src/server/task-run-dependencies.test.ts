import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { taskRunClaimSources } from "../task-run-contract.ts";
import type { Task, TaskCreate } from "../tasks-contract.ts";
import { setItemRelation, setTaskDependency } from "./item-relations-store.ts";
import { createTag } from "./items-store.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { claimTaskRun, updateTaskRun } from "./task-runs-store.ts";
import {
  createTask,
  getTask,
  listTasks,
  taskVersion,
  updateTask,
} from "./tasks-store.ts";
import { setupWorker } from "./worker-test-fixture.ts";

const owner = { accountId: "owner", kind: "owner" } as const;
const runner = { accountId: "owner", kind: "oru" } as const;
const request = (task: Task, source: (typeof taskRunClaimSources)[number]) => ({
  taskId: task.id,
  projectId: task.projectId ?? null,
  revision: task.revision,
  runId: crypto.randomUUID(),
  source,
});

const fixture = async (sqlite: Database) => {
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  let clock = 0;
  const now = () => ++clock;
  const projectId = crypto.randomUUID();
  const otherProject = crypto.randomUUID();
  for (const id of [projectId, otherProject])
    await createTaskProject(
      db,
      "owner",
      {
        id,
        name: id,
        repositoryUrl: "https://example.org/repo",
        baseBranch: "main",
      },
      now(),
    );
  const ready = (await createTag(db, "owner", "Ready"))!.tag.id;
  const task = async (
    title: string,
    options: Partial<typeof TaskCreate.Type> = {},
  ) =>
    (
      await createTask(
        db,
        owner,
        { id: crypto.randomUUID(), title, projectId, ...options },
        now(),
      )
    ).task!;
  const edit = async (
    task: Task,
    fields: Partial<Pick<Task, "status" | "assignee">>,
  ) => {
    const current = (await getTask(db, "owner", task.id))!;
    const result = await updateTask(
      db,
      "owner",
      task.id,
      { ...current, ...fields },
      now(),
    );
    if (result.status !== "updated")
      throw new Error("Expected an updated task");
    return result.task;
  };
  const depends = async (task: Task, prerequisite: Task) => {
    expect(
      await setTaskDependency(db, "owner", task.id, prerequisite.id, true),
    ).toBe(true);
  };
  const queue = (filters: Partial<Parameters<typeof listTasks>[2]> = {}) =>
    listTasks(db, "owner", {
      projectId,
      status: "not-started",
      unblockedOnly: true,
      limit: 1,
      offset: 0,
      ...filters,
    });
  return { db, now, task, edit, depends, queue, ready, otherProject };
};

it("filters a cross-project diamond before paging while ordinary lists keep blocked tasks", async () => {
  using sqlite = new Database(":memory:");
  const { db, now, task, edit, depends, queue, ready, otherProject } =
    await fixture(sqlite);
  const base = await task("Prepare", {
    projectId: otherProject,
    status: "canceled",
  });
  const left = await task("Review", {
    projectId: otherProject,
    status: "completed",
  });
  const right = await task("Approve", { projectId: null, status: "completed" });
  const tagged = { tagIds: [ready] };
  const first = await task("First", tagged);
  const second = await task("Second", tagged);
  const deploy = await task("Deploy", tagged);
  await depends(deploy, left);
  await depends(deploy, right);
  await depends(left, base);
  await depends(right, base);
  await setItemRelation(db, "owner", second.id, base.id, true);

  const page = (offset: number) => queue({ tagId: ready, offset });
  expect(await queue({ tagId: ready, unblockedOnly: false })).toMatchObject([
    { id: deploy.id },
  ]);
  expect(await page(0)).toMatchObject([{ id: second.id }]);
  expect(await page(1)).toMatchObject([{ id: first.id }]);
  expect(await page(2)).toEqual([]);
  expect(
    await claimTaskRun(db, runner, request(deploy, "ready-tag"), now()),
  ).toBeNull();
  await edit(base, { status: "completed" });
  expect(await page(0)).toMatchObject([{ id: deploy.id }]);
  await edit(right, { status: "in-review" });
  expect(await page(0)).toMatchObject([{ id: second.id }]);
});

for (const source of taskRunClaimSources) {
  it(`rechecks ${source} dependencies at claim without invalidating setup retries`, async () => {
    using sqlite = new Database(":memory:");
    const { db, now, task, edit, depends, queue, ready } =
      await fixture(sqlite);
    const tagged = source === "ready-tag";
    const gate = await task("Prepare", {
      status: tagged ? "completed" : "in-progress",
    });
    const candidate = await task(
      "Run",
      tagged ? { tagIds: [ready] } : { assignee: "oru" },
    );
    if (tagged) await depends(candidate, gate);
    const next = () => queue(tagged ? { tagId: ready } : { assignee: "oru" });
    expect(await next()).toMatchObject([{ id: candidate.id }]);
    const input = request(candidate, source);
    // Neither reopening a prerequisite nor adding one changes the
    // candidate's revision. A revision check alone cannot close this race.
    if (tagged) await edit(gate, { status: "in-progress" });
    else await depends(candidate, gate);
    const version = await taskVersion(db, "owner");
    expect(await claimTaskRun(db, runner, input, now())).toBeNull();
    expect(await getTask(db, "owner", candidate.id)).toEqual(candidate);
    expect(await taskVersion(db, "owner")).toBe(version);
    expect(await next()).toEqual([]);

    await edit(gate, { status: "completed" });
    const claim = await claimTaskRun(db, runner, input, now());
    expect(claim).toBeTruthy();
    await edit(gate, { status: "canceled" });
    const activeVersion = await taskVersion(db, "owner");
    expect(await claimTaskRun(db, runner, input, now())).toBe(claim);
    expect(await taskVersion(db, "owner")).toBe(activeVersion);
    expect(await getTask(db, "owner", candidate.id)).toMatchObject({
      revision: claim,
      status: "in-progress",
      latestRun: { id: input.runId, phase: "setup" },
    });
  });
}

it("keeps work blocked after a failed assignment until its prerequisite is completed", async () => {
  using sqlite = new Database(":memory:");
  const { db, now, task, edit, depends, queue, otherProject } =
    await fixture(sqlite);
  const gate = await task("Build", {
    assignee: "oru",
    projectId: otherProject,
  });
  const deploy = await task("Deploy", { assignee: "oru" });
  await depends(deploy, gate);
  const attempt = request(gate, "assignment");
  expect(await claimTaskRun(db, runner, attempt, now())).toBeTruthy();
  await updateTaskRun(
    db,
    runner,
    gate.id,
    attempt.runId,
    { phase: "finished", outcome: "setup-failed" },
    now(),
  );
  expect(await getTask(db, "owner", gate.id)).toMatchObject({
    status: "not-started",
    assignee: "owner",
    latestRun: { outcome: "setup-failed" },
  });
  expect(await queue({ assignee: "oru" })).toEqual([]);
  const input = request(deploy, "assignment");
  expect(await claimTaskRun(db, runner, input, now())).toBeNull();
  const retry = request(await edit(gate, { assignee: "oru" }), "assignment");
  expect(await claimTaskRun(db, runner, retry, now())).toBeTruthy();
  for (const phase of ["implementation", "deployment"] as const)
    await updateTaskRun(db, runner, gate.id, retry.runId, { phase }, now());
  await updateTaskRun(
    db,
    runner,
    gate.id,
    retry.runId,
    { phase: "finished", outcome: "project-deployed" },
    now(),
  );
  expect(await queue({ assignee: "oru" })).toMatchObject([{ id: deploy.id }]);
  expect(await claimTaskRun(db, runner, input, now())).toBeTruthy();
});

it("waits for manual completion when the prerequisite was published for review", async () => {
  using sqlite = new Database(":memory:");
  const { db, now, task, edit, depends, queue, ready } = await fixture(sqlite);
  const build = await task("Build", { assignee: "oru" });
  const ship = await task("Ship", { tagIds: [ready] });
  await depends(ship, build);
  const attempt = request(build, "assignment");
  expect(await claimTaskRun(db, runner, attempt, now())).toBeTruthy();
  await updateTaskRun(
    db,
    runner,
    build.id,
    attempt.runId,
    { phase: "implementation" },
    now(),
  );
  const result = await updateTaskRun(
    db,
    runner,
    build.id,
    attempt.runId,
    {
      phase: "finished",
      outcome: "published",
      reviewUrl: "https://example.org/repo/tree/codex/build",
    },
    now(),
  );
  expect(result.status).toBe("updated");
  expect(await queue({ tagId: ready })).toEqual([]);
  const next = request(ship, "ready-tag");
  expect(await claimTaskRun(db, runner, next, now())).toBeNull();
  await edit(build, { status: "completed" });
  expect(await queue({ tagId: ready })).toMatchObject([{ id: ship.id }]);
  expect(await claimTaskRun(db, runner, next, now())).toBeTruthy();
});

it("does not follow another account's edges or statuses for the same task IDs", async () => {
  using sqlite = new Database(":memory:");
  const { db, now, task, depends, queue } = await fixture(sqlite);
  const gate = await task("Gate", { status: "completed" });
  const deploy = await task("Deploy", { assignee: "oru" });
  const extra = await task("Unrelated");
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, 'r');
    INSERT INTO items SELECT 'other', id, kind, title, revision, created_at, updated_at FROM items WHERE account_id = 'owner' AND kind = 'task';
    INSERT INTO tasks (account_id, item_id, status) SELECT 'other', id, 'not-started' FROM items WHERE account_id = 'other';
  `);
  await setTaskDependency(db, "other", deploy.id, extra.id, true);
  await setTaskDependency(db, "other", gate.id, extra.id, true);
  await depends(deploy, gate);
  expect(await queue({ assignee: "oru" })).toMatchObject([{ id: deploy.id }]);
  expect(
    await claimTaskRun(db, runner, request(deploy, "assignment"), now()),
  ).toBeTruthy();
  expect(
    await listTasks(db, "other", { unblockedOnly: true, limit: 5, offset: 0 }),
  ).toMatchObject([{ id: extra.id }]);
});
