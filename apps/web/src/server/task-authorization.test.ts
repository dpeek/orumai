import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { TaskQueue } from "../../../../scripts/task-runner/queue.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { createTask, listTasks, updateTask } from "./tasks-store.ts";
import { createTag } from "./items-store.ts";
import { setTaskDependency } from "./item-relations-store.ts";
import { claimTaskRun, checkTaskApproval } from "./task-runs-store.ts";
import { expectD1ReadDepth, setupWorker } from "./worker-test-fixture.ts";

const id = () => crypto.randomUUID();
const owner = { accountId: "owner", kind: "owner" } as const;
const runner = { accountId: "owner", kind: "oru" } as const;

async function fixture(sqlite: Database) {
  const {
    env: { DB: db },
    request,
  } = await setupWorker(sqlite);
  const project = {
    id: id(),
    name: "Test",
    repositoryUrl: "https://github.com/example/test",
    baseBranch: "main",
  };
  await createTaskProject(db, "owner", project, 1);
  const ready = (await createTag(db, "owner", "Ready"))!.tag.id;
  const create = async (
    title: string,
    status: "completed" | "not-started",
    now: number,
  ) =>
    (
      await createTask(
        db,
        owner,
        {
          id: id(),
          projectId: project.id,
          title,
          status,
          assignee: "oru",
          tagIds: [ready],
        },
        now,
      )
    ).task!;
  const manual = await create("Manual", "not-started", 1);
  const prerequisite = await create("Prerequisite", "completed", 2);
  const approved = await create("Approved", "not-started", 3);
  const depends = (link: boolean) =>
    setTaskDependency(db, "owner", approved.id, prerequisite.id, link);
  await depends(true);
  const goal = id(),
    decision = id(),
    direction = id(),
    rev = id();
  sqlite.run(
    "INSERT INTO planning_goals (id,project_id,fields,revision,created_at,updated_at) VALUES (?,?,'{}',?,1,1)",
    [goal, project.id, id()],
  );
  for (const [key, revision] of [
    [direction, rev],
    [decision, id()],
  ] as const)
    sqlite.run(
      "INSERT INTO decisions (id,goal_id,proposal,implementation,status,revision,created_at,updated_at) VALUES (?,?,'{}',?,'answered',?,1,1)",
      [
        key,
        goal,
        key === decision
          ? JSON.stringify({
              directions: [{ id: direction, revision: rev }],
              releaseMode: "review",
            })
          : null,
        revision,
      ],
    );
  sqlite.run(
    `INSERT INTO task_approvals (task_id,decision_id,project_id,task_revision,decision_revision,
      repository_url,base_branch,release_mode,prerequisite_ids,approved_at,actor_id)
    VALUES (?,?,?,?,?,?,?,'review',?,1,'owner')`,
    [
      approved.id,
      decision,
      project.id,
      approved.revision,
      id(),
      project.repositoryUrl,
      project.baseBranch,
      JSON.stringify([prerequisite.id]),
    ],
  );
  const claim = {
    taskId: approved.id,
    revision: approved.revision,
    projectId: project.id,
    runId: id(),
    repository: { url: project.repositoryUrl, baseBranch: project.baseBranch },
  };
  const next = async (approvalProtocol?: 1) =>
    (
      await listTasks(db, "owner", {
        runnerQueue: true,
        status: "not-started",
        projectId: project.id,
        limit: 1,
        offset: 0,
        assignee: "oru",
        approvalProtocol,
      })
    )[0]?.id;
  return {
    db,
    request,
    approved,
    manual,
    prerequisite,
    project,
    claim,
    next,
    depends,
    direction,
  };
}

it("prepares the atomic assignment claim and its receipt within D1's depth limit", async () => {
  using sqlite = new Database(":memory:");
  const { db, claim } = await fixture(sqlite);
  const prepare = vi.spyOn(db, "prepare");
  const revision = await claimTaskRun(
    db,
    runner,
    { ...claim, source: "assignment", approvalProtocol: 1 },
    10,
  );
  expect(revision).toBeTruthy();
  await expectD1ReadDepth(sqlite, prepare.mock.calls);
});

