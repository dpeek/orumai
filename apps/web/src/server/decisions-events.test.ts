import { expect, it, vi } from "@effect/vitest";
import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  automaticPlanningApi,
  decisionsApi,
  decisionsChanged,
  planningClaimApi,
  planningQueued,
  planningResultApi,
  planningVersionHeader,
} from "../decisions-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import type { WorkspaceChange } from "../workspace-change-contract.ts";
import { createTaskProject } from "./task-projects-store.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";
import {
  publishWorkspaceChange,
  type SocketSession,
} from "./workspace-events.ts";

const id = () => crypto.randomUUID();
const socket = (session: SocketSession) => ({
  readyState: WebSocket.OPEN,
  deserializeAttachment: () => session,
  send: vi.fn(),
  close: vi.fn(),
});

it("sends private Decisions invalidations to the owner browser for saved changes and planner results", async () => {
  using db = new Database(":memory:");
  const sockets: ReturnType<typeof socket>[] = [];
  const f = await setupWorker(db, {
    INBOX_UPDATES: {
      getByName: () => ({
        publish: (change: WorkspaceChange, account: string) =>
          publishWorkspaceChange(f.env.DB, sockets, change, account),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const cookie = f.cookies(await f.signIn(password));
  const { accountId, secret } = await invitePilot({ ...f, session: cookie });
  screenPilotPasswords();
  try {
    await f.call(redeemInvitationPath, { secret, newPassword: pilotPassword });
  } finally {
    vi.unstubAllGlobals();
  }
  await f.signIn(pilotPassword, pilotEmail);
  const token = "one_" + "a".repeat(43);
  const runnerTokenId = id();
  db.run(
    `INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes)
     VALUES (?, 'owner', 'Fixture', ?, ?, ?)`,
    [
      runnerTokenId,
      Bun.CryptoHasher.hash("sha256", token, "hex"),
      Date.now(),
      JSON.stringify(taskRunnerScopes),
    ],
  );
  const browser = (account: string) =>
    socket({ ...workspaceActorFixture(db, account), mailboxId: null });
  const owner = browser("owner");
  const colleague = browser(accountId);
  const runner = socket({ runnerTokenId });
  sockets.push(owner, colleague, runner);
  const project = {
    id: id(),
    name: "Orumai",
    repositoryUrl: "https://github.com/dpeek/orumai",
    baseBranch: "main",
  };
  await createTaskProject(f.env.DB, "owner", project, 1);

  const post = async (path: string, body: object, status: number) => {
    const response = await f.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(path === decisionsApi
          ? {
              origin: f.origin,
              cookie,
              "x-effect-auth-csrf": "1",
              [itemsAccountHeader]: "owner",
            }
          : {
              authorization: `Bearer ${token}`,
              [planningVersionHeader]:
                path === automaticPlanningApi ? "4" : "3",
            }),
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(status);
    await f.awaitDeliveries();
    return response;
  };
  const expectSignals = (audience: "none" | "owner" | "owner and runner") => {
    expect(owner.send.mock.calls).toEqual(
      audience === "none" ? [] : [[decisionsChanged]],
    );
    expect(runner.send.mock.calls).toEqual(
      audience === "owner and runner" ? [[planningQueued]] : [],
    );
    expect(colleague.send).not.toHaveBeenCalled();
    owner.send.mockClear();
    runner.send.mockClear();
  };

  const goalId = id();
  const created = await post(
    decisionsApi,
    {
      action: "createGoal",
      requestId: goalId,
      projectId: project.id,
      title: "Private outcome",
      horizon: "now",
      brief: "",
      taskIds: [],
      requirements: [],
    },
    200,
  );
  expectSignals("owner and runner");
  const { revision } = (await created.json()).goals[0];
  const requestId = id();
  const plan = { action: "plan", requestId, goalId, revision };
  await post(decisionsApi, plan, 200);
  expectSignals("owner and runner");
  await post(decisionsApi, { ...plan, requestId: id() }, 409);
  expectSignals("none");
  const { leaseId } = await (await post(planningClaimApi, {}, 200)).json();
  expectSignals("owner");
  const commit = "a".repeat(40);
  const proposal = {
    question: "Which scope?",
    rationale: "Missing input",
    options: ["First", "Second"],
    recommended: 0,
  };
  const result = {
    requestId,
    leaseId,
    outcome: "completed",
    commit,
    reply: null,
    proposal: { ...proposal, sources: ["Private document"] },
  };
  await post(planningResultApi, { ...result, leaseId: id() }, 409);
  expectSignals("none");
  await post(planningResultApi, result, 204);
  expectSignals("owner");

  const enabled = await post(
    decisionsApi,
    {
      action: "setAutomaticPlanning",
      requestId: id(),
      projectId: project.id,
      enabled: true,
      revision: null,
    },
    200,
  );
  expectSignals("owner and runner");
  await post(automaticPlanningApi, { action: "start", project, commit }, 204);
  expectSignals("none");
  const [question] = (await enabled.json()).decisions;
  await post(
    decisionsApi,
    {
      action: "answer",
      requestId: id(),
      decisionId: question.id,
      revision: question.revision,
      choice: 1,
      text: "",
    },
    200,
  );
  expectSignals("owner and runner");
  const start = await post(
    automaticPlanningApi,
    { action: "start", project, commit },
    200,
  );
  expectSignals("none");
  const claim = await start.json();
  await post(
    automaticPlanningApi,
    {
      action: "finish",
      requestId: claim.requestId,
      leaseId: claim.leaseId,
      commit,
      proposal: { ...proposal, goalId, taskId: null },
    },
    204,
  );
  expectSignals("owner");
});
