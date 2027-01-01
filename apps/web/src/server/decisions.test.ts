import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { TaskQueue } from "../../../../scripts/task-runner/queue.ts";
import { Schema } from "effect";
import {
  AutomaticPlanningClaim,
  DecisionsSnapshot,
  automaticPlanningApi,
  PlanningClaim,
  decisionsApi,
  implementationDescription,
  planningClaimApi,
  planningLeaseMs,
  planningResultApi,
  planningVersionHeader,
} from "../decisions-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { createTaskProject } from "./task-projects-store.ts";
import {
  claimTaskRunWithApproval,
  recordClaimFailure,
  updateTaskRun,
} from "./task-runs-store.ts";
import type { TaskRunUpdate } from "../task-run-contract.ts";
import { createTask, getTask, updateTask } from "./tasks-store.ts";
import {
  getTaskDependencies,
  setTaskDependency,
} from "./item-relations-store.ts";
import { createTag } from "./items-store.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

const id = () => crypto.randomUUID();
const goal = {
  title: "Find project files",
  brief: "Search by project.",
  requirements: ["Show each file once"],
  taskIds: [],
  horizon: "now",
};
const proposal = {
  question: "Which files belong?",
  rationale: "Include the files linked by hand.",
  options: ["Direct links", "All attachments"],
  recommended: 0,
  sources: ["Search"],
};
const commit = "a".repeat(40);
async function fixture(sqlite: Database, pilot = false) {
  const f = await setupWorker(sqlite);
  const session = f.cookies(await f.signIn(password));
  const projectId = id(),
    other = id();
  for (const project of [projectId, other, id()]) {
    await createTaskProject(
      f.env.DB,
      "owner",
      {
        id: project,
        name: pilot && project === projectId ? "Orumai" : project,
        repositoryUrl:
          pilot && project === projectId
            ? "https://github.com/dpeek/orumai"
            : project === projectId || project === other
              ? "https://github.com/example/app"
              : "https://example.net/app",
        baseBranch: "main",
        description: "Project brief.",
      },
      Date.now(),
    );
  }
  const browser = (input?: object, headers: Record<string, string> = {}) =>
    f.request(decisionsApi, {
      method: input ? "POST" : "GET",
      headers: {
        cookie: session,
        origin: f.origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [itemsAccountHeader]: "owner",
        ...headers,
      },
      body: input ? JSON.stringify(input) : undefined,
    });
  const snapshot = async (input?: object) => {
    const response = await browser(input);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return Schema.decodeUnknownSync(DecisionsSnapshot)(await response.json());
  };
  const issue = () => {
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
    return token;
  };
  const runner = issue();
  const post = (path: string, body: object, token = runner, version = "3") =>
    f.request(path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        [planningVersionHeader]: version,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const claim = async () => {
    const response = await post(planningClaimApi, {});
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(PlanningClaim)(await response.json());
  };
  const create = { action: "createGoal", projectId, requestId: id(), ...goal };
  return {
    ...f,
    session,
    projectId,
    other,
    browser,
    snapshot,
    issue,
    post,
    claim,
    create,
  };
}

function draftResult(
  { requestId, leaseId, goal }: PlanningClaim,
  prerequisiteIds: string[] = [],
  releaseMode: "review" | "deploy" = "review",
  requirementIndices = goal.requirements.map((_, index) => index),
  productionChange?: string,
) {
  return {
    requestId,
    leaseId,
    outcome: "completed",
    commit,
    proposal: null,
    reply: null,
    implementation: {
      ...(productionChange && { productionChange }),
      requirementIndices,
      title: "Include project files",
      complexity: "complex",
      scope: "Offer a switch to include directly linked files.",
      exclusions: "Keep saved searches unchanged.",
      checks: [
        "Add two projects with the same file.",
        "Check the file appears once.",
      ],
      prerequisiteIds,
      releaseMode,
      rationale: "The owner requested this in a private discussion.",
      sources: [],
    },
  };
}

async function proposeImplementation(
  f: Awaited<ReturnType<typeof fixture>>,
  g: { id: string; revision: string },
  prerequisiteIds: string[] = [],
  releaseMode: "review" | "deploy" = "review",
  requirementIndices?: number[],
  productionChange?: string,
) {
  const requestId = id();
  const queued = await f.snapshot({
    action: "implement",
    requestId,
    goalId: g.id,
    revision: g.revision,
  });
  expect(queued.planning).toMatchObject([{ implementation: true, requestId }]);
  const result = await f.post(
    planningResultApi,
    draftResult(
      await f.claim(),
      prerequisiteIds,
      releaseMode,
      requirementIndices,
      productionChange,
    ),
  );
  expect(result.status).toBe(204);
  const offer = (await f.snapshot()).decisions.find((d) => d.id === requestId)!;
  return {
    offer,
    approve: {
      action: "approve",
      revision: offer.revision,
      decisionId: offer.id,
      requestId: id(),
    },
  };
}

it("approves exactly the offered task and prerequisites once across concurrent tabs and retries", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const prerequisite = id();
  await createTask(
    f.env.DB,
    { kind: "owner", accountId: "owner" },
    {
      id: prerequisite,
      projectId: f.projectId,
      title: "List files",
      status: "completed",
    },
    Date.now(),
  );
  const g = (await f.snapshot({ ...f.create, taskIds: [prerequisite] }))
    .goals[0]!;
  const { offer, approve } = await proposeImplementation(f, g, [prerequisite]);
  expect(offer.implementation?.complexity).toBe("complex");
  expect(offer.implementation?.prerequisites).toMatchObject([
    { id: prerequisite, title: "List files" },
  ]);
  expect(
    (await f.browser({ ...approve, action: "answer", choice: 0, text: "" }))
      .status,
  ).toBe(409);
  expect((await f.snapshot()).tasks).toHaveLength(1);
  // Simulate a silently skipped edge. The Task and the approval must roll
  // back together so the exact same request can be retried after recovery.
  db.run(
    `CREATE TRIGGER skip_edge BEFORE INSERT ON item_edges BEGIN SELECT RAISE(IGNORE); END`,
  );
  expect((await f.browser(approve)).status).toBe(503);
  db.run("DROP TRIGGER skip_edge");
  expect(await f.snapshot()).toMatchObject({
    tasks: [{ id: prerequisite }],
    decisions: [offer],
    goals: [g],
  });
  const [first, second] = await Promise.all([
    f.snapshot({
      ...approve,
      title: "Overridden",
      releaseMode: "deploy",
      complexity: "routine",
    }),
    f.snapshot({ ...approve, requestId: id() }),
  ]);
  const decision = first.decisions[0]!;
  const taskId = decision.approvedTaskId!;
  expect(second.decisions).toEqual(first.decisions);
  expect((await f.snapshot(approve)).decisions).toEqual(first.decisions);
  expect(first.tasks).toHaveLength(2);
  expect(first.tasks.find((t) => t.id === taskId)?.hold).toBeUndefined();
  expect(first.goals[0]!.taskIds).toEqual([prerequisite, taskId]);
  expect(first.goals[0]!.revision).not.toBe(g.revision);
  expect(decision).toMatchObject({
    status: "answered",
    events: [{ kind: "approve" }],
  });
  const task = (await getTask(f.env.DB, "owner", taskId))!;
  expect(task).toMatchObject({
    title: "Include project files",
    description: implementationDescription(offer.implementation!),
    status: "not-started",
    tagIds: [],
    assignee: "oru",
    projectId: f.projectId,
  });
  expect(task.description).not.toContain("private discussion");
  expect(await getTaskDependencies(f.env.DB, "owner", taskId)).toMatchObject({
    dependsOn: [{ id: prerequisite }],
    blocks: [],
  });
  expect(db.query("SELECT * FROM task_approvals").all()).toMatchObject([
    {
      decision_id: offer.id,
      decision_revision: offer.revision,
      actor_id: "owner",
      task_id: taskId,
      task_revision: task.revision,
      release_mode: "review",
      prerequisite_ids: JSON.stringify([prerequisite]),
    },
  ]);
  expect(
    (await f.browser({ ...approve, requestId: f.create.requestId })).status,
  ).toBe(409);
  expect(
    (
      await f.browser({
        ...approve,
        action: "reconsider",
        revision: decision.revision,
        requestId: id(),
      })
    ).status,
  ).toBe(409);
  const runId = id();
  const receipt = await claimTaskRunWithApproval(
    f.env.DB,
    { kind: "oru", accountId: "owner" },
    {
      taskId,
      runId,
      projectId: f.projectId,
      revision: task.revision,
      source: "assignment",
      approvalProtocol: 1,
      repository: {
        url: offer.implementation!.repositoryUrl,
        baseBranch: "main",
      },
    },
    Date.now(),
  );
  expect(receipt).toMatchObject({
    approvedRelease: "review",
    complexity: "complex",
    revision: expect.any(String),
  });
  expect(
    (await f.snapshot()).tasks.find((t) => t.id === taskId)?.latestRun,
  ).toMatchObject({ id: runId, phase: "setup" });
});

const createAttempt = async (
  f: Awaited<ReturnType<typeof fixture>>,
  goalId: string,
  releaseMode: "review" | "deploy",
  requirementIndices?: number[],
  productionChange?: string,
) => {
  const g = (await f.snapshot()).goals.find((goal) => goal.id === goalId)!;
  const { offer, approve } = await proposeImplementation(
    f,
    g,
    [],
    releaseMode,
    requirementIndices,
    productionChange,
  );
  const data = await f.snapshot(approve);
  const decision = data.decisions.find((d) => d.id === offer.id)!;
  const task = data.tasks.find((t) => t.id === decision.approvedTaskId)!;
  const runId = id();
  const actor = { kind: "oru", accountId: "owner" } as const;
  const claim = await claimTaskRunWithApproval(
    f.env.DB,
    actor,
    {
      taskId: task.id,
      projectId: task.projectId,
      revision: task.revision!,
      runId,
      source: "assignment",
      approvalProtocol: 1,
      repository: {
        url: offer.implementation!.repositoryUrl,
        baseBranch: "main",
      },
    },
    Date.now(),
  );
  expect(claim.approvedRelease).toBe(releaseMode);
  const report = (update: TaskRunUpdate) =>
    updateTaskRun(f.env.DB, actor, task.id, runId, update, Date.now());
  await report({ phase: "implementation" });
  return { decision, task, runId, report };
};

