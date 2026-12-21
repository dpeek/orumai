import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  DecisionsSnapshot,
  PlanningClaim,
  decisionsApi,
  planningClaimApi,
  planningResultApi,
} from "../decisions-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { createTask } from "./tasks-store.ts";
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
async function fixture(sqlite: Database) {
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
        name: project,
        repositoryUrl:
          project === projectId || project === other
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
  const post = (path: string, body: object, token = runner) =>
    f.request(path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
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

it("claims only one plan per project and fences duplicate, foreign and stale completions", async () => {
  using db = new Database(":memory:");
  const { snapshot, browser, post, claim, create, issue, other } =
    await fixture(db);
  const g = (await snapshot(create)).goals[0]!;
  await snapshot({ ...create, projectId: other, requestId: id() });
  const plan = {
    action: "plan",
    goalId: g.id,
    revision: g.revision,
    requestId: id(),
  };
  expect((await snapshot(plan)).planning[0]!.status).toBe("queued");
  expect((await browser({ ...plan, requestId: id() })).status).toBe(409);
  const leased = await claim();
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