it("protects both claim paths and filters invalid approvals before paging manual tasks", async () => {
  using sqlite = new Database(":memory:");
  const { db, claim, next, manual, approved, depends, prerequisite } =
    await fixture(sqlite);
  expect(await next()).toBe(manual.id);
  expect(await next(1)).toBe(approved.id);
  for (const source of ["assignment", "ready-tag"] as const) {
    expect(await claimTaskRun(db, runner, { ...claim, source }, 10)).toBeNull();
    expect(
      await claimTaskRun(
        db,
        runner,
        {
          ...claim,
          source,
          approvalProtocol: 1,
          repository: { ...claim.repository, baseBranch: "different" },
        },
        10,
      ),
    ).toBeNull();
  }
  const planned = { ...claim, approvalProtocol: 1 as const };
  await depends(false);
  expect(await next(1)).toBe(manual.id);
  expect(await claimTaskRun(db, runner, planned, 11)).toBeNull();
  await depends(true);
  expect(await next(1)).toBe(approved.id);
  await updateTask(
    db,
    "owner",
    prerequisite.id,
    { ...prerequisite, status: "in-progress" },
    12,
  );
  expect(await next(1)).toBe(manual.id);
  expect(await claimTaskRun(db, runner, planned, 13)).toBeNull();
});

it("rechecks the approved revision, including after the owner reassigns edited work", async () => {
  using sqlite = new Database(":memory:");
  const { db, claim, next, manual, approved } = await fixture(sqlite);
  const result = await updateTask(
    db,
    "owner",
    approved.id,
    { ...approved, title: "Unreviewed scope" },
    10,
  );
  if (result.status !== "updated")
    throw new Error("Could not edit the fixture");
  expect(await next(1)).toBe(manual.id);
  expect(
    await claimTaskRun(
      db,
      runner,
      { ...claim, approvalProtocol: 1, revision: result.task.revision },
      11,
    ),
  ).toBeNull();
});

it("delivers the release restriction over the runner channel and refuses stale publication", async () => {
  using sqlite = new Database(":memory:");
  const { db, project, approved, request, claim, direction, depends, manual } =
    await fixture(sqlite);
  const token =
    "one_" +
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      "base64url",
    );
  sqlite.run(
    "INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes) VALUES (?, 'owner', 'Fixture', ?, ?, ?)",
    [
      id(),
      Bun.CryptoHasher.hash("sha256", token, "hex"),
      Date.now(),
      JSON.stringify(taskRunnerScopes),
    ],
  );
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (incoming) =>
      request(new URL(incoming.url).pathname, {
        method: incoming.method,
        headers: incoming.headers,
        body: incoming.body ? await incoming.arrayBuffer() : undefined,
      }),
  });
  const queue = new TaskQueue(
    server.url.origin,
    token,
    AbortSignal.timeout(10_000),
    project,
  );
  try {
    await queue.connect();
    expect(await queue.next()).toMatchObject({
      id: approved.id,
      source: "ready-tag",
    });
    expect(
      await queue.claim(approved.id, approved.revision, claim.runId),
    ).toBeUndefined();
    const receipt = await queue.claimRun(
      approved.id,
      approved.revision,
      claim.runId,
    );
    expect(receipt?.approvedRelease).toBe("review");
    expect(await claimTaskRun(db, runner, claim, Date.now())).toBeNull();
    expect(
      await queue.claimRun(approved.id, approved.revision, claim.runId),
    ).toEqual(receipt);
    expect(
      await claimTaskRun(
        db,
        runner,
        { ...claim, approvalProtocol: 1 },
        Date.now() + 200_000,
      ),
    ).toBeNull();
    expect(await queue.next()).toMatchObject({ id: manual.id });
    await queue.report(approved.id, claim.runId, { phase: "implementation" });
    const check = {
      taskId: approved.id,
      runId: claim.runId,
      revision: receipt!.revision!,
      releaseMode: "review" as const,
    };
    await queue.assertApproval(check);
    await expect(
      queue.assertApproval({ ...check, releaseMode: "deploy" }),
    ).rejects.toThrow("approval changed");
    expect(
      await checkTaskApproval(db, runner, check, Date.now() + 200_000),
    ).toBe(false);
    await depends(false);
    await expect(queue.assertApproval(check)).rejects.toThrow(
      "approval changed",
    );
    await depends(true);
    await queue.assertApproval(check);
    sqlite.run("UPDATE decisions SET revision=? WHERE id=?", [id(), direction]);
    await expect(queue.assertApproval(check)).rejects.toThrow(
      "approval changed",
    );
  } finally {
    await queue.close();
  }
});