it("retains attempt evidence and requirement versions for History and fresh planning claims", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const initialRequirements = [
    "Show each file exactly once.",
    "Keep saved searches unchanged.",
  ];
  const first = (
    await f.snapshot({ ...f.create, requirements: initialRequirements })
  ).goals[0]!;

  const original = await createAttempt(f, first.id, "deploy");
  const failedCommit = "b".repeat(40);
  const repairedCommit = "c".repeat(40);
  const previewUrl = `https://fixture--r${original.runId.replaceAll("-", "")}.example.test/`;
  await original.report({ phase: "deployment" });
  const failed = {
    phase: "delivery-evidence",
    attempt: "implementation",
    outcome: "failed",
    evidence: {
      summary: "Added the search filter.",
      candidateCommit: failedCommit,
      checks: [
        {
          name: "Smoke check",
          result: "failed",
          candidateCommit: failedCommit,
        },
      ],
      unresolvedRisks: ["The filter could omit archived files."],
      previewUrl,
    },
  } satisfies TaskRunUpdate;
  expect((await original.report(failed)).status).toBe("updated");
  expect(
    (
      await original.report({
        ...failed,
        evidence: { summary: "Replay must not rewrite evidence." },
      })
    ).status,
  ).toBe("stale");
  expect(
    (
      await original.report({
        phase: "delivery-evidence",
        attempt: "recovery",
        evidence: {
          summary: "Fixed filtering for archives.",
          candidateCommit: repairedCommit,
          checks: [
            {
              name: "Smoke check",
              result: "passed",
              candidateCommit: repairedCommit,
            },
          ],
          unresolvedRisks: [],
        },
      })
    ).status,
  ).toBe("updated");
  const deployed = {
    phase: "finished",
    outcome: "deployed",
    deploymentUrl: "https://example.test/builds/1",
    delivery: {
      attempt: "recovery",
      resultCommit: repairedCommit,
      liveUrl: "https://example.test/app",
    },
  } satisfies TaskRunUpdate;
  expect((await original.report(deployed)).status).toBe("updated");
  expect(
    (
      await original.report({
        ...deployed,
        delivery: { ...deployed.delivery, resultCommit: commit },
      })
    ).status,
  ).toBe("updated");
  // Simulate the one-row activity cache moving on while the archive remains.
  db.run(
    "UPDATE task_runs SET id = ? WHERE account_id = 'owner' AND task_id = ?",
    [id(), original.task.id],
  );
  expect((await original.report(deployed)).status).toBe("stale");

  const review = await createAttempt(f, first.id, "review");
  await review.report({
    phase: "finished",
    outcome: "published",
    reviewUrl: "https://example.test/branch",
    delivery: { candidateCommit: commit, resultCommit: commit },
  });
  const uncertain = await createAttempt(f, first.id, "review");
  await uncertain.report({
    phase: "finished",
    outcome: "publish-failed",
    reason: "No release confirmation.",
    delivery: { candidateCommit: commit },
  });
  const other = (
    await f.snapshot({ ...f.create, requestId: id(), projectId: f.other })
  ).goals.find((goal) => goal.projectId === f.other)!;
  const privateRun = await createAttempt(f, other.id, "review");
  await privateRun.report({
    phase: "finished",
    outcome: "published",
    reviewUrl: "https://other.example.test/branch",
    summary: "Other project evidence",
  });

  const updateGoal = async (fields: {
    title?: string;
    requirements?: string[];
  }) => {
    const g = (await f.snapshot()).goals.find((goal) => goal.id === first.id)!;
    return (
      await f.snapshot({
        ...g,
        ...fields,
        action: "updateGoal",
        requestId: id(),
        goalId: g.id,
      })
    ).goals.find((goal) => goal.id === first.id)!;
  };
  const revised = await updateGoal({
    requirements: [
      "Show each archived file exactly once.",
      initialRequirements[1]!,
    ],
  });
  expect(revised.requirementVersions![0]!.version).not.toBe(
    first.requirementVersions![0]!.version,
  );
  expect(revised.requirementVersions![1]).toEqual(
    first.requirementVersions![1],
  );
  const renamed = await updateGoal({ title: "Search project archives" });
  expect(renamed.requirementVersions).toEqual(revised.requirementVersions);

  // A fresh owner session can read the archive without visiting any destination.
  const cookie = f.cookies(await f.signIn(password));
  const response = await f.request(decisionsApi, {
    headers: { cookie, [itemsAccountHeader]: "owner" },
  });
  const data = Schema.decodeUnknownSync(DecisionsSnapshot)(
    await response.json(),
  );
  const archived = data.decisions.find((d) => d.id === original.decision.id)!;
  expect(archived.implementation?.reviewedRequirements).toEqual(
    first.requirementVersions,
  );
  expect(archived.implementation?.scope).toBe(
    original.decision.implementation?.scope,
  );
  expect(archived.approvedTaskId).toBe(original.task.id);
  expect(archived.deliveryAttempts).toMatchObject([
    { ...failed.evidence, outcome: "failed", attempt: "implementation" },
    {
      outcome: "deployed",
      attempt: "recovery",
      summary: "Fixed filtering for archives.",
      candidateCommit: repairedCommit,
      resultCommit: repairedCommit,
      checks: [{ result: "passed" }],
      unresolvedRisks: [],
      liveUrl: "https://example.test/app",
      deploymentDetailsUrl: "https://example.test/builds/1",
    },
  ]);
  expect(
    data.decisions.find((d) => d.id === review.decision.id)?.deliveryAttempts,
  ).toMatchObject([
    {
      outcome: "branch-review",
      branchUrl: "https://example.test/branch",
      resultCommit: commit,
    },
  ]);
  expect(
    data.decisions.find((d) => d.id === uncertain.decision.id)
      ?.deliveryAttempts,
  ).toMatchObject([
    {
      outcome: "release-unconfirmed",
      candidateCommit: commit,
      reason: "No release confirmation.",
    },
  ]);

  await f.snapshot({
    action: "plan",
    goalId: renamed.id,
    revision: renamed.revision,
    requestId: id(),
  });
  const claim = await f.claim();
  expect(claim.goal.requirementVersions).toEqual(revised.requirementVersions);
  expect(claim.decisions.find((d) => d.id === archived.id)).toEqual(archived);
  expect(JSON.stringify(claim)).not.toContain("Other project evidence");
});

it("distinguishes an incomplete prerequisite from a changed approval in History", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const prerequisite = id();
  await createTask(
    f.env.DB,
    { kind: "owner", accountId: "owner" },
    {
      id: prerequisite,
      projectId: f.projectId,
      title: "List files",
      status: "not-started",
    },
    Date.now(),
  );
  const g = (await f.snapshot(f.create)).goals[0]!;
  const { approve } = await proposeImplementation(f, g, [prerequisite]);
  const approved = await f.snapshot(approve);
  const taskId = approved.decisions[0]!.approvedTaskId!;
  expect(approved.tasks.find((t) => t.id === taskId)?.hold).toBe(
    "prerequisites",
  );
  db.run("DELETE FROM item_edges WHERE source_id = ?", [taskId]);
  expect((await f.snapshot()).tasks.find((t) => t.id === taskId)?.hold).toBe(
    "approval",
  );
});

it("surfaces a sanitized claim blocker, keeps other work moving and clears it on recovery", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const { approve } = await proposeImplementation(f, g);
  const snapshot = await f.snapshot(approve);
  const project = snapshot.projects.find((p) => p.id === f.projectId)!;
  const task = snapshot.tasks[0]!;
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) =>
      f.request(new URL(request.url).pathname, {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.arrayBuffer() : undefined,
      }),
  });
  const queue = new TaskQueue(
    server.url.origin,
    f.issue(),
    AbortSignal.timeout(15_000),
    project,
  );
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const fail = async (message: string, runId = id()) => {
    // Simulate the D1 failure at claim time. Only the claim batch fails.
    const batch = vi
      .spyOn(f.env.DB, "batch")
      .mockRejectedValueOnce(
        new Error("D1_ERROR: private SQL", { cause: new Error(message) }),
      );
    try {
      await expect(
        queue.claimRun(task.id, task.revision!, runId, "assignment"),
      ).rejects.toThrow(runId);
    } finally {
      batch.mockRestore();
    }
    return runId;
  };
  const failure = async () =>
    (await f.snapshot()).tasks.find((t) => t.id === task.id)?.claimFailure;
  try {
    await queue.connect();
    expect(await queue.next()).toMatchObject({ id: task.id });
    const first = await fail("SQLITE_BUSY");
    await fail("SQLITE_BUSY", first);
    await fail("unclassified internal error");
    expect(await failure()).toBeUndefined();
    const third = await fail("database is locked");
    expect(await failure()).toMatchObject({
      kind: "temporary",
      attempts: 3,
      reference: third,
    });
    expect(await queue.next()).toBeUndefined();
    const manual = id();
    await createTask(
      f.env.DB,
      { accountId: "owner", kind: "owner" },
      {
        id: manual,
        projectId: f.projectId,
        title: "Other work",
        assignee: "oru",
      },
      Date.now(),
    );
    expect(await queue.next()).toMatchObject({ id: manual });
    sqlite.run("DELETE FROM task_claim_failures");
    const depth = await fail(
      "Expression tree is too large (maximum depth 100)",
    );
    expect(await failure()).toMatchObject({
      kind: "depth",
      attempts: 1,
      reference: depth,
    });
    expect(logs).toHaveBeenCalledWith({
      operation: "claim_task_run",
      kind: "depth",
      reference: depth,
    });
    expect(JSON.stringify(logs.mock.calls)).not.toContain("private SQL");
    sqlite.run("UPDATE task_claim_failures SET retry_at = 0");
    const runId = id();
    const receipt = await queue.claimRun(
      task.id,
      task.revision!,
      runId,
      "assignment",
    );
    expect(receipt).toMatchObject({
      approvedRelease: "review",
      complexity: "complex",
    });
    expect(
      await queue.claimRun(task.id, task.revision!, runId, "assignment"),
    ).toEqual(receipt);
    expect(await failure()).toBeUndefined();
    expect(sqlite.query("SELECT * FROM task_claim_failures").all()).toEqual([]);
  } finally {
    logs.mockRestore();
    await queue.close();
  }
});

it("retains the approval after task deletion and rejects another proposal on the original goal revision", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const { approve, offer } = await proposeImplementation(f, g, [], "deploy");
  const other = await proposeImplementation(f, g);
  const approved = await f.snapshot(approve);
  const taskId = approved.tasks[0]!.id;
  expect(
    db.query("SELECT task_id, release_mode FROM task_approvals").all(),
  ).toEqual([{ task_id: taskId, release_mode: "deploy" }]);
  expect((await f.browser(other.approve)).status).toBe(409);
  db.run("DELETE FROM items WHERE id=?", [taskId]);
  const replay = await f.snapshot({ ...approve, requestId: id() });
  expect(replay.tasks).toEqual([]);
  expect(replay.decisions.find((d) => d.id === offer.id)?.approvedTaskId).toBe(
    taskId,
  );
});

it("holds an approved task if any saved answer changes or disappears", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const directions = [];
  for (const question of ["Index file names?", "Index file contents?"]) {
    const requestId = id();
    const state = await f.snapshot({
      ...proposal,
      action: "propose",
      requestId,
      goalId: g.id,
      question,
    });
    const decision = state.decisions.find((d) => d.id === requestId)!;
    const answered = await f.snapshot({
      action: "answer",
      requestId: id(),
      decisionId: decision.id,
      revision: decision.revision,
      choice: 0,
      text: "",
    });
    directions.push(answered.decisions.find((d) => d.id === decision.id)!);
  }
  const { approve } = await proposeImplementation(f, g);
  const approved = await f.snapshot(approve);
  expect(approved.tasks[0]!.hold).toBeUndefined();
  const first = directions[0]!;
  const hold = async () => (await f.snapshot()).tasks[0]!.hold;
  db.run("UPDATE decisions SET revision = ? WHERE id = ?", [id(), first.id]);
  expect(await hold()).toBe("approval");
  db.run("UPDATE decisions SET revision = ? WHERE id = ?", [
    first.revision,
    first.id,
  ]);
  expect(await hold()).toBeUndefined();
  db.run("DELETE FROM decisions WHERE id = ?", [first.id]);
  expect(await hold()).toBe("approval");
});

it("holds proposals when the goal, directions, prerequisites, repository or access change", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const prerequisite = id();
  await createTask(
    f.env.DB,
    { kind: "owner", accountId: "owner" },
    { id: prerequisite, projectId: f.projectId, title: "List files" },
    Date.now(),
  );
  const g = (await f.snapshot(f.create)).goals[0]!;
  const question = (
    await f.snapshot({
      action: "propose",
      requestId: id(),
      goalId: g.id,
      ...proposal,
    })
  ).decisions[0]!;
  const first = await proposeImplementation(f, g);
  const answered = await f.snapshot({
    action: "answer",
    requestId: id(),
    decisionId: question.id,
    revision: question.revision,
    choice: 0,
    text: "",
  });
  expect((await f.browser(first.approve)).status).toBe(409);
  const answer = answered.decisions.find((d) => d.id === question.id)!;
  const second = await proposeImplementation(f, g, [prerequisite]);
  db.run("UPDATE workspace_tasks SET project_id=? WHERE item_id=?", [
    f.other,
    prerequisite,
  ]);
  expect((await f.browser(second.approve)).status).toBe(409);
  db.run("UPDATE workspace_tasks SET project_id=? WHERE item_id=?", [
    g.projectId,
    prerequisite,
  ]);
  db.run("UPDATE task_projects SET base_branch='release' WHERE id=?", [
    g.projectId,
  ]);
  expect((await f.browser(second.approve)).status).toBe(409);
  db.run("UPDATE task_projects SET base_branch='main' WHERE id=?", [
    g.projectId,
  ]);
  await f.snapshot({
    action: "reconsider",
    decisionId: answer.id,
    revision: answer.revision,
    requestId: id(),
  });
  expect((await f.browser(second.approve)).status).toBe(409);
  const third = await proposeImplementation(f, g);
  const changed = (
    await f.snapshot({
      ...goal,
      action: "updateGoal",
      requestId: id(),
      goalId: g.id,
      revision: g.revision,
      title: "New scope",
    })
  ).goals[0]!;
  expect((await f.browser(third.approve)).status).toBe(409);
  const fourth = await proposeImplementation(f, changed);
  db.run("DELETE FROM workspace_item_readers WHERE account_id='owner'");
  expect((await f.browser(fourth.approve)).status).toBe(409);
  expect(db.query("SELECT * FROM task_approvals").all()).toEqual([]);
  expect(
    db.query("SELECT * FROM planning_history WHERE action='approve'").all(),
  ).toEqual([]);
  expect(db.query("SELECT item_id FROM tasks").all()).toEqual([
    { item_id: prerequisite },
  ]);
});

it("limits decisions to the owner and configured private projects, including linked tasks", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const { accountId, secret } = await invitePilot(f);
  screenPilotPasswords();
  try {
    expect(
      (
        await f.call(redeemInvitationPath, {
          secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = f.cookies(await f.signIn(pilotPassword, pilotEmail));
  expect((await f.browser(undefined, { cookie: "" })).status).toBe(401);
  expect(
    (await f.browser(undefined, { [itemsAccountHeader]: accountId })).status,
  ).toBe(403);
  expect(
    (
      await f.browser(undefined, {
        cookie: pilot,
        [itemsAccountHeader]: accountId,
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await f.browser(f.create, {
        cookie: pilot,
        [itemsAccountHeader]: accountId,
      })
    ).status,
  ).toBe(403);
  expect(
    (await f.browser(f.create, { [workspaceIdHeader]: id() })).status,
  ).toBe(400);
  expect(
    (await f.browser(f.create, { origin: "https://other.example" })).status,
  ).toBe(403);
  expect((await f.call(decisionsApi, undefined, f.session)).status).toBe(403);
  const taskId = id();
  await createTask(
    f.env.DB,
    { kind: "owner", accountId: "owner" },
    { id: taskId, projectId: f.projectId, title: "Linked task" },
    Date.now(),
  );
  expect(
    (await f.browser({ ...f.create, projectId: f.other, taskIds: [taskId] }))
      .status,
  ).toBe(409);
  const created = await f.snapshot({ ...f.create, taskIds: [taskId] });
  expect(created.projects).toHaveLength(2);
  expect(created.tasks).toEqual([
    {
      revision: expect.any(String),
      projectId: f.projectId,
      id: taskId,
      title: "Linked task",
      status: "not-started",
    },
  ]);
  expect(created.goals[0]).toMatchObject({
    projectId: f.projectId,
    taskIds: [taskId],
  });
  db.run("UPDATE workspace_tasks SET project_id = ? WHERE item_id = ?", [
    f.other,
    taskId,
  ]);
  expect((await f.snapshot()).goals[0]!.taskIds).toEqual([]);
  expect((await f.post(planningClaimApi, {}, "invalid")).status).toBe(401);
});

it("retains the exact answers, prevents stale writes and never creates tasks", async () => {
  using db = new Database(":memory:");
  const { browser, snapshot, create } = await fixture(db);
  const goalId = create.requestId;
  const first = (await snapshot(create)).goals[0]!;
  expect((await snapshot(create)).goals).toEqual([first]);
  expect((await browser({ ...create, title: "Changed" })).status).toBe(409);
  const update = {
    ...goal,
    action: "updateGoal",
    goalId,
    requestId: id(),
    revision: first.revision,
    horizon: "next",
  };
  expect((await snapshot(update)).goals[0]!.horizon).toBe("next");
  expect((await browser({ ...update, requestId: id() })).status).toBe(409);
  const ask = { action: "propose", requestId: id(), goalId, ...proposal };
  expect((await browser({ ...ask, recommended: 2 })).status).toBe(400);
  const original = (await snapshot(ask)).decisions[0]!;
  const answer = {
    action: "answer",
    choice: 1,
    text: "Only for public files",
    decisionId: original.id,
    revision: original.revision,
    requestId: id(),
  };
  expect((await browser({ ...answer, choice: 2 })).status).toBe(409);
  expect((await browser({ ...answer, choice: null, text: "  " })).status).toBe(
    400,
  );
  const results = await Promise.all([snapshot(answer), snapshot(answer)]);
  expect(results[0]!.decisions).toEqual(results[1]!.decisions);
  const answered = results[0]!.decisions[0]!;
  expect(answered.status).toBe("answered");
  expect(answered.events).toEqual([
    { kind: "answer", choice: 1, text: answer.text, at: answered.updatedAt },
  ]);
  expect(
    (await browser({ ...answer, choice: 0, requestId: id() })).status,
  ).toBe(409);
  const change = async (action: string, revision: string) =>
    (
      await snapshot({
        action,
        revision,
        decisionId: original.id,
        requestId: id(),
      })
    ).decisions[0]!;
  const reopened = await change("reconsider", answered.revision);
  const deferred = await change("defer", reopened.revision);
  expect(deferred.deferredUntil).toBe(deferred.updatedAt + 86_400_000);
  db.run("UPDATE decisions SET deferred_until=0");
  expect((await snapshot()).decisions[0]!.status).toBe("open");
  const declined = await change("decline", deferred.revision);
  expect(declined.status).toBe("declined");
  expect(declined.events.map((e) => e.kind)).toEqual([
    "answer",
    "reconsider",
    "defer",
    "decline",
  ]);
  expect((await snapshot()).tasks).toEqual([]);
  expect(
    db.query("SELECT id FROM items WHERE kind <> 'project'").all(),
  ).toEqual([]);
});

it("rechecks workspace access for a stale browser and an in-flight planner", async () => {
  using db = new Database(":memory:");
  const { snapshot, create, claim, browser, post } = await fixture(db);
  const g = (await snapshot(create)).goals[0]!;
  const ask = { action: "propose", requestId: id(), goalId: g.id, ...proposal };
  const d = (await snapshot(ask)).decisions[0]!;
  await snapshot({
    action: "plan",
    goalId: g.id,
    revision: g.revision,
    requestId: id(),
  });
  const { leaseId, requestId } = await claim();
  db.run("DELETE FROM workspace_item_readers WHERE account_id = 'owner'");
  expect(await snapshot()).toEqual({
    goals: [],
    projects: [],
    decisions: [],
    planning: [],
    tasks: [],
  });
  const answer = await browser({
    action: "answer",
    requestId: id(),
    decisionId: d.id,
    revision: d.revision,
    choice: 1,
    text: "",
  });
  expect(answer.status).toBe(409);
  const completion = await post(planningResultApi, {
    leaseId,
    requestId,
    outcome: "completed",
    commit,
    proposal,
    reply: null,
  });
  expect(completion.status).toBe(409);
  expect(db.query("SELECT status FROM decisions").all()).toEqual([
    { status: "open" },
  ]);
});

it("lets next-step planning ask a question and fences duplicate, foreign and stale completions", async () => {
  using db = new Database(":memory:");
  const { snapshot, browser, post, claim, create, issue, other } =
    await fixture(db);
  const g = (await snapshot(create)).goals[0]!;
  await snapshot({ ...create, projectId: other, requestId: id() });
  const plan = requestWork(g);
  expect((await snapshot(plan)).planning[0]!.status).toBe("queued");
  expect((await browser({ ...plan, requestId: id() })).status).toBe(409);
  const leased = await claim();
  expect(leased.implementation).toBe(true);
  expect(leased.project).toMatchObject({
    id: g.projectId,
    description: "Project brief.",
  });
  expect(leased.goal).toEqual(g);
  expect(leased.decisions).toEqual([]);
  expect((await post(planningClaimApi, {})).status).toBe(204);
  const result = {
    requestId: leased.requestId,
    leaseId: leased.leaseId,
    outcome: "completed",
    commit,
    proposal,
    reply: null,
  };
  expect((await post(planningResultApi, result, issue())).status).toBe(409);
  expect(
    (await post(planningResultApi, { ...result, reply: "no" })).status,
  ).toBe(400);
  expect(
    (await post(planningResultApi, { ...result, reply: "no", proposal: null }))
      .status,
  ).toBe(409);
  const deliveries = await Promise.all([
    post(planningResultApi, result),
    post(planningResultApi, result),
  ]);
  expect(deliveries.map((r) => r.status)).toEqual([204, 204]);
  expect(
    (await post(planningResultApi, { ...result, commit: "b".repeat(40) }))
      .status,
  ).toBe(409);
  const current = await snapshot();
  expect(current.planning).toEqual([]);
  expect(current.decisions).toHaveLength(1);
  const d = current.decisions[0]!;
  expect(d).toMatchObject({ ...proposal, commit, goalId: g.id });
  const note = {
    action: "discuss",
    decisionId: d.id,
    requestId: id(),
    revision: d.revision,
    text: "What about mobile?",
  };
  await snapshot(note);
  const reply = await claim();
  expect(reply.decisionId).toBe(d.id);
  expect(reply.decisions[0]!.events[0]!.text).toBe(note.text);
  const respond = {
    ...result,
    requestId: note.requestId,
    leaseId: reply.leaseId,
    proposal: null,
    reply: "Mobile works.",
  };
  for (let i = 0; i < 2; i++)
    expect((await post(planningResultApi, respond)).status).toBe(204);
  const replied = (await snapshot()).decisions[0]!;
  expect(replied.events.map((e) => e.kind)).toEqual(["discuss", "reply"]);
  const pending = (
    await snapshot({ ...note, requestId: id(), revision: replied.revision })
  ).decisions[0]!;
  const stale = await claim();
  await snapshot({
    action: "answer",
    requestId: id(),
    decisionId: d.id,
    revision: pending.revision,
    choice: null,
    text: "Leave it.",
  });
  expect(
    (
      await post(planningResultApi, {
        ...respond,
        requestId: stale.requestId,
        leaseId: stale.leaseId,
      })
    ).status,
  ).toBe(409);
  expect((await snapshot()).tasks).toEqual([]);
});

it("expires dead leases and rechecks goal revisions and repository bindings", async () => {
  using db = new Database(":memory:");
  const { snapshot, claim, post, create } = await fixture(db);
  const g = (await snapshot(create)).goals[0]!;
  const queue = async () =>
    snapshot({
      action: "plan",
      goalId: g.id,
      revision: g.revision,
      requestId: id(),
    });
  await queue();
  const expired = await claim();
  db.run("UPDATE planning_jobs SET lease_until=0");
  const fail = (job: PlanningClaim) =>
    post(planningResultApi, {
      requestId: job.requestId,
      leaseId: job.leaseId,
      outcome: "failed",
      error: "Try again.",
    });
  expect((await fail(expired)).status).toBe(409);
  expect((await snapshot()).planning[0]?.status).toBe("failed");
  const retry = { action: "retry", jobId: expired.requestId, requestId: id() };
  expect((await snapshot(retry)).planning).toEqual([
    {
      requestId: retry.requestId,
      status: "queued",
      goalId: g.id,
      decisionId: null,
      error: null,
    },
  ]);
  const lease = await claim();
  expect((await fail(lease)).status).toBe(204);
  await queue();
  const changed = await claim();
  db.run("UPDATE task_projects SET base_branch='release'");
  expect((await fail(changed)).status).toBe(409);
  expect((await snapshot()).planning[0]!.status).toBe("failed");
  await queue();
  const stale = await claim();
  await snapshot({
    ...goal,
    action: "updateGoal",
    goalId: g.id,
    requestId: id(),
    revision: g.revision,
    horizon: "later",
  });
  expect((await fail(stale)).status).toBe(409);
  expect((await snapshot()).planning).toEqual([]);
});

const implementation = {
  title: "Add search opt-in",
  requirementIndices: [],
  scope: "Only directly linked documents.",
  exclusions: "No changes to existing saved searches.",
  rationale: "Keep search predictable.",
  checks: ["Deduplicate shared files."],
  prerequisiteIds: [],
  releaseMode: "deploy",
  sources: ["search.ts"],
};

it("binds an implementation request to its planning turn and its exact result", async () => {
  using db = new Database(":memory:");
  const f = await fixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const queued = {
    action: "implement",
    requestId: id(),
    goalId: g.id,
    revision: g.revision,
  };
  await f.snapshot(queued);
  expect((await f.post(planningClaimApi, {}, undefined, "1")).status).toBe(204);
  const turn = await f.claim();
  expect(turn.implementation).toBe(true);
  const base = {
    requestId: turn.requestId,
    leaseId: turn.leaseId,
    commit,
    outcome: "completed",
    proposal: null,
    reply: null,
  };
  const submit = async (patch: object) =>
    (await f.post(planningResultApi, { ...base, ...patch })).status;
  expect(await submit({ reply: "OK" })).toBe(409);
  expect(await submit({ implementation, proposal })).toBe(400);
  expect(
    await submit({
      implementation: { ...implementation, complexity: "ultra" },
    }),
  ).toBe(400);
  expect(
    await submit({
      implementation: { ...implementation, requirementIndices: [0, 0] },
    }),
  ).toBe(400);
  expect(
    await submit({
      implementation: { ...implementation, requirementIndices: [1] },
    }),
  ).toBe(409);
  expect(
    await submit({
      implementation: { ...implementation, requirementIndices: undefined },
    }),
  ).toBe(400);
  expect(
    await submit({
      implementation: { ...implementation, releaseMode: "automatic" },
    }),
  ).toBe(400);
  expect(
    await submit({
      implementation: { ...implementation, prerequisiteIds: [id()] },
    }),
  ).toBe(409);
  expect(await submit({ implementation })).toBe(204);
  expect(await submit({ implementation })).toBe(204);
  expect(await submit({ proposal })).toBe(409);
  expect(
    await submit({
      implementation: { ...implementation, releaseMode: "review" },
    }),
  ).toBe(409);
  const data = await f.snapshot();
  expect(data.tasks).toEqual([]);
  expect(data.decisions).toHaveLength(1);
  const offer = data.decisions[0]!;
  expect(offer.implementation?.complexity).toBeUndefined();
  expect(offer).toMatchObject({
    id: turn.requestId,
    commit,
    implementation: {
      goalRevision: g.revision,
      repositoryUrl: turn.project.repositoryUrl,
      baseBranch: turn.project.baseBranch,
      releaseMode: "deploy",
    },
  });
  await f.snapshot({
    action: "discuss",
    requestId: id(),
    decisionId: offer.id,
    revision: offer.revision,
    text: "Would saved views change?",
  });
  expect((await f.post(planningClaimApi, {}, undefined, "1")).status).toBe(204);
  const reply = await f.claim();
  expect(reply.decisions[0]?.implementation).toEqual(offer.implementation);
  expect(reply.decisionId).toBe(offer.id);
  expect(reply.implementation).toBeUndefined();
  expect(
    await submit({
      requestId: reply.requestId,
      leaseId: reply.leaseId,
      implementation,
    }),
  ).toBe(409);
  expect(
    await submit({
      requestId: reply.requestId,
      leaseId: reply.leaseId,
      reply: "Existing views keep their filters.",
    }),
  ).toBe(204);
  expect((await f.snapshot()).tasks).toEqual([]);
});

const day = 86_400_000;
const owner = { accountId: "owner", kind: "owner" } as const;
const automaticResult = ({
  requestId,
  leaseId,
  commit,
}: AutomaticPlanningClaim) => ({
  action: "finish",
  requestId,
  leaseId,
  commit,
  proposal: null,
});

async function automaticFixture(db: Database) {
  const f = await fixture(db, true);
  const initial = await f.snapshot();
  const project = initial.projects.find((p) => p.id === f.projectId)!;
  const toggle = async (enabled: boolean) => {
    const { revision } = (await f.snapshot()).automaticPlanning![0]!;
    return f.snapshot({
      action: "setAutomaticPlanning",
      requestId: id(),
      projectId: project.id,
      revision,
      enabled,
    });
  };
  const auto = (input: object, token?: string) =>
    f.post(automaticPlanningApi, input, token, "4");
  const check = (commit?: string) => auto({ action: "check", project, commit });
  const start = (token?: string, sha = commit) =>
    auto({ action: "start", project, commit: sha }, token);
  const decode = async (response: Response) => {
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(AutomaticPlanningClaim)(
      await response.json(),
    );
  };
  const finish = (
    turn: AutomaticPlanningClaim,
    selected: AutomaticPlanningClaim["subjects"][number] | null = null,
    question = "Who can clear this blocker?",
  ) =>
    auto({
      ...automaticResult(turn),
      proposal: selected && {
        goalId: selected.goalId,
        taskId: selected.taskId,
        question,
        rationale: "Work is waiting for review.",
        options: ["Review the prerequisite", "Keep the work paused"],
        recommended: 0,
      },
    });
  const task = async (title: string, fields = {}) =>
    (
      await createTask(
        f.env.DB,
        owner,
        { id: id(), projectId: project.id, title, ...fields },
        Date.now(),
      )
    ).task!;
  const runningTask = async (title: string) => {
    const running = await task(title, { assignee: "oru" });
    const actor = { accountId: "owner", kind: "oru" } as const;
    const runId = id();
    const result = await claimTaskRunWithApproval(
      f.env.DB,
      actor,
      {
        taskId: running.id,
        revision: running.revision,
        runId,
        projectId: project.id,
        source: "assignment",
      },
      Date.now(),
    );
    expect(result.revision).toBeTruthy();
    const report = (update: TaskRunUpdate, now = Date.now()) =>
      updateTaskRun(f.env.DB, actor, running.id, runId, update, now);
    return { task: running, report };
  };
  const edit = async (taskId: string, fields: object) => {
    const task = (await getTask(f.env.DB, "owner", taskId))!;
    const result = await updateTask(
      f.env.DB,
      "owner",
      taskId,
      { ...task, ...fields },
      Date.now(),
    );
    expect(result.status).toBe("updated");
  };
  const question = async (goalId: string) => {
    const requestId = id();
    const state = await f.snapshot({
      ...proposal,
      action: "propose",
      requestId,
      goalId,
    });
    return state.decisions.find((d) => d.id === requestId)!;
  };
  const manual = async (g: { id: string; revision: string }) => {
    await f.snapshot(requestWork(g));
    const { requestId, leaseId } = await f.claim();
    expect(
      (
        await f.post(planningResultApi, {
          requestId,
          leaseId,
          outcome: "completed",
          commit,
          proposal,
          reply: null,
        })
      ).status,
    ).toBe(204);
    return (await f.snapshot()).decisions.find((d) => d.id === requestId)!;
  };
  return {
    ...f,
    initial,
    project,
    toggle,
    auto,
    check,
    start,
    decode,
    finish,
    task,
    runningTask,
    edit,
    question,
    manual,
  };
}

const draftAnswer = (d: { id: string; revision: string }) => ({
  action: "answer",
  requestId: id(),
  decisionId: d.id,
  revision: d.revision,
  choice: 0,
  text: "Check the current behavior first.",
  draftTask: true,
});

for (const held of [false, true]) {
  it(`opens one production review after a ${held ? "held release" : "staging deployment"} without queuing more work`, async () => {
    using db = new Database(":memory:");
    const f = await automaticFixture(db);
    const g = (await f.snapshot(f.create)).goals[0]!;
    await f.toggle(true);
    const change = "Drop the unused search index.";
    const a = await createAttempt(
      f,
      g.id,
      "deploy",
      [],
      held ? undefined : change,
    );
    if (!held)
      expect(
        (await getTask(f.env.DB, "owner", a.task.id))?.description,
      ).toContain(change);
    await a.report({ phase: "deployment" });
    const result = held
      ? ({
          phase: "finished",
          outcome: "deployment-failed",
          delivery: {
            candidateCommit: commit,
            confirmedFailure: true,
            approvalRequired: true,
          },
        } as const)
      : ({
          phase: "finished",
          outcome: "deployed",
          delivery: { resultCommit: commit },
        } as const);
    await a.report(result);
    await a.report(result);
    const snapshot = await f.snapshot();
    const reviews = snapshot.decisions.filter((d) => d.productionReview);
    expect(reviews).toMatchObject([
      { productionReview: a.decision.id, status: "open", goalId: g.id, commit },
    ]);
    expect(reviews[0]!.rationale).toContain(held ? "held before" : change);
    expect((await f.start()).status).toBe(204);
    const saved = await f.snapshot(draftAnswer(reviews[0]!));
    expect(saved.planning).toHaveLength(0);
    expect(saved.tasks).toHaveLength(1);
    expect(saved.decisions.find((d) => d.productionReview)?.status).toBe(
      "answered",
    );
  });
}

it("does not prompt for a failed preparation, ordinary delivery or parked goal", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const change = "Remove the old table.";
  const failed = await createAttempt(f, g.id, "deploy", [], change);
  await failed.report({ phase: "deployment" });
  await failed.report({
    phase: "finished",
    outcome: "deployment-failed",
    delivery: { confirmedFailure: true },
  });
  const ordinary = await createAttempt(f, g.id, "deploy");
  await ordinary.report({ phase: "deployment" });
  await ordinary.report({ phase: "finished", outcome: "deployed" });
  const parked = await createAttempt(f, g.id, "deploy", [], change);
  await parked.report({ phase: "deployment" });
  db.run(
    "UPDATE planning_goals SET fields=json_set(fields,'$.state','achieved')",
  );
  await parked.report({
    phase: "finished",
    outcome: "deployed",
    delivery: { resultCommit: commit },
  });
  expect(
    (await f.snapshot()).decisions.filter((d) => d.productionReview),
  ).toHaveLength(0);
});

it("saves a direction and requests one reviewable draft atomically across retries", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
  const answer = draftAnswer((await f.snapshot()).decisions[0]!);
  db.run(`CREATE TRIGGER reject_draft BEFORE INSERT ON planning_jobs
    BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END`);
  expect((await f.browser(answer)).status).toBe(503);
  db.run("DROP TRIGGER reject_draft");
  expect((await f.snapshot()).decisions).toMatchObject([
    { status: "open", events: [] },
  ]);
  await Promise.all([f.snapshot(answer), f.snapshot(answer)]);
  expect((await f.browser({ ...answer, requestId: id() })).status).toBe(409);
  const saved = await f.snapshot();
  expect(saved.planning).toMatchObject([
    { goalId: g.id, decisionId: null, implementation: true, status: "queued" },
  ]);
  expect((await f.post(planningClaimApi, {}, undefined, "1")).status).toBe(204);
  const draft = await f.claim();
  expect(draft).toMatchObject({
    implementation: true,
    decisionId: null,
    decisions: [
      {
        id: answer.decisionId,
        status: "answered",
        events: [{ kind: "answer", choice: answer.choice, text: answer.text }],
      },
    ],
  });
  const result = draftResult(draft);
  for (let i = 0; i < 2; i++)
    expect((await f.post(planningResultApi, result)).status).toBe(204);
  const replay = await f.snapshot(answer);
  expect(replay.planning).toEqual([]);
  expect(replay.decisions.filter((d) => d.implementation)).toMatchObject([
    {
      status: "open",
      implementation: {
        directions: [
          { id: answer.decisionId, revision: saved.decisions[0]!.revision },
        ],
        goalRevision: g.revision,
      },
    },
  ]);
  expect(replay.tasks).toEqual([]);
  expect(db.query("SELECT * FROM task_approvals").all()).toEqual([]);
  expect(
    db.query("SELECT request_id FROM automatic_planning_turns").all(),
  ).toHaveLength(1);
});

it("requires an enabled pilot and explicit draft request without displacing a manual question", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const ask = async () => draftAnswer(await f.question(g.id));
  await f.toggle(true);
  for (const action of ["defer", "decline"]) {
    const { requestId, decisionId, revision } = await ask();
    const state = await f.snapshot({ action, requestId, decisionId, revision });
    expect(state.planning).toEqual([]);
  }
  for (const draftTask of [undefined, false]) {
    const state = await f.snapshot({ ...(await ask()), draftTask });
    expect(state.planning).toEqual([]);
  }
  const other = id();
  await f.snapshot({ ...f.create, projectId: f.other, requestId: other });
  const elsewhere = await f.snapshot(draftAnswer(await f.question(other)));
  expect(elsewhere.planning).toEqual([]);
  await f.toggle(false);
  const paused = await f.snapshot(await ask());
  expect(paused.planning).toEqual([]);
  await f.toggle(true);
  const requestId = id();
  await f.snapshot({
    action: "plan",
    requestId,
    goalId: g.id,
    revision: g.revision,
  });
  const answer = await ask();
  const saved = await f.snapshot(answer);
  expect(saved.decisions.find((d) => d.id === answer.decisionId)?.status).toBe(
    "answered",
  );
  expect(saved.planning).toMatchObject([{ requestId, status: "queued" }]);
  expect((await f.claim()).implementation).toBeUndefined();
});

it("retries a failed draft once without repeating the answer", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  await f.snapshot(f.create);
  await f.toggle(true);
  const answer = draftAnswer(await f.question(f.create.requestId));
  await f.snapshot(answer);
  expect((await f.check()).status).toBe(204);
  const { requestId, leaseId } = await f.claim();
  expect((await f.start()).status).toBe(204);
  const failed = await f.post(planningResultApi, {
    requestId,
    leaseId,
    outcome: "failed",
    error: "Try again.",
  });
  expect(failed.status).toBe(204);
  expect((await f.check()).status).toBe(200);
  expect((await f.snapshot(answer)).planning).toMatchObject([
    { status: "failed", requestId, implementation: true },
  ]);
  const retry = { action: "retry", jobId: requestId, requestId: id() };
  await Promise.all([f.snapshot(retry), f.snapshot(retry)]);
  const turn = await f.claim();
  expect(turn).toMatchObject({
    requestId: retry.requestId,
    implementation: true,
    decisions: [{ events: [{ kind: "answer" }] }],
  });
  expect((await f.post(planningResultApi, draftResult(turn))).status).toBe(204);
  expect((await f.snapshot(retry)).planning).toEqual([]);
});

it("keeps an explicit queued draft when saving direction without a follow-up", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const requestId = id();
  await f.snapshot({
    action: "implement",
    requestId,
    goalId: g.id,
    revision: g.revision,
  });
  const answer = { ...draftAnswer(await f.question(g.id)), draftTask: false };
  await f.snapshot(answer);
  expect((await f.toggle(false)).planning).toMatchObject([
    { requestId, status: "queued" },
  ]);
  expect(await f.claim()).toMatchObject({
    requestId,
    implementation: true,
    decisions: [{ id: answer.decisionId, status: "answered" }],
  });
});

it("replaces obsolete drafts on another answer and revokes them on reconsideration", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const first = draftAnswer(await f.question(g.id));
  const saved = (await f.snapshot(first)).decisions[0]!;
  const stale = await f.claim();
  await f.snapshot(draftAnswer(await f.question(g.id)));
  expect((await f.post(planningResultApi, draftResult(stale))).status).toBe(
    409,
  );
  const replacement = await f.claim();
  expect(
    replacement.decisions.filter((d) => d.status === "answered"),
  ).toHaveLength(2);
  expect((await f.snapshot(first)).planning).toMatchObject([
    { requestId: replacement.requestId, status: "active" },
  ]);
  const reopened = await f.snapshot({
    action: "reconsider",
    requestId: id(),
    decisionId: saved.id,
    revision: saved.revision,
  });
  expect(reopened.planning).toEqual([]);
  expect(
    (await f.post(planningResultApi, draftResult(replacement))).status,
  ).toBe(409);
});

it("cancels active and queued answer drafts on pause without resurrecting them on resume", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  await f.snapshot(f.create);
  const { goals } = await f.snapshot({
    ...f.create,
    requestId: id(),
    title: "Navigation",
  });
  await f.toggle(true);
  for (const g of goals) await f.snapshot(draftAnswer(await f.question(g.id)));
  const active = await f.claim();
  expect((await f.snapshot()).planning).toHaveLength(2);
  expect((await f.toggle(false)).planning).toEqual([]);
  await f.toggle(true);
  expect((await f.post(planningResultApi, draftResult(active))).status).toBe(
    409,
  );
  expect((await f.post(planningClaimApi, {})).status).toBe(204);
});

const automaticDraft = (turn: AutomaticPlanningClaim) => ({
  ...automaticResult(turn),
  implementation: {
    ...implementation,
    goalId: turn.subjects[0]!.goalId,
    taskId: null,
  },
});

it("offers one automatic task against the exact inputs and waits for owner approval", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const prerequisite = await f.task("Expose links in search");
  const original = (await f.snapshot(f.create)).goals[0]!;
  const requirements = [...goal.requirements, "Make linked files opt-in"];
  const g = (
    await f.snapshot({ ...editState(original, "active"), requirements })
  ).goals[0]!;
  for (let i = 0; i < 5; i++)
    await f.snapshot({
      ...draftAnswer(await f.question(g.id)),
      draftTask: false,
    });
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(turn.directions).toHaveLength(4);
  expect(turn.subjects[0]?.canDraft).toBe(true);
  const result = automaticDraft(turn);
  const draft = {
    ...result.implementation,
    complexity: "exceptional",
    prerequisiteIds: [prerequisite.id],
    requirementIndices: [1],
  };
  const save = async (patch: object) =>
    (await f.auto({ ...result, implementation: draft, ...patch })).status;
  expect(await save({ proposal: pauseQuestion(g.id) })).toBe(400);
  for (const invalid of [
    { goalId: id() },
    { requirementIndices: [2] },
    { prerequisiteIds: [id()] },
  ])
    expect(await save({ implementation: { ...draft, ...invalid } })).toBe(409);
  expect(await Promise.all([save({}), save({})])).toEqual([204, 204]);
  expect(
    await save({ implementation: { ...draft, complexity: "routine" } }),
  ).toBe(409);
  expect(
    await save({ implementation: { ...draft, releaseMode: "review" } }),
  ).toBe(409);
  expect((await f.finish(turn)).status).toBe(409);
  const state = await f.snapshot();
  expect(state.tasks.map((t) => t.id)).toEqual([prerequisite.id]);
  expect(db.query("SELECT * FROM task_approvals").all()).toEqual([]);
  const offers = state.decisions.filter((d) => d.status === "open");
  expect(offers).toHaveLength(1);
  const offer = offers[0]!;
  expect(offer).toMatchObject({ id: turn.requestId, commit, goalId: g.id });
  expect(offer.implementation).toMatchObject({
    complexity: "exceptional",
    goalRevision: g.revision,
    repositoryUrl: f.project.repositoryUrl,
    baseBranch: f.project.baseBranch,
    releaseMode: "deploy",
    reviewedRequirements: [g.requirementVersions![1]],
    prerequisites: [{ id: prerequisite.id, revision: prerequisite.revision }],
  });
  expect(offer.implementation!.directions).toHaveLength(5);
  // A tab left open before the automatic offer still has the same revision.
  expect((await f.browser(requestWork(g))).status).toBe(409);
  expect((await f.snapshot()).planning).toEqual([]);
  const approved = await f.snapshot({
    action: "approve",
    requestId: id(),
    decisionId: turn.requestId,
    revision: offer.revision,
  });
  expect(approved.tasks).toHaveLength(2);
  expect(approved.tasks.find((t) => t.id !== prerequisite.id)).toMatchObject({
    title: draft.title,
    hold: "prerequisites",
  });
});

it("drops an automatic draft when the owner already requested next steps", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const result = automaticDraft(await f.decode(await f.start()));
  await f.snapshot(requestWork(g));
  expect((await f.auto(result)).status).toBe(409);
  expect(
    (await f.post(planningResultApi, draftResult(await f.claim()))).status,
  ).toBe(204);
  expect((await f.auto(result)).status).toBe(409);
  expect((await f.snapshot()).decisions).toHaveLength(1);
});

it("records an automatic stop on the goal without changing its status or opening a decision", async () => {
  for (const reason of ["blocked", "satisfied"]) {
    using db = new Database(":memory:");
    const f = await automaticFixture(db);
    const g = (await f.snapshot(f.create)).goals[0]!;
    await f.toggle(true);
    const turn = await f.decode(await f.start());
    const summary =
      reason === "blocked"
        ? "Waiting on access."
        : "All files are listed once.";
    const noTask = { goalId: g.id, taskId: null, reason, summary };
    const result = { ...automaticResult(turn), noTask };
    for (let i = 0; i < 2; i++) expect((await f.auto(result)).status).toBe(204);
    expect(
      (await f.auto({ ...result, noTask: { ...noTask, summary: "Changed." } }))
        .status,
    ).toBe(409);
    expect((await f.finish(turn)).status).toBe(409);
    const state = await f.snapshot();
    expect(state.goals).toEqual([
      { ...g, planningNote: { commit, reason, summary } },
    ]);
    expect(state).toMatchObject({ planning: [], decisions: [], tasks: [] });
    await f.snapshot(requestWork(g));
    expect((await f.claim()).goal.id).toBe(g.id);
  }
});

it("reserves one automatic turn and Decision across runners, with the blocker and project evidence", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const prerequisite = await f.task("Review the design");
  const { task, report } = await f.runningTask("Finish search");
  const failed = await report({
    phase: "finished",
    outcome: "setup-failed",
    summary: "Review failed",
  });
  expect(failed.status).toBe("updated");
  await f.edit(task.id, { status: "not-started" });
  await setTaskDependency(f.env.DB, "owner", task.id, prerequisite.id, true);
  const blocker = (await f.snapshot({ ...f.create, taskIds: [task.id] }))
    .goals[0]!;
  await f.snapshot({
    ...f.create,
    requestId: id(),
    title: "Improve navigation",
  });
  const saved = (
    await f.snapshot({
      ...proposal,
      action: "propose",
      requestId: id(),
      goalId: blocker.id,
    })
  ).decisions[0]!;
  await f.snapshot({
    action: "answer",
    requestId: id(),
    decisionId: saved.id,
    revision: saved.revision,
    choice: 0,
    text: "Keep direct links",
  });
  expect(f.initial.automaticPlanning).toEqual([
    { projectId: f.project.id, enabled: false, revision: null },
  ]);
  expect((await f.check()).status).toBe(204);
  expect((await f.start()).status).toBe(204);
  await f.toggle(true);
  expect((await f.check()).status).toBe(200);
  // A pre-upgrade runner cannot evaluate spare capacity.
  for (const body of [
    { action: "check", project: f.project },
    { action: "start", project: f.project, commit },
  ])
    expect((await f.post(automaticPlanningApi, body)).status).toBe(204);
  const racingToken = f.issue();
  const claims = await Promise.all([f.start(), f.start(racingToken)]);
  expect(claims.map((response) => response.status).sort()).toEqual([200, 204]);
  // Complete with the token that owns the lease, even if the other runner won.
  const claimResponse = claims[0]!;
  const claim = await f.decode(
    claimResponse.status === 200 ? claimResponse : claims[1]!,
  );
  const [subject] = claim.subjects;
  expect(claim.subjects).toMatchObject([
    {
      goalId: blocker.id,
      taskId: task.id,
      review: { kind: "blocker", taskId: task.id },
    },
  ]);
  expect(claim.goals.map((g) => g.title)).toEqual(
    expect.arrayContaining(["Find project files", "Improve navigation"]),
  );
  expect(claim.directions).toMatchObject([
    { id: saved.id, note: "Keep direct links" },
  ]);
  expect(claim.tasks.find((item) => item.id === task.id)).toMatchObject({
    hold: "prerequisites",
    prerequisites: [{ id: prerequisite.id, status: "not-started" }],
    latestRun: { outcome: "setup-failed", summary: "Review failed" },
  });
  const publish = {
    action: "finish",
    requestId: claim.requestId,
    leaseId: claim.leaseId,
    commit,
    proposal: {
      goalId: subject!.goalId,
      taskId: subject!.taskId,
      question: "Review the prerequisite now?",
      rationale:
        "The search task failed checks and cannot run until the design is reviewed.",
      options: ["Review now", "Wait"],
      recommended: 0,
    },
  };
  expect(
    (
      await f.auto(
        publish,
        claimResponse.status === 200 ? undefined : racingToken,
      )
    ).status,
  ).toBe(204);
  expect(
    (
      await f.auto(
        publish,
        claimResponse.status === 200 ? undefined : racingToken,
      )
    ).status,
  ).toBe(204);
  const state = await f.snapshot();
  expect(state.decisions.filter((d) => d.status === "open")).toMatchObject([
    {
      id: claim.requestId,
      goalId: blocker.id,
      sources: expect.arrayContaining([
        "Task · Finish search",
        `Published base · ${commit}`,
      ]),
    },
  ]);
  const decision = state.decisions.find((d) => d.id === claim.requestId)!;
  const action = {
    requestId: id(),
    decisionId: decision.id,
    revision: decision.revision,
  };
  expect((await f.browser({ ...action, action: "approve" })).status).toBe(409);
  await f.snapshot({
    ...action,
    requestId: id(),
    action: "answer",
    choice: 0,
    text: "",
  });
  expect((await f.snapshot()).tasks).toHaveLength(2);
  expect(db.query("SELECT task_id FROM task_approvals").all()).toHaveLength(0);
  // The owner's answer is new evidence. Race the same runners again today.
  const next = await Promise.all([f.start(), f.start(racingToken)]);
  expect(next.map((response) => response.status).sort()).toEqual([200, 204]);
});

it("plans alongside active work, ignores progress updates and notices an expired task lease", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const { task, report } = await f.runningTask("Running checks");
  await f.snapshot({ ...f.create, taskIds: [task.id] });
  await f.toggle(true);
  expect((await f.check()).status).toBe(200);
  const turn = await f.decode(await f.start());
  expect(turn.tasks.find((t) => t.id === task.id)?.status).toBe("in-progress");
  const now = Date.now();
  expect(
    (await report({ phase: "heartbeat", activePhase: "setup" }, now + 20_000))
      .lease,
  ).toBeDefined();
  expect(
    (
      await report(
        { phase: "implementation", summary: "Work in progress" },
        now + 21_000,
      )
    ).status,
  ).toBe("updated");
  expect((await f.finish(turn)).status).toBe(204);
  const renewal = await report(
    { phase: "heartbeat", activePhase: "implementation" },
    now + 40_000,
  );
  expect((await f.start()).status).toBe(204);
  const clock = vi.spyOn(Date, "now").mockReturnValue(renewal.lease!.expiresAt);
  try {
    const expired = await f.decode(await f.start());
    expect(expired.subjects[0]?.review).toMatchObject({
      kind: "blocker",
      taskId: task.id,
      detail: expect.stringContaining("lease expired"),
    });
  } finally {
    clock.mockRestore();
  }
});

it("leaves a slot for planning only while active and ready work total less than four", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  await f.snapshot(f.create);
  await f.toggle(true);
  for (let i = 0; i < 3; i++) await f.runningTask("Task " + i);
  expect((await f.check()).status).toBe(200);
  const ready = await f.task("Next task", { assignee: "oru" });
  expect((await f.check()).status).toBe(204);
  expect((await f.start()).status).toBe(204);
  await f.edit(ready.id, { status: "completed" });
  expect((await f.start()).status).toBe(200);
});

it("counts both queue sources, skips stale approvals and drops a result when a second task becomes ready", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const { approve } = await proposeImplementation(f, g);
  const approved = (await f.snapshot(approve)).tasks[0]!;
  const tag = (await createTag(f.env.DB, "owner", "Ready"))!.tag.id;
  const tagged = await f.task("Ready by tag", { tagIds: [tag] });
  const assigned = await f.task("Ready by assignment", { assignee: "oru" });
  await f.toggle(true);
  expect((await f.start()).status).toBe(204);
  await f.edit(approved.id, { title: "Changed since approval" });
  expect((await f.start()).status).toBe(204);
  await f.edit(tagged.id, { tagIds: [] });
  expect((await f.check()).status).toBe(200);
  const gate = await f.task("Finish the prerequisite");
  await setTaskDependency(f.env.DB, "owner", assigned.id, gate.id, true);
  await f.edit(tagged.id, { tagIds: [tag] });
  const claim = await f.decode(await f.start());
  expect(claim.tasks.find((task) => task.id === approved.id)?.hold).toBe(
    "approval",
  );
  await f.edit(gate.id, { status: "completed" });
  expect((await f.finish(claim, claim.subjects[0])).status).toBe(409);
  expect((await f.snapshot()).decisions.map((d) => d.id)).not.toContain(
    claim.requestId,
  );
  expect((await f.start()).status).toBe(204);
  await f.edit(tagged.id, { tagIds: [] });
  expect((await f.start()).status).toBe(200);
  expect((await f.finish(claim, claim.subjects[0])).status).toBe(409);
});

it("keeps deferred Decisions outstanding and suppresses declined subjects across unrelated changes", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    const g = (await f.snapshot(f.create)).goals[0]!;
    const unrelated = await f.task("Unrelated work");
    await f.toggle(true);
    const first = await f.decode(await f.start());
    expect((await f.finish(first, first.subjects[0])).status).toBe(204);
    const decision = (await f.snapshot()).decisions[0]!;
    const deferred = (
      await f.snapshot({
        action: "defer",
        requestId: id(),
        decisionId: decision.id,
        revision: decision.revision,
      })
    ).decisions[0]!;
    clock.mockReturnValue(now + day + 60_000);
    expect((await f.check()).status).toBe(204);
    const declined = (
      await f.snapshot({
        action: "decline",
        requestId: id(),
        decisionId: deferred.id,
        revision: deferred.revision,
      })
    ).decisions[0]!;
    expect(
      (await f.finish(first, first.subjects[0], "Reword the same idea?"))
        .status,
    ).toBe(409);
    expect((await f.start()).status).toBe(204);
    await f.edit(unrelated.id, { title: "Unrelated edit" });
    const newBase = "b".repeat(40);
    expect((await f.start(undefined, newBase)).status).toBe(204);
    await f.snapshot({
      ...goal,
      brief: "A stakeholder needs a decision on direct project links.",
      action: "updateGoal",
      requestId: id(),
      goalId: g.id,
      revision: g.revision,
    });
    const next = await f.decode(await f.start(undefined, newBase));
    expect(next.subjects).toEqual(first.subjects);
    expect((await f.finish(next, next.subjects[0])).status).toBe(204);
    expect(
      (
        await f.browser({
          action: "reconsider",
          requestId: id(),
          decisionId: declined.id,
          revision: declined.revision,
        })
      ).status,
    ).toBe(409);
    expect((await f.snapshot()).decisions.map((d) => d.status).sort()).toEqual([
      "declined",
      "open",
    ]);
  } finally {
    clock.mockRestore();
  }
});

it("pauses automatic planning without blocking manual planning", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const paused = await f.decode(await f.start());
  await f.toggle(false);
  expect((await f.finish(paused, paused.subjects[0])).status).toBe(409);
  expect((await f.start()).status).toBe(204);
  const pending = await f.manual(g);
  await f.toggle(true);
  expect((await f.finish(paused, paused.subjects[0])).status).toBe(409);
  expect((await f.start()).status).toBe(204);
  await f.snapshot({ ...draftAnswer(pending), draftTask: false });
  const resumed = await f.decode(await f.start());
  expect(resumed.directions).toMatchObject([{ id: pending.id }]);
  expect((await f.snapshot()).decisions.map((d) => d.id)).toEqual([pending.id]);
});

it("replans after new evidence or a new commit but never repeats a quiet turn", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const first = await f.decode(await f.start());
  // An older runner can finish a lease during an upgrade.
  expect(
    (await f.post(automaticPlanningApi, automaticResult(first))).status,
  ).toBe(204);
  expect((await f.finish(first)).status).toBe(204);
  expect((await f.check(commit)).status).toBe(204);
  expect((await f.start()).status).toBe(204);
  const sha = "b".repeat(40);
  expect((await f.check(sha)).status).toBe(200);
  const changed = await f.decode(await f.start(undefined, sha));
  expect((await f.finish(changed)).status).toBe(204);
  expect((await f.check(sha)).status).toBe(204);
  expect((await f.start(undefined, sha)).status).toBe(204);
  await f.snapshot({
    ...editState(g, "active"),
    brief: "Include all attachments.",
  });
  expect((await f.check(sha)).status).toBe(200);
  const fresh = await f.decode(await f.start(undefined, sha));
  expect(fresh.goals[0]?.brief).toBe("Include all attachments.");
  expect((await f.finish(fresh)).status).toBe(204);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + day);
  try {
    expect((await f.start(undefined, sha)).status).toBe(204);
  } finally {
    clock.mockRestore();
  }
});

it("reclaims an abandoned planning lease and rejects its late result", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  await f.snapshot(f.create);
  await f.toggle(true);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const lost = await f.decode(await f.start());
    clock.mockReturnValue(now + planningLeaseMs - 1);
    expect((await f.start()).status).toBe(204);
    clock.mockReturnValue(now + planningLeaseMs);
    const next = await f.decode(await f.start());
    // A finish admitted just before expiry can reach the database after
    // the new claim, still carrying its original timestamp.
    clock.mockReturnValue(now + planningLeaseMs - 1);
    expect((await f.finish(lost, lost.subjects[0])).status).toBe(409);
    clock.mockReturnValue(now + planningLeaseMs);
    expect((await f.finish(next)).status).toBe(204);
    expect((await f.snapshot()).decisions).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

it("backs off failed turns and stops after three failed or expired attempts on the same inputs", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  await f.snapshot(f.create);
  await f.toggle(true);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const cooldown = 5 * 60_000;
  try {
    for (let i = 0; i < 2; i++) {
      const { requestId, leaseId } = await f.decode(await f.start());
      const failure = { action: "failed", requestId, leaseId };
      expect((await f.auto(failure)).status).toBe(204);
      expect((await f.auto(failure)).status).toBe(204);
      const retryAt = now + (i + 1) * cooldown;
      clock.mockReturnValue(retryAt - 1);
      expect((await f.start()).status).toBe(204);
      clock.mockReturnValue(retryAt);
    }
    await f.decode(await f.start());
    clock.mockReturnValue(now + 2 * cooldown + planningLeaseMs);
    expect((await f.start()).status).toBe(204);
    expect((await f.start(undefined, "b".repeat(40))).status).toBe(200);
  } finally {
    clock.mockRestore();
  }
});

it("compares drafts with all saved answers and respects a deferral or current replacement", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  for (let i = 0; i < 5; i++) {
    await f.snapshot({
      ...draftAnswer(await f.question(g.id)),
      draftTask: false,
    });
  }
  const { offer } = await proposeImplementation(f, g);
  expect(offer.implementation?.directions).toHaveLength(5);
  await f.toggle(true);
  expect((await f.start()).status).toBe(204);
  await f.snapshot({
    ...draftAnswer(await f.question(g.id)),
    draftTask: false,
  });
  const deferred = (
    await f.snapshot({
      action: "defer",
      requestId: id(),
      decisionId: offer.id,
      revision: offer.revision,
    })
  ).decisions.find((d) => d.id === offer.id)!;
  expect((await f.start()).status).toBe(204);
  const clock = vi.spyOn(Date, "now").mockReturnValue(deferred.deferredUntil!);
  try {
    const turn = await f.decode(await f.start());
    expect(turn.directions).toHaveLength(4);
    expect(turn.subjects).toMatchObject([
      {
        goalId: g.id,
        taskId: null,
        review: {
          kind: "stale",
          decisionId: offer.id,
          detail: expect.stringContaining("saved direction changed"),
        },
      },
    ]);
    // A replacement can land after the read-only turn starts.
    await proposeImplementation(f, g);
    expect((await f.finish(turn, turn.subjects[0])).status).toBe(409);
    clock.mockReturnValue(deferred.deferredUntil! + day);
    expect((await f.start()).status).toBe(204);
    expect((await f.snapshot()).tasks).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

it("prioritizes the stale proposal and cites its real title without changing it", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const prereq = await f.task("Verify the search index");
  const { offer } = await proposeImplementation(f, g, [prereq.id]);
  await f.edit(prereq.id, { title: "Review schema" });
  await f.snapshot({ ...f.create, requestId: id(), title: "Other goal" });
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(turn.subjects).toMatchObject([
    {
      goalId: g.id,
      taskId: null,
      review: {
        kind: "stale",
        detail: expect.stringContaining("prerequisite changed"),
      },
    },
  ]);
  expect((await f.auto(automaticDraft(turn))).status).toBe(409);
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
  const state = await f.snapshot();
  expect(state.decisions.find((d) => d.id === offer.id)).toEqual(offer);
  expect(
    state.decisions.find((d) => d.id === turn.requestId)?.sources,
  ).toContain("Stale proposal · Include project files");
  expect(state.tasks.map((t) => t.id)).toEqual([prereq.id]);
});

it("compares archived delivery against restored requirements beyond the sampled goal and drops changed proof", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const requirements = Array.from(
    { length: 10 },
    (_, i) => "Search requirement " + (i + 1),
  );
  const g = (await f.snapshot({ ...f.create, requirements })).goals[0]!;
  const { decision, task, report } = await createAttempt(f, g.id, "review");
  expect(
    (
      await report({
        phase: "finished",
        outcome: "published",
        reviewUrl: "https://example.test/branch",
        delivery: {
          summary: "Deduplicated links",
          checks: [{ name: "Project search", result: "passed" }],
          candidateCommit: commit,
          resultCommit: commit,
        },
      })
    ).status,
  ).toBe("updated");
  let current = (await f.snapshot()).goals[0]!;
  for (const lines of [requirements.slice(0, 9), requirements]) {
    current = (
      await f.snapshot({
        ...goal,
        action: "updateGoal",
        goalId: g.id,
        revision: current.revision,
        requestId: id(),
        requirements: lines,
        taskIds: [],
      })
    ).goals[0]!;
  }
  await f.snapshot({ ...f.create, requestId: id(), title: "Elsewhere" });
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(
    turn.goals.find((goal) => goal.id === g.id)?.requirements,
  ).toHaveLength(8);
  expect(turn.inspectionTargets).toEqual([
    { goalId: g.id, ...current.requirementVersions![9] },
  ]);
  expect(turn.subjects).toMatchObject([
    {
      goalId: g.id,
      taskId: null,
      review: { kind: "evidence", decisionId: decision.id, taskId: task.id },
    },
  ]);
  const detail = turn.subjects[0]!.review!.detail;
  for (const text of [
    "Search requirement 10",
    "1 requirement.",
    "Deduplicated links",
    "branch-review",
    "Project search",
    commit,
  ])
    expect(detail).toContain(text);
  expect(detail).not.toContain("Search requirement 9");
  db.run(
    "UPDATE decision_delivery_attempts SET evidence = json_set(evidence, '$.unresolvedRisks', json_array('Mobile untested')) WHERE decision_id = ?",
    [decision.id],
  );
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(409);
  expect((await f.auto(inspectionResult(turn))).status).toBe(409);
  const state = await f.snapshot();
  expect(state.decisions).toHaveLength(1);
  expect(
    state.goals.find((item) => item.id === g.id)?.inspections ?? [],
  ).toEqual([]);
});

it("keeps repeated claim diagnostics out of the prompt and decline key", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const { approve } = await proposeImplementation(f, g);
  const task = (await f.snapshot(approve)).tasks[0]!;
  const now = Date.now();
  const fail = (reference: string) =>
    recordClaimFailure(
      f.env.DB,
      { kind: "oru", accountId: "owner" },
      {
        projectId: g.projectId,
        taskId: task.id,
        revision: task.revision!,
        source: "assignment",
        runId: id(),
      },
      { kind: "depth", reference },
      Date.now(),
    );
  const reference = id();
  await fail(reference);
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(turn.subjects).toMatchObject([
    {
      goalId: g.id,
      taskId: task.id,
      review: {
        kind: "blocker",
        detail: expect.stringContaining("depth limit"),
      },
    },
  ]);
  expect(JSON.stringify(turn)).not.toContain(reference);
  await fail(id());
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
  const d = (await f.snapshot()).decisions.find(
    (d) => d.id === turn.requestId,
  )!;
  await f.snapshot({
    action: "decline",
    requestId: id(),
    decisionId: d.id,
    revision: d.revision,
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + day);
  try {
    await fail(id());
    expect((await f.start(undefined, "b".repeat(40))).status).toBe(204);
  } finally {
    clock.mockRestore();
  }
});

it("keeps an unconfirmed release visible after another task ships, even when unlinked", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  const first = await createAttempt(f, g.id, "review");
  expect(
    (
      await first.report({
        phase: "finished",
        outcome: "publish-failed",
        reason: "No release confirmation.",
        delivery: { candidateCommit: commit },
      })
    ).status,
  ).toBe("updated");
  const later = await createAttempt(f, g.id, "review");
  expect(
    (
      await later.report({
        phase: "finished",
        outcome: "published",
        reviewUrl: "https://example.test/branch",
        delivery: { candidateCommit: commit, resultCommit: commit },
      })
    ).status,
  ).toBe("updated");
  const current = (await f.snapshot()).goals[0]!;
  await f.snapshot({
    ...goal,
    action: "updateGoal",
    goalId: g.id,
    revision: current.revision,
    requestId: id(),
    taskIds: [],
  });
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(turn.subjects).toMatchObject([
    {
      goalId: g.id,
      taskId: null,
      review: {
        kind: "evidence",
        decisionId: first.decision.id,
        detail: expect.stringContaining("release is unconfirmed"),
      },
    },
  ]);
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
});

it("can still ask about a stale draft after a separate blocker on that goal is declined", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const task = await f.task("Run checks");
  const required = await f.task("Approve fixtures");
  await setTaskDependency(f.env.DB, "owner", task.id, required.id, true);
  const g = (await f.snapshot({ ...f.create, taskIds: [task.id] })).goals[0]!;
  const { offer } = await proposeImplementation(f, g, [required.id]);
  await f.edit(required.id, { title: "Select approved fixtures" });
  await f.toggle(true);
  const turn = await f.decode(await f.start());
  expect(turn.subjects).toMatchObject([
    { goalId: g.id, taskId: task.id, review: { kind: "blocker" } },
  ]);
  expect((await f.finish(turn, turn.subjects[0])).status).toBe(204);
  const d = (await f.snapshot()).decisions.find(
    (d) => d.id === turn.requestId,
  )!;
  await f.snapshot({
    action: "decline",
    requestId: id(),
    decisionId: d.id,
    revision: d.revision,
  });
  const next = await f.decode(await f.start());
  expect(next.subjects).toMatchObject([
    {
      goalId: g.id,
      taskId: null,
      review: { kind: "stale", decisionId: offer.id },
    },
  ]);
  expect((await f.finish(next, next.subjects[0])).status).toBe(204);
});

const supported = {
  status: "supported",
  summary:
    "Search groups matches by file ID and the shared file test asserts one result.",
  code: { path: "apps/web/src/search.ts", line: 12 },
  test: { path: "apps/web/src/search.test.ts", line: 40 },
};

function inspectionResult(turn: AutomaticPlanningClaim) {
  return {
    ...automaticResult(turn),
    inspections: [{ target: 0, ...supported }],
  };
}

async function inspectionFixture(
  db: Database,
  requirements = goal.requirements,
) {
  const f = await automaticFixture(db);
  const g = (await f.snapshot({ ...f.create, requirements })).goals[0]!;
  const { approve } = await proposeImplementation(f, g);
  const saved = await f.snapshot(approve);
  // A task marked complete before any delivery receipt was recorded.
  await f.edit(saved.tasks[0]!.id, { status: "completed" });
  await f.toggle(true);
  return f;
}

it("records a scoped inspection once without creating a question or manufacturing a delivery", async () => {
  using db = new Database(":memory:");
  const f = await inspectionFixture(db);
  const goalId = f.create.requestId;
  const before = await f.snapshot({
    ...f.create,
    requestId: id(),
    projectId: f.other,
  });
  const turn = await f.decode(await f.start());
  const text = goal.requirements[0]!;
  expect(turn.inspectionTargets).toEqual([{ goalId, text, version: goalId }]);
  const result = inspectionResult(turn);
  for (let i = 0; i < 2; i++) expect((await f.auto(result)).status).toBe(204);
  expect(
    (
      await f.auto({
        ...result,
        inspections: [
          { ...supported, target: 0, summary: "Changed after the fact." },
        ],
      })
    ).status,
  ).toBe(409);
  expect((await f.finish(turn)).status).toBe(409);
  const after = await f.snapshot();
  expect(after.tasks).toEqual(before.tasks);
  expect(after.decisions).toEqual(before.decisions);
  expect(db.query("SELECT * FROM task_approvals").all()).toHaveLength(1);
  expect(
    db.query("SELECT * FROM decision_delivery_attempts").all(),
  ).toHaveLength(0);
  expect(
    after.goals.find((g) => g.projectId === f.other)?.inspections ?? [],
  ).toEqual([]);
  const saved = after.goals.find((g) => g.id === goalId)!;
  expect(saved.inspections).toEqual([
    {
      ...supported,
      text,
      version: goalId,
      commit,
      current: true,
      at: expect.any(Number),
    },
  ]);
  await f.snapshot({
    action: "plan",
    requestId: id(),
    goalId,
    revision: saved.revision,
  });
  expect((await f.claim()).goal.inspections).toEqual(saved.inspections);

  const revise = async (revision: string, requirements: string[]) =>
    (
      await f.snapshot({
        ...goal,
        action: "updateGoal",
        requestId: id(),
        goalId,
        revision,
        requirements,
      })
    ).goals.find((g) => g.id === goalId)!;
  const extended = await revise(saved.revision, ["Respect filters", text]);
  expect(extended.inspections).toEqual(saved.inspections);
  const removed = await revise(extended.revision, ["Respect filters"]);
  expect(removed.inspections ?? []).toEqual([]);
  const restored = await revise(removed.revision, [text]);
  expect(restored.requirementVersions![0]!.version).not.toBe(goalId);
  expect(restored.inspections ?? []).toEqual([]);
});

it("rejects invalid inspection targets or citations atomically and can pair a real gap with one question", async () => {
  using db = new Database(":memory:");
  const f = await inspectionFixture(db);
  const turn = await f.decode(await f.start());
  const result = {
    ...inspectionResult(turn),
    proposal: {
      goalId: f.create.requestId,
      taskId: null,
      question: proposal.question,
      rationale: proposal.rationale,
      options: proposal.options,
      recommended: 0,
    },
  };
  const gap = {
    target: 0,
    ...supported,
    status: "gap",
    summary: "Search only includes files in the first project.",
    test: null,
  };
  // A supported result resolves this goal's only evidence gap.
  expect((await f.auto(result)).status).toBe(409);
  for (const inspections of [
    [gap, gap],
    [gap, { ...gap, target: 1 }],
    [{ ...gap, code: { path: "../private.ts", line: 2 } }],
  ])
    expect([400, 409]).toContain(
      (await f.auto({ ...result, inspections })).status,
    );
  const withoutTest = {
    ...inspectionResult(turn),
    inspections: [{ ...supported, target: 0, test: null }],
  };
  expect([400, 409]).toContain((await f.auto(withoutTest)).status);
  const before = await f.snapshot();
  expect(before.goals[0]!.inspections ?? []).toEqual([]);
  expect(before.decisions).toHaveLength(1);
  const valid = { ...result, inspections: [gap] };
  for (let i = 0; i < 2; i++) expect((await f.auto(valid)).status).toBe(204);
  const after = await f.snapshot();
  expect(after.goals[0]?.inspections).toMatchObject([
    { status: "gap", summary: gap.summary, test: null },
  ]);
  expect(after.decisions.filter((d) => d.status === "open")).toMatchObject([
    { id: turn.requestId, goalId: f.create.requestId },
  ]);
  expect(after.tasks).toEqual(before.tasks);
});

it("rejects inspections on an ordinary planning turn or after a pause", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const first = await f.decode(await f.start());
  expect(first.inspectionTargets ?? []).toEqual([]);
  expect((await f.auto(inspectionResult(first))).status).toBe(409);
  expect((await f.finish(first)).status).toBe(204);
  const { approve } = await proposeImplementation(f, g);
  const approved = await f.snapshot(approve);
  await f.edit(approved.tasks[0]!.id, { status: "completed" });
  const next = await f.decode(await f.start());
  expect(next.inspectionTargets).toHaveLength(1);
  await f.toggle(false);
  expect((await f.auto(inspectionResult(next))).status).toBe(409);
  expect((await f.snapshot()).goals[0]!.inspections ?? []).toEqual([]);
});

it("continues a bounded inspection at the same commit and rechecks a new published base", async () => {
  using db = new Database(":memory:");
  const requirements = Array.from({ length: 6 }, (_, i) => "Requirement " + i);
  const f = await inspectionFixture(db, requirements);
  // Several turns may start in the same millisecond. The latest must win.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    const first = await f.decode(await f.start());
    expect(first.inspectionTargets).toHaveLength(5);
    const inspected = first.inspectionTargets!.map((t) => t.text);
    const result = {
      ...inspectionResult(first),
      inspections: inspected.map((_, target) => ({ ...supported, target })),
    };
    expect((await f.auto(result)).status).toBe(204);
    const next = await f.decode(await f.start());
    expect(next.inspectionTargets?.map((t) => t.text)).toEqual(
      requirements.filter((t) => !inspected.includes(t)),
    );
    expect((await f.auto(inspectionResult(next))).status).toBe(204);
    expect((await f.snapshot()).goals[0]!.inspections).toHaveLength(6);
    const sha = "b".repeat(40);
    const changed = await f.decode(await f.start(undefined, sha));
    expect(changed.inspectionTargets).toHaveLength(5);
    expect((await f.auto(inspectionResult(changed))).status).toBe(204);
    const reviews = (await f.snapshot()).goals[0]!.inspections!;
    expect(reviews).toHaveLength(6);
    expect(reviews.filter((r) => r.current)).toMatchObject([
      { commit: sha, text: changed.inspectionTargets![0]!.text },
    ]);
  } finally {
    clock.mockRestore();
  }
});

const pauseRequirement = "Pausing automatic planning preserves manual planning";
const pauseFinding = {
  status: "supported",
  summary: "The pilot setting gates the automatic turn only.",
  code: { path: "apps/web/src/server/automatic-planning.ts", line: 41 },
  test: { path: "apps/web/src/server/decisions.test.ts", line: 55 },
};
const pauseCheck = {
  id: "planning-pause",
  result: "passed",
  firstLine: 50,
  lastLine: 60,
};
const pauseQuestion = (goalId: string) => ({
  goalId,
  taskId: null,
  question: "How should we verify planning while paused?",
  rationale: "The source looks right but the fixture did not pass.",
  options: ["Investigate the fixture", "Review manually"],
  recommended: 0,
});

it("rejects malformed fixture checks and citations outside the named test", async () => {
  using db = new Database(":memory:");
  const f = await inspectionFixture(db, [pauseRequirement]);
  const turn = await f.decode(await f.start());
  const submit = async (overrides: object) =>
    (
      await f.auto({
        ...inspectionResult(turn),
        inspections: [
          { target: 0, ...pauseFinding, check: pauseCheck, ...overrides },
        ],
      })
    ).status;
  for (const check of [
    { ...pauseCheck, id: "custom" },
    { ...pauseCheck, result: "skipped" },
    { ...pauseCheck, firstLine: 0 },
    { ...pauseCheck, lastLine: 256_001 },
    { ...pauseCheck, lastLine: undefined },
  ])
    expect(await submit({ check })).toBe(400);
  // An uncertain source finding alone permits a missing test. A check cannot.
  expect(await submit({ status: "uncertain", test: null })).toBe(409);
  expect(
    await submit({
      test: { ...pauseFinding.test, path: "other/decisions.test.ts" },
    }),
  ).toBe(409);
  for (const line of [49, 50, 60, 61])
    expect(await submit({ test: { ...pauseFinding.test, line } })).toBe(409);
  expect((await f.snapshot()).goals[0]!.inspections ?? []).toEqual([]);
  expect(await submit({})).toBe(204);
});

it("shares a fixture result across citations only when the outcomes and ranges agree", async () => {
  using db = new Database(":memory:");
  const f = await inspectionFixture(db, [
    pauseRequirement,
    "Ignore automatic turns completed during a pause",
  ]);
  const turn = await f.decode(await f.start());
  const submit = (check: typeof pauseCheck) =>
    f.auto({
      ...inspectionResult(turn),
      inspections: [
        { target: 0, ...pauseFinding, check: pauseCheck },
        { target: 1, ...pauseFinding, check },
      ],
    });
  for (const conflict of [
    { result: "failed" },
    { firstLine: 49 },
    { id: "planning-race" },
  ])
    expect((await submit({ ...pauseCheck, ...conflict })).status).toBe(409);
  expect((await submit(pauseCheck)).status).toBe(204);
});

it("pins a passed fixture check to the reserved requirement version and commit without releasing work", async () => {
  using db = new Database(":memory:");
  const f = await inspectionFixture(db);
  const original = (await f.snapshot()).goals[0]!;
  const before = await f.snapshot({
    ...goal,
    action: "updateGoal",
    requestId: id(),
    goalId: original.id,
    revision: original.revision,
    requirements: [pauseRequirement],
  });
  const version = before.goals[0]!.requirementVersions![0]!.version;
  expect(version).not.toBe(original.id);
  const sha = "c".repeat(40);
  const turn = await f.decode(await f.start(undefined, sha));
  const finish = (check: typeof pauseCheck) => ({
    ...inspectionResult(turn),
    inspections: [{ target: 0, ...pauseFinding, check }],
  });
  const result = finish(pauseCheck);
  expect((await f.auto({ ...result, commit })).status).toBe(409);
  expect(
    (await f.auto({ ...result, proposal: pauseQuestion(original.id) })).status,
  ).toBe(409);
  for (let i = 0; i < 2; i++) expect((await f.auto(result)).status).toBe(204);
  expect(
    (await f.auto(finish({ ...pauseCheck, result: "failed" }))).status,
  ).toBe(409);
  const after = await f.snapshot();
  expect(after.goals[0]!.inspections).toEqual([
    {
      ...pauseFinding,
      text: pauseRequirement,
      version,
      commit: sha,
      at: expect.any(Number),
      current: true,
      check: { id: pauseCheck.id, result: "passed" },
    },
  ]);
  expect(after.tasks).toEqual(before.tasks);
  expect(after.decisions).toEqual(before.decisions);
  expect(after.planning).toEqual([]);
  expect(db.query("SELECT * FROM task_approvals").all()).toHaveLength(1);
  expect(db.query("SELECT * FROM decision_delivery_attempts").all()).toEqual(
    [],
  );
});

it("keeps one decision open when a fixture check fails or is unavailable despite supporting source", async () => {
  for (const result of ["failed", "unavailable"]) {
    using db = new Database(":memory:");
    const f = await inspectionFixture(db, [pauseRequirement]);
    const before = await f.snapshot();
    const turn = await f.decode(await f.start());
    const finish = {
      ...inspectionResult(turn),
      proposal: pauseQuestion(f.create.requestId),
      inspections: [
        { target: 0, ...pauseFinding, check: { ...pauseCheck, result } },
      ],
    };
    for (let i = 0; i < 2; i++) expect((await f.auto(finish)).status).toBe(204);
    const after = await f.snapshot();
    expect(after.goals[0]!.inspections).toMatchObject([
      { status: "supported", check: { id: pauseCheck.id, result } },
    ]);
    expect(after.decisions.filter((d) => d.status === "open")).toMatchObject([
      {
        id: turn.requestId,
        goalId: f.create.requestId,
        question: finish.proposal.question,
      },
    ]);
    expect(after.tasks).toEqual(before.tasks);
    expect(after.planning).toEqual([]);
    expect(db.query("SELECT * FROM decision_delivery_attempts").all()).toEqual(
      [],
    );
  }
});

const editState = (g: { id: string; revision: string }, state: string) => ({
  ...goal,
  action: "updateGoal",
  requestId: id(),
  goalId: g.id,
  revision: g.revision,
  state,
  stateReason:
    state === "active" ? "" : "The migration is waiting for the owner.",
});
const requestWork = (g: { id: string; revision: string }) => ({
  action: "implement",
  requestId: id(),
  goalId: g.id,
  revision: g.revision,
});
const noWork = ({ requestId, leaseId }: PlanningClaim) => ({
  requestId,
  leaseId,
  commit,
  outcome: "completed",
  proposal: null,
  reply: null,
  noTask: {
    reason: "blocked",
    summary: "Only the owner can select a rollback target.",
  },
});

it("saves a no-task outcome once and lets the owner request fresh planning", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  await f.snapshot(requestWork(g));
  // The earlier planner cannot report a scoped task or a stop.
  expect((await f.post(planningClaimApi, {}, undefined, "2")).status).toBe(204);
  const turn = await f.claim();
  const result = noWork(turn);
  const save = async (body: object) =>
    (await f.post(planningResultApi, body)).status;
  expect(await save({ ...draftResult(turn), noTask: result.noTask })).toBe(400);
  expect(
    await save({ ...result, noTask: { ...result.noTask, reason: "other" } }),
  ).toBe(400);
  expect(await save(result)).toBe(204);
  expect(await save(result)).toBe(204);
  expect(await save({ ...result, commit: "b".repeat(40) })).toBe(409);
  expect(await save(draftResult(turn))).toBe(409);
  const state = await f.snapshot();
  expect(state.goals[0]?.planningNote).toEqual({ ...result.noTask, commit });
  expect(state.goals[0]?.revision).toBe(g.revision);
  expect(state).toMatchObject({ planning: [], decisions: [], tasks: [] });
  expect((await f.check()).status).toBe(204);
  expect((await f.start()).status).toBe(204);
  await f.snapshot(requestWork(g));
  const next = await f.claim();
  expect(next.goal.planningNote).toEqual(state.goals[0]?.planningNote);
  expect(await save(draftResult(next))).toBe(204);
  const after = await f.snapshot();
  expect(after.goals[0]?.planningNote).toBeUndefined();
  expect(after.decisions).toHaveLength(1);
  expect(after.tasks).toEqual([]);
});

it("releases a no-task hold after a goal revision and rejects late results or a stop on a question", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  await f.snapshot({ ...requestWork(g), action: "plan" });
  const direction = await f.claim();
  expect((await f.post(planningResultApi, noWork(direction))).status).toBe(409);
  expect(
    (
      await f.post(planningResultApi, {
        ...noWork(direction),
        noTask: undefined,
        proposal,
      })
    ).status,
  ).toBe(204);
  await f.snapshot({
    ...draftAnswer((await f.snapshot()).decisions[0]!),
    draftTask: false,
  });
  await f.snapshot(requestWork(g));
  const first = await f.claim();
  expect((await f.post(planningResultApi, noWork(first))).status).toBe(204);
  const changed = (
    await f.snapshot({
      ...editState(g, "active"),
      brief: "The owner has chosen the rollback build.",
    })
  ).goals[0]!;
  expect(changed.planningNote).toBeUndefined();
  expect((await f.check()).status).toBe(200);
  await f.snapshot(requestWork(changed));
  const late = await f.claim();
  await f.snapshot(editState(changed, "achieved"));
  expect((await f.post(planningResultApi, noWork(late))).status).toBe(409);
  expect((await f.post(planningResultApi, draftResult(late))).status).toBe(409);
  expect((await f.snapshot()).goals[0]?.planningNote).toBeUndefined();
});

it("keeps parked goals out of planning, protects against stale approvals and supports reopening", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  let g = (await f.snapshot(f.create)).goals[0]!;
  const { offer, approve } = await proposeImplementation(f, g);
  await f.toggle(true);
  const status = async (input: object) => (await f.browser(input)).status;
  for (const state of ["blocked", "achieved", "abandoned", "superseded"]) {
    g = (await f.snapshot(editState(g, state))).goals[0]!;
    expect(g).toMatchObject({
      state,
      stateReason: "The migration is waiting for the owner.",
    });
    expect(await status(requestWork(g))).toBe(409);
    expect(await status({ ...requestWork(g), action: "plan" })).toBe(409);
    expect(await status({ ...editState(g, "active"), state: undefined })).toBe(
      409,
    );
    expect(await status({ ...approve, requestId: id() })).toBe(409);
    expect((await f.check()).status).toBe(204);
  }
  await f.snapshot({
    action: "decline",
    requestId: id(),
    decisionId: offer.id,
    revision: offer.revision,
  });
  g = (await f.snapshot(editState(g, "active"))).goals[0]!;
  expect((await f.check()).status).toBe(200);
  expect((await f.snapshot(requestWork(g))).tasks).toEqual([]);
  expect((await f.claim()).goal.id).toBe(g.id);
});

it("does not let an inactive open question or a no-task hold starve an unrelated active goal", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const g = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const first = await f.decode(await f.start());
  expect((await f.finish(first, first.subjects[0])).status).toBe(204);
  await f.snapshot(editState(g, "blocked"));
  const another = { ...f.create, requestId: id(), title: "Paused by planner" };
  const held = (await f.snapshot(another)).goals.find(
    (x) => x.id === another.requestId,
  )!;
  await f.snapshot(requestWork(held));
  expect(
    (await f.post(planningResultApi, noWork(await f.claim()))).status,
  ).toBe(204);
  const active = { ...f.create, requestId: id(), title: "Ready to plan" };
  await f.snapshot(active);
  const fresh = await f.decode(await f.start());
  expect(fresh.goals.map((x) => x.id)).toEqual([active.requestId]);
  expect(fresh.subjects.map((x) => x.goalId)).toEqual([active.requestId]);
  expect((await f.finish(fresh, fresh.subjects[0])).status).toBe(204);
});

const publishedReview = {
  phase: "finished",
  outcome: "published",
  reviewUrl: "https://example.test/branch",
  delivery: { candidateCommit: commit, resultCommit: commit },
} as const;

it("credits just the selected wording and version, including explicit empty or historical unscoped approvals", async () => {
  for (const selection of [[1], [], null]) {
    using db = new Database(":memory:");
    const f = await automaticFixture(db);
    const requirements = ["Retire the mirror.", "Keep Undo."];
    const g = (await f.snapshot({ ...f.create, requirements })).goals[0]!;
    const attempt = await createAttempt(f, g.id, "review", selection ?? [0, 1]);
    expect(attempt.decision.implementation?.reviewedRequirements).toEqual(
      g.requirementVersions!.filter(
        (_, i) => selection === null || selection.includes(i),
      ),
    );
    expect((await attempt.report(publishedReview)).status).toBe("updated");
    if (selection === null)
      db.run(
        "UPDATE decisions SET implementation=json_remove(implementation,'$.requirementIndices') WHERE id=?",
        [attempt.decision.id],
      );
    await f.toggle(true);
    const turn = await f.decode(await f.start());
    expect(turn.inspectionTargets?.map((t) => t.text)).toEqual(
      selection?.length ? requirements.slice(0, 1) : requirements,
    );
  }
});

it("can plan the next change after a clean scoped delivery without reopening an earlier caveat", async () => {
  for (const requirements of [[], goal.requirements]) {
    using db = new Database(":memory:");
    const f = await automaticFixture(db);
    const g = (await f.snapshot({ ...f.create, requirements })).goals[0]!;
    const earlier = await createAttempt(f, g.id, "review");
    expect((await earlier.report(publishedReview)).status).toBe("updated");
    db.run(
      "UPDATE decision_delivery_attempts SET evidence=json_set(evidence,'$.unresolvedRisks',json_array('Check old setup')) WHERE decision_id=?",
      [earlier.decision.id],
    );
    const clean = await createAttempt(f, g.id, "review");
    expect((await clean.report(publishedReview)).status).toBe("updated");
    await f.toggle(true);
    const turn = await f.decode(await f.start());
    expect(turn.subjects).toEqual([
      { goalId: g.id, taskId: null, canDraft: true },
    ]);
    expect(turn.inspectionTargets).toBeUndefined();
    expect((await f.finish(turn)).status).toBe(204);
  }
});

it("preserves the one routine question limit when a parked goal resumes during or after planning", async () => {
  using db = new Database(":memory:");
  const f = await automaticFixture(db);
  const original = (await f.snapshot(f.create)).goals[0]!;
  await f.toggle(true);
  const first = await f.decode(await f.start());
  expect((await f.finish(first, first.subjects[0])).status).toBe(204);
  const question = (await f.snapshot()).decisions[0]!;
  const change = async (revision: string, state: string) =>
    (
      await f.snapshot(editState({ id: original.id, revision }, state))
    ).goals.find((g) => g.id === original.id)!;
  const parked = await change(original.revision, "blocked");
  await f.snapshot({ ...f.create, requestId: id(), title: "Another goal" });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const racing = await f.decode(await f.start());
    const resumed = await change(parked.revision, "active");
    expect((await f.finish(racing, racing.subjects[0])).status).toBe(409);
    const again = await change(resumed.revision, "blocked");
    clock.mockReturnValue(now + planningLeaseMs);
    const next = await f.decode(await f.start());
    expect((await f.finish(next, next.subjects[0])).status).toBe(204);
    expect((await f.browser(editState(again, "active"))).status).toBe(409);
    const state = await f.snapshot();
    expect(state.goals.find((g) => g.id === again.id)).toEqual(again);
    expect(state.decisions.find((d) => d.id === question.id)).toEqual(question);
    await f.snapshot({
      action: "decline",
      requestId: id(),
      decisionId: question.id,
      revision: question.revision,
    });
    expect((await change(again.revision, "active")).state).toBe("active");
  } finally {
    clock.mockRestore();
  }
});
