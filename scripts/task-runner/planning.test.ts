import { expect, it, vi } from "@effect/vitest";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  automaticPlanningApi,
  planningClaimApi,
  planningResultApi,
  planningVersionHeader,
  type AutomaticPlanningClaim,
  type AutomaticPlanningRequest,
  type CheckedCase,
  type InspectionTarget,
  type PlanningClaim,
  type PlanningResult,
} from "../../apps/web/src/decisions-contract.ts";
import { requirementChecks } from "../../apps/web/src/requirement-checks.ts";
import { taskRunnerEventsPath } from "../../apps/web/src/workspace-change-contract.ts";
import type { openAppServer } from "./codex-server.ts";
import { planningProfile, type ModelProfile } from "./model-policy.ts";
import { automaticPlanningWorker, planningWorker } from "./planning.ts";
import { watchTaskQueue } from "./watch-queue.ts";

const project = {
  id: crypto.randomUUID(),
  name: "Test",
  description: "Find project documents",
  repositoryUrl: "https://github.com/test/project",
  baseBranch: "main",
};
const goal = {
  id: crypto.randomUUID(),
  projectId: project.id,
  title: "Search",
  brief: "Scope results",
  horizon: "now",
  requirements: [],
  taskIds: [],
  createdAt: 1,
  updatedAt: 2,
  revision: crypto.randomUUID(),
} as const;
const proposal = {
  question: "Which files belong?",
  rationale: "Keep the scope predictable.",
  options: ["Direct links", "All links"],
  recommended: 0,
  sources: ["README.md"],
};
const quiet = { proposal: null, implementation: null, noTask: null };
const limits = {
  primary: { usedPercent: 50, resetsAt: null },
  secondary: null,
};
const usage = { ordinaryUsageAllowed: true, rateLimits: limits };
function claim(): PlanningClaim {
  return {
    project,
    goal,
    leaseId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    decisionId: null,
    decisions: [],
    tasks: [],
    documents: [
      {
        id: crypto.randomUUID(),
        title: "Guide",
        excerpt: "Published guidelines",
      },
    ],
  };
}

const race = requirementChecks["planning-race"];
async function fixture(scripts?: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "oru-planning-"));
  const remote = join(dir, "origin");
  const root = join(dir, "turns");
  await mkdir(remote);
  const git = (...args: string[]) => {
    const child = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: remote,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    );
    if (child.exitCode) throw new Error(child.stderr.toString());
    return child.stdout.toString().trim();
  };
  git("init", "--quiet", "--template=", "-b", "main");
  const readme = join(remote, "README.md");
  await writeFile(readme, "Published.");
  await writeFile(
    join(remote, "search.ts"),
    "export const limit = 20;\n  \nexport const unique = (xs) => [...new Set(xs)];",
  );
  await writeFile(
    join(remote, "search.test.ts"),
    "expect(unique([1,1])).toEqual([1]);",
  );
  await mkdir(join(remote, "apps/web/src/server"), { recursive: true });
  await writeFile(
    join(remote, race.file),
    [
      `it("${race.title}", async () => {`,
      "  expect(unique([1,1])).toEqual([1]);",
      "});",
      'it("other", () => {});',
    ].join("\n"),
  );
  const manifest = join(remote, "package.json");
  if (scripts) await writeFile(manifest, JSON.stringify({ scripts }));
  git("add", ".");
  git("commit", "-m", "base");
  const commit = git("rev-parse", "HEAD");
  await writeFile(readme, "Private draft.");
  await writeFile(manifest, "{}");
  const token = "fixture-token";
  const queue: PlanningClaim[] = [];
  const results: PlanningResult[] = [];
  const statuses: number[] = [];
  const automatic: AutomaticPlanningRequest[] = [];
  const inspectionTargets: InspectionTarget[] = [];
  const reads: { path: string; startLine?: number }[] = [];
  const subjects: AutomaticPlanningClaim["subjects"][number][] = [
    { goalId: goal.id, taskId: null, canDraft: true },
  ];
  const tasks: AutomaticPlanningClaim["tasks"][number][] = [];
  const goals: AutomaticPlanningClaim["goals"][number][] = [goal];
  const pilot = {
    ...project,
    repositoryUrl: "https://github.com/dpeek/orumai",
  };
  const availability = { idle: false, changed: true };
  const reserve = vi.fn(async () => true);
  const shutdown = new AbortController();
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (
        pathname === taskRunnerEventsPath &&
        request.headers.get("authorization") === "Bearer " + token
      ) {
        if (server.upgrade(request)) return;
        return new Response(null, { status: 400 });
      }
      if (
        request.headers.get("authorization") !== "Bearer " + token ||
        request.headers.get(planningVersionHeader) !==
          (pathname === automaticPlanningApi ? "4" : "3") ||
        request.method !== "POST"
      )
        return new Response(null, { status: 403 });
      if (pathname === automaticPlanningApi) {
        const input = (await request.json()) as AutomaticPlanningRequest;
        automatic.push(input);
        if (input.action === "check") {
          const eligible =
            availability.idle &&
            (!input.commit ||
              (input.commit === commit && availability.changed));
          return new Response(null, { status: eligible ? 200 : 204 });
        }
        if (input.action === "start" && availability.idle) {
          availability.idle = false;
          if (!(await reserve())) return new Response(null, { status: 204 });
          return Response.json({
            project: pilot,
            commit,
            requestId: goal.id,
            leaseId: goal.revision,
            goals,
            subjects,
            ...(inspectionTargets.length && { inspectionTargets }),
            tasks,
            directions: [],
          });
        }
        return new Response(null, { status: 204 });
      }
      if (pathname === planningClaimApi) {
        const next = queue.shift();
        return next ? Response.json(next) : new Response(null, { status: 204 });
      }
      if (pathname === planningResultApi) {
        results.push((await request.json()) as PlanningResult);
        return new Response(null, { status: statuses.shift() ?? 204 });
      }
      return new Response(null, { status: 404 });
    },
    websocket: { message() {} },
  });
  const threads: object[] = [];
  const turns: object[] = [];
  const profiles: (ModelProfile | undefined)[] = [];
  const requestIds: (string | undefined)[] = [];
  const tools: object[] = [];
  const replies: unknown[] = [];
  const beforeReply = vi.fn();
  const hasCapacity = vi.fn(() => true);
  const readUsage = vi
    .fn<(params: object) => Promise<unknown>>()
    .mockResolvedValue(usage);
  const close = vi.fn(async () => {});
  const open: typeof openAppServer = (
    _directory,
    _signal,
    receive,
    profile,
    requestId,
  ) => ({
    drained: new Promise<never>(() => {}),
    close,
    send() {},
    async request<T>(method: string, params: object) {
      const threadId = "thread";
      if (method === "account/rateLimits/read")
        return (await readUsage(params)) as T;
      if (method === "config/read")
        return { config: { mcp_servers: { inherited: {} } } } as T;
      if (method === "thread/start") threads.push(params);
      if (method === "turn/start") {
        profiles.push(profile);
        requestIds.push(requestId);
        turns.push(params);
        for (const { tool, args } of [
          ...[
            "read_file",
            "edit_file",
            "run_command",
            "browser",
            "create_task",
          ].map((tool) => ({ tool, args: { path: "README.md" } })),
          ...reads.map((args) => ({ tool: "read_file", args })),
        ]) {
          await receive(
            {
              id: 1,
              method: "item/tool/call",
              params: { threadId, tool, arguments: args },
            },
            (result) => tools.push(result),
          );
        }
        beforeReply();
        await receive(
          {
            method: "item/completed",
            params: {
              threadId,
              item: {
                id: "answer",
                type: "agentMessage",
                text: JSON.stringify(replies.shift()),
              },
            },
          },
          () => {},
        );
        await receive(
          {
            method: "turn/completed",
            params: { threadId, turn: { id: "turn", status: "completed" } },
          },
          () => {},
        );
      }
      return { thread: { id: threadId } } as T;
    },
  });
  const worker = planningWorker(
    { origin: listener.url.origin, token, signal: AbortSignal.timeout(15_000) },
    [{ project, remote }],
    root,
    vi.fn(),
    open,
  );
  const failed = vi.fn();
  const connection = {
    origin: listener.url.origin,
    token,
    signal: shutdown.signal,
  };
  const target = { project: pilot, remote, orumaiRelease: true };
  const harness = vi.fn(async (): Promise<readonly CheckedCase[]> => []);
  const automaticWorker = automaticPlanningWorker(
    connection,
    [target],
    root,
    failed,
    harness,
    open,
    hasCapacity,
  );
  return {
    worker,
    commit,
    queue,
    results,
    statuses,
    threads,
    turns,
    profiles,
    requestIds,
    tools,
    replies,
    beforeReply,
    root,
    close,
    hasCapacity,
    readUsage,
    availability,
    reserve,
    automatic,
    inspectionTargets,
    reads,
    subjects,
    tasks,
    goals,
    automaticWorker,
    target,
    harness,
    connection,
    failed,
    shutdown,
    async planIdle(answer: object) {
      availability.idle = true;
      replies.push({ ...quiet, ...answer });
      await (await automaticWorker.start())!.done;
      return automatic.at(-1);
    },
    advanceBase: () => git("commit", "--allow-empty", "-m", "Advance base"),
    async [Symbol.asyncDispose]() {
      await listener.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

it("plans once per request with an isolated published revision and retries only the result", async () => {
  await using f = await fixture();
  expect(await f.worker.start()).toBeUndefined();
  const first = claim();
  const decisionId = crypto.randomUUID();
  const second: PlanningClaim = {
    ...claim(),
    decisionId,
    decisions: [
      {
        ...proposal,
        id: decisionId,
        goalId: goal.id,
        projectId: project.id,
        revision: crypto.randomUUID(),
        createdAt: 1,
        updatedAt: 2,
        status: "open",
        deferredUntil: null,
        commit: f.commit,
        events: [
          {
            kind: "discuss",
            at: 2,
            choice: null,
            text: "What about saved views?",
          },
        ],
      },
    ],
  };
  f.queue.push(first, second);
  const reply = "Keep the default for saved views.";
  f.replies.push(proposal, { reply });
  f.statuses.push(503, 204);
  const started = await f.worker.start();
  expect(await f.worker.start()).toBeUndefined();
  await started!.done;
  expect(f.results).toEqual([
    {
      leaseId: first.leaseId,
      requestId: first.requestId,
      outcome: "completed",
      commit: f.commit,
      proposal,
      reply: null,
    },
    f.results[0],
  ]);
  expect(f.threads).toMatchObject([
    {
      ephemeral: true,
      approvalPolicy: "never",
      config: {
        mcp_servers: { inherited: { enabled: false } },
        "features.memories": false,
        "agents.max_depth": 0,
      },
      environments: [],
      dynamicTools: [
        { name: "list_files" },
        { name: "read_file" },
        { name: "search_repository" },
      ],
    },
  ]);
  expect(f.tools[0]).toMatchObject({
    result: { success: true, contentItems: [{ text: "1: Published." }] },
  });
  for (const failure of f.tools.slice(1))
    expect(failure).toMatchObject({ error: { code: -32601 } });
  expect(f.turns[0]).toMatchObject({
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["question", "rationale", "options", "recommended", "sources"],
    },
  });
  expect(JSON.stringify(f.turns[0])).toContain("Published guidelines");
  expect(JSON.stringify(f.turns[0])).not.toContain(first.leaseId);
  await (await f.worker.start())!.done;
  expect(JSON.stringify(f.turns[1])).toContain("What about saved views?");
  expect(f.results[2]).toMatchObject({
    requestId: second.requestId,
    proposal: null,
    reply,
  });
  expect(await readdir(f.root)).toEqual([]);
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.readUsage).not.toHaveBeenCalled();
  expect(f.profiles).toEqual([
    planningProfile("architecture"),
    planningProfile("planning"),
  ]);
  expect(f.requestIds).toEqual([first.requestId, second.requestId]);
}, 15_000);

it("compares saved inspections to the actual published revision in manual planning", async () => {
  await using f = await fixture();
  const inspection = {
    text: "Deduplicate results.",
    version: goal.id,
    status: "uncertain",
    summary: "No assertion inspected.",
    code: { path: "search.ts", line: 3 },
    test: null,
    at: 2,
    commit: f.commit,
    current: true,
  } as const;
  for (const current of [true, false]) {
    if (!current) f.advanceBase();
    f.queue.push({
      ...claim(),
      goal: {
        ...goal,
        requirements: [inspection.text],
        inspections: [inspection],
      },
    });
    f.replies.push(proposal);
    await (await f.worker.start())!.done;
    const turn = f.turns.at(-1) as { input: [{ text: string }] };
    expect(JSON.parse(turn.input[0].text).goal.inspections).toEqual([
      { ...inspection, current },
    ]);
  }
});

it("rejects invalid model results and changed repositories without executing a proposal", async () => {
  await using f = await fixture();
  f.queue.push(claim(), {
    ...claim(),
    project: { ...project, baseBranch: "different" },
  });
  f.replies.push({ ...proposal, recommended: 3, question: "Secret result" });
  f.statuses.push(409);
  await (await f.worker.start())!.done;
  await (await f.worker.start())!.done;
  expect(f.results).toMatchObject([
    { outcome: "failed" },
    { outcome: "failed" },
  ]);
  expect(JSON.stringify(f.results)).not.toContain("Secret result");
  expect(f.turns.length).toBe(1);
  expect(await readdir(f.root)).toEqual([]);
});

it("keeps inactive goals out of planning and honors automatic holds until an owner asks", async () => {
  await using f = await fixture();
  const achieved = { ...goal, state: "achieved" } as const;
  const held = {
    ...goal,
    planningNote: {
      reason: "blocked",
      summary: "Needs the owner's scope decision.",
      commit: f.commit,
    },
  } as const;
  for (const paused of [achieved, held]) {
    f.goals[0] = paused;
    f.availability.idle = true;
    await (await f.automaticWorker.start())!.done;
    expect(f.automatic.at(-1)).toMatchObject({ action: "failed" });
  }
  f.queue.push({ ...claim(), goal: achieved }, { ...claim(), goal: held });
  await (await f.worker.start())!.done;
  expect(f.results[0]).toMatchObject({ outcome: "failed" });
  expect(f.turns).toHaveLength(0);
  f.replies.push(proposal);
  await (await f.worker.start())!.done;
  expect(f.results[1]).toMatchObject({ outcome: "completed", proposal });
  expect(f.turns).toHaveLength(1);
  expect(JSON.stringify(f.turns)).toContain(held.planningNote.summary);
});

it("discovers an idle pilot on periodic reconciliation without a work notification", async () => {
  await using f = await fixture();
  const watcher = watchTaskQueue({
    ...f.connection,
    workers: [f.automaticWorker],
    fallbackMs: 40,
  });
  try {
    await vi.waitFor(() =>
      expect(f.automatic).toContainEqual(
        expect.objectContaining({ action: "check" }),
      ),
    );
    expect(f.turns).toHaveLength(0);
    f.replies.push(quiet);
    f.availability.idle = true;
    await vi.waitFor(() =>
      expect(f.automatic).toContainEqual({
        action: "finish",
        commit: f.commit,
        proposal: null,
        requestId: goal.id,
        leaseId: goal.revision,
      }),
    );
  } finally {
    f.shutdown.abort();
    await watcher;
  }
  expect(f.failed).not.toHaveBeenCalled();
  expect(f.turns).toHaveLength(1);
  expect(await readdir(f.root)).toEqual([]);
});

it("investigates delivery evidence read-only and keeps review metadata out of proposals", async () => {
  await using f = await fixture();
  const review = {
    kind: "evidence",
    title: "Search scope changed",
    detail: "The branch checked direct links only.",
    decisionId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
  } as const;
  const subject = { goalId: goal.id, taskId: null };
  f.subjects[0] = { ...subject, review };
  const { sources: _sources, ...draft } = proposal;
  const answer = { ...draft, ...subject };
  const run = (proposal: object) => f.planIdle({ proposal });
  expect(await run(answer)).toEqual({
    action: "finish",
    requestId: goal.id,
    leaseId: goal.revision,
    commit: f.commit,
    proposal: answer,
  });
  const turn = f.turns[0] as { input: [{ text: string }] };
  expect(JSON.parse(turn.input[0].text).subjects).toEqual(f.subjects);
  expect(f.profiles).toEqual([planningProfile("review")]);
  expect(f.requestIds).toEqual([goal.id]);
  expect(f.harness).not.toHaveBeenCalled();
  expect(f.tools[0]).toMatchObject({
    result: { success: true, contentItems: [{ text: "1: Published." }] },
  });
  for (const tool of f.tools.slice(1))
    expect(tool).toMatchObject({ error: { code: -32601 } });
  // An evidence reference grants no authority to switch to a task subject.
  for (const invalid of [
    { ...answer, taskId: review.taskId },
    { ...answer, review },
  ])
    expect(await run(invalid)).toEqual({
      action: "failed",
      requestId: goal.id,
      leaseId: goal.revision,
    });
  expect(await readdir(f.root)).toEqual([]);
});

it("records only requirement citations read from the published code and tests in this turn", async () => {
  await using f = await fixture();
  f.subjects[0] = {
    goalId: goal.id,
    taskId: null,
    review: {
      kind: "evidence",
      title: "Deduplicate",
      detail: "Missing proof.",
    },
  };
  f.inspectionTargets.push({
    goalId: goal.id,
    text: "Deduplicate matches.",
    version: goal.id,
  });
  f.reads.push(
    { path: "search.ts", startLine: 2 },
    { path: "search.test.ts" },
    { path: "missing.ts" },
  );
  const supported = {
    target: 0,
    status: "supported",
    summary:
      "The implementation deduplicates results and the test expects a single match.",
    code: { path: "search.ts", line: 3 },
    test: { path: "search.test.ts", line: 1 },
  };
  const run = (...inspections: object[]) => f.planIdle({ inspections });
  expect(await run(supported)).toEqual({
    action: "finish",
    requestId: goal.id,
    leaseId: goal.revision,
    commit: f.commit,
    proposal: null,
    inspections: [supported],
  });
  const turn = f.turns[0] as { input: [{ text: string }] };
  expect(JSON.parse(turn.input[0].text).inspectionTargets).toEqual(
    f.inspectionTargets,
  );
  expect(turn).toMatchObject({
    outputSchema: {
      additionalProperties: false,
      required: ["proposal", "implementation", "noTask", "inspections"],
    },
  });
  const failed = {
    action: "failed",
    requestId: goal.id,
    leaseId: goal.revision,
  };
  for (const invalid of [
    { target: 1 },
    { code: { path: "search.ts", line: 1 } }, // Outside the returned excerpt.
    { code: { path: "search.ts", line: 2 } }, // Blank.
    { code: { path: "missing.ts", line: 1 } }, // Failed read.
    { test: supported.code },
    { test: null },
  ])
    expect(await run({ ...supported, ...invalid })).toEqual(failed);
  expect(await run(supported, supported)).toEqual(failed);
  f.reads.splice(1);
  expect(await run(supported)).toEqual(failed);
  const uncertain = {
    ...supported,
    test: null,
    status: "uncertain",
    summary: "No assertion inspected.",
  };
  expect(await run(uncertain)).toMatchObject({
    action: "finish",
    inspections: [uncertain],
  });
  f.inspectionTargets.length = 0;
  expect(await run(uncertain)).toEqual(failed);
  f.inspectionTargets.push({
    goalId: crypto.randomUUID(),
    text: "Unrelated requirement",
    version: goal.id,
  });
  const count = f.turns.length;
  expect(await run(uncertain)).toEqual(failed);
  expect(f.turns).toHaveLength(count);
  expect(await readdir(f.root)).toEqual([]);
}, 15_000);

it("only attaches the runner's own result to a read citation inside the checked case", async () => {
  await using f = await fixture();
  f.subjects[0] = {
    goalId: goal.id,
    taskId: null,
    review: {
      kind: "evidence",
      title: "Deduplicate",
      detail: "Missing proof.",
    },
  };
  f.inspectionTargets.push({
    goalId: goal.id,
    text: "Deduplicate matches.",
    version: goal.id,
  });
  f.reads.push({ path: "search.ts" }, { path: race.file });
  const check: CheckedCase = {
    id: "planning-race",
    result: "passed",
    firstLine: 1,
    lastLine: 3,
  };
  f.harness.mockResolvedValue([check]);
  const report = {
    target: 0,
    status: "supported",
    summary: "The test expects one match.",
    code: { path: "search.ts", line: 3 },
    test: { path: race.file, line: 2 },
  };
  const inspect = (inspection: object) =>
    f.planIdle({ inspections: [inspection] });
  expect(await inspect(report)).toMatchObject({
    action: "finish",
    commit: f.commit,
    inspections: [{ ...report, check }],
  });
  expect(f.harness).toHaveBeenCalledOnce();
  expect(f.harness).toHaveBeenCalledWith({
    checkout: expect.any(String),
    commit: f.commit,
    directory: expect.any(String),
    signal: expect.any(AbortSignal),
  });
  const turn = f.turns[0] as { input: [{ text: string }] };
  expect(JSON.parse(turn.input[0].text).fixtureChecks).toEqual([
    {
      file: race.file,
      title: race.title,
      firstLine: 1,
      lastLine: 3,
      result: "passed",
    },
  ]);
  for (const line of [1, 3, 4]) {
    const outside = { ...report, test: { path: race.file, line } };
    expect(await inspect(outside)).toEqual(
      expect.objectContaining({ action: "finish", inspections: [outside] }),
    );
  }
  expect(await inspect({ ...report, check })).toMatchObject({
    action: "failed",
  });
  for (const result of ["failed", "unavailable"] as const) {
    f.harness.mockResolvedValueOnce([{ ...check, result }]);
    expect(await inspect(report)).toMatchObject({
      action: "finish",
      inspections: [{ ...report, check: { ...check, result } }],
    });
  }
  f.target.orumaiRelease = false;
  f.harness.mockClear();
  expect(await inspect(report)).toEqual(
    expect.objectContaining({ action: "finish", inspections: [report] }),
  );
  expect(f.harness).not.toHaveBeenCalled();
  f.target.orumaiRelease = true;
  f.beforeReply.mockImplementationOnce(f.advanceBase);
  expect(await inspect(report)).toMatchObject({ action: "failed" });
  expect(await readdir(f.root)).toEqual([]);
}, 15_000);

it("checks local capacity before discovery and again after the read-only Codex usage probe", async () => {
  await using f = await fixture();
  f.hasCapacity.mockReturnValue(false);
  expect(await f.automaticWorker.start()).toBeUndefined();
  expect(f.automatic).toEqual([]);
  f.hasCapacity.mockReturnValue(true);
  expect(await f.automaticWorker.start()).toBeUndefined();
  expect(f.readUsage).not.toHaveBeenCalled();
  expect(f.close).not.toHaveBeenCalled();

  f.availability.idle = true;
  f.readUsage.mockImplementationOnce(async () => {
    f.hasCapacity.mockReturnValue(false);
    return usage;
  });
  expect(await f.automaticWorker.start()).toBeUndefined();
  expect(f.readUsage).toHaveBeenCalledWith({ excludeResetCreditDetails: true });
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.threads).toEqual([]);
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.automatic.map((request) => request.action)).toEqual([
    "check",
    "check",
    "check",
  ]);
});

it("waits for the last exhausted Codex window and rechecks permission after reset", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  const now = Math.floor(Date.now() / 1000);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  try {
    f.readUsage.mockResolvedValueOnce({
      ...usage,
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 100, resetsAt: now + 60 },
          secondary: { usedPercent: 100, resetsAt: now + 600 },
        },
      },
    });
    expect(await f.automaticWorker.start()).toBeUndefined();
    clock.mockReturnValue((now + 599) * 1000);
    expect(await f.automaticWorker.start()).toBeUndefined();
    expect(f.readUsage).toHaveBeenCalledTimes(1);
    expect(f.automatic).toHaveLength(2);
    clock.mockReturnValue((now + 600) * 1000);
    f.readUsage.mockResolvedValueOnce({
      ...usage,
      ordinaryUsageAllowed: false,
    });
    expect(await f.automaticWorker.start()).toBeUndefined();
    expect(f.readUsage).toHaveBeenCalledTimes(2);
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.threads).toEqual([]);

    clock.mockReturnValue((now + 660) * 1000);
    f.readUsage.mockResolvedValueOnce({ rateLimits: limits });
    expect(await f.planIdle(quiet)).toMatchObject({ action: "finish" });
    expect(f.turns).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it("backs off on unavailable usage without exposing account errors or reserving a turn", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  f.readUsage
    .mockRejectedValueOnce(new Error("private account data"))
    .mockResolvedValueOnce({ ...usage, ordinaryUsageAllowed: null })
    .mockResolvedValueOnce({ rateLimits: { primary: null, secondary: null } });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    let attemptAt = now;
    for (const delay of [60_000, 120_000, 240_000]) {
      clock.mockReturnValue(attemptAt);
      await expect(f.automaticWorker.start()).rejects.toThrow(
        /^Codex usage unavailable\. Automatic planning will retry\.$/,
      );
      attemptAt += delay;
      clock.mockReturnValue(attemptAt - 1);
      expect(await f.automaticWorker.start()).toBeUndefined();
    }
    expect(f.readUsage).toHaveBeenCalledTimes(3);
    expect(f.close).toHaveBeenCalledTimes(3);
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.threads).toEqual([]);
    clock.mockReturnValue(attemptAt);
    expect(await f.planIdle(quiet)).toMatchObject({ action: "finish" });
  } finally {
    clock.mockRestore();
  }
});

it("expires unused capacity and skips planning under new spend controls", async () => {
  await using f = await fixture();
  f.reserve.mockResolvedValueOnce(false);
  f.availability.idle = true;
  expect(await f.automaticWorker.start()).toBeUndefined();
  f.availability.idle = true;
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_001);
  try {
    f.readUsage.mockResolvedValueOnce({
      ...usage,
      rateLimits: { ...limits, spendControlReached: true },
    });
    expect(await f.automaticWorker.start()).toBeUndefined();
    expect(f.readUsage).toHaveBeenCalledTimes(2);
    expect(f.reserve).toHaveBeenCalledTimes(1);
    expect(f.threads).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

it("only probes the published ref on unchanged evidence without starting Codex", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  f.availability.changed = false;
  for (let wake = 0; wake < 2; wake++)
    expect(await f.automaticWorker.start()).toBeUndefined();
  const check = { action: "check", project: f.target.project };
  const exact = { ...check, commit: f.commit };
  expect(f.automatic).toEqual([check, exact, check, exact]);
  expect(f.readUsage).not.toHaveBeenCalled();
  expect(f.close).not.toHaveBeenCalled();
  expect(f.reserve).not.toHaveBeenCalled();
  expect(await readdir(f.root)).toEqual([]);
});

it("reuses a usage read after a lost reservation race but never across claimed turns", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  let files: string[] | undefined;
  f.reserve.mockImplementationOnce(async () => {
    files = await readdir(f.root, { recursive: true });
    return false;
  });
  expect(await f.automaticWorker.start()).toBeUndefined();
  expect(f.automatic.at(-1)).toMatchObject({
    action: "start",
    commit: f.commit,
  });
  expect(files).toEqual([]);
  expect(f.turns).toHaveLength(0);
  expect(await f.planIdle(quiet)).toMatchObject({ action: "finish" });
  expect(f.readUsage).toHaveBeenCalledTimes(1);
  expect(await f.planIdle(quiet)).toMatchObject({ action: "finish" });
  expect(f.readUsage).toHaveBeenCalledTimes(2);
  expect(f.turns).toHaveLength(2);
});

it("rejects a changed ref before sending an automatic turn to the planner", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  f.reserve.mockImplementationOnce(async () => {
    f.advanceBase();
    return true;
  });
  await (
    await f.automaticWorker.start()
  )?.done;
  expect(f.automatic.at(-1)).toMatchObject({ action: "failed" });
  expect(f.turns).toHaveLength(0);
});

it("discards an automatic result when the published base changes during the turn", async () => {
  await using f = await fixture();
  f.availability.idle = true;
  f.beforeReply.mockImplementationOnce(f.advanceBase);
  const { sources: _sources, ...draft } = proposal;
  f.replies.push({
    ...quiet,
    proposal: { ...draft, goalId: goal.id, taskId: null },
  });
  await (
    await f.automaticWorker.start()
  )?.done;
  expect(f.automatic.at(-1)).toEqual({
    action: "failed",
    requestId: goal.id,
    leaseId: goal.revision,
  });
  expect(await readdir(f.root)).toEqual([]);
});

const implementation = {
  complexity: "routine",
  productionChange: null,
  title: "Include direct files",
  rationale: "Support the approved search scope.",
  scope: "Include directly linked files.",
  exclusions: "Keep saved searches unchanged.",
  checks: ["Verify a shared file appears once."],
  requirementIndices: [],
  prerequisiteIds: [],
  sources: ["README.md"],
};

it("escalates discovery and unresolved failures without overthinking routine planning", async () => {
  await using f = await fixture();
  const taskId = crypto.randomUUID();
  const task = { id: taskId, title: "Deliver search", status: "not-started" };
  const attempt = {
    attempt: "implementation",
    runId: crypto.randomUUID(),
    startedAt: 1,
    finishedAt: 2,
    outcome: "failed",
  } as const;
  const prior = {
    ...proposal,
    id: crypto.randomUUID(),
    projectId: project.id,
    goalId: goal.id,
    createdAt: 1,
    updatedAt: 2,
    revision: crypto.randomUUID(),
    status: "answered",
    deferredUntil: null,
    events: [],
    commit: f.commit,
    approvedTaskId: taskId,
    deliveryAttempts: [attempt],
  } as const;
  const manual = { ...claim(), implementation: true };
  for (const request of [
    { ...manual, goal: { ...goal, brief: "" } },
    { ...manual, goal: { ...goal, title: "Design the storage architecture" } },
    { ...manual, goal: { ...goal, brief: "Review the code for consistency." } },
    { ...manual, goal: { ...goal, brief: "List architecture documents." } },
    { ...manual, tasks: [task], decisions: [prior] },
    { ...manual, tasks: [{ ...task, status: "canceled" }], decisions: [prior] },
  ]) {
    f.queue.push(request);
    f.replies.push({ ...quiet, proposal });
    await (await f.worker.start())!.done;
  }
  expect(f.profiles).toEqual([
    planningProfile("architecture"),
    planningProfile("architecture"),
    planningProfile("review"),
    planningProfile("planning"),
    planningProfile("diagnostic"),
    planningProfile("planning"),
  ]);
});

it("reserves automatic diagnostics for blockers that need investigation", async () => {
  await using f = await fixture();
  f.goals[0] = { ...goal, brief: "" };
  await f.planIdle(quiet);
  const taskId = crypto.randomUUID();
  f.goals[0] = { ...goal, taskIds: [taskId] };
  const title = "Search";
  f.subjects[0] = {
    goalId: goal.id,
    taskId,
    review: { kind: "blocker", taskId, title, detail: "Task blocked." },
  };
  for (const hold of ["approval", "prerequisites", null] as const) {
    f.tasks[0] = {
      id: taskId,
      title,
      description: "",
      revision: crypto.randomUUID(),
      status: "not-started",
      hold,
      latestRun: null,
      prerequisites: [],
    };
    await f.planIdle(quiet);
  }
  expect(f.profiles).toEqual([
    planningProfile("architecture"),
    planningProfile("planning"),
    planningProfile("planning"),
    planningProfile("diagnostic"),
  ]);
});

it("asks for a real choice when planning next steps, even without a release script", async () => {
  await using f = await fixture();
  const ask = async () => {
    f.queue.push({ ...claim(), implementation: true });
    f.replies.push({ ...quiet, proposal });
    await (await f.worker.start())!.done;
  };
  await ask();
  expect(f.results[0]).toMatchObject({
    outcome: "completed",
    commit: f.commit,
    proposal,
    reply: null,
  });
  expect(f.results[0]).not.toHaveProperty("implementation");
  f.beforeReply.mockImplementationOnce(f.advanceBase);
  await ask();
  expect(f.results[1]).toMatchObject({ outcome: "failed" });
});

it("can propose a task while inspecting a delivery in one idle turn", async () => {
  await using f = await fixture({
    "orumai:verify": "check",
    "orumai:deploy": "release",
  });
  const subject = { goalId: goal.id, taskId: null };
  f.subjects[0] = {
    ...subject,
    canDraft: true,
    review: {
      kind: "evidence",
      title: "Check search",
      detail: "Check direct files.",
    },
  };
  const prerequisite = crypto.randomUUID();
  f.tasks.push({
    id: prerequisite,
    title: "Confirm search scope",
    description: "",
    revision: crypto.randomUUID(),
    status: "not-started",
    hold: null,
    latestRun: null,
    prerequisites: [],
  });
  const text = "Include direct files.";
  f.goals[0] = { ...goal, requirements: [text] };
  f.inspectionTargets.push({ goalId: goal.id, version: goal.id, text });
  f.reads.push({ path: "search.ts" });
  const inspection = {
    target: 0,
    status: "gap",
    summary: "The search only deduplicates matches.",
    code: { path: "search.ts", line: 3 },
    test: null,
  };
  const draft = {
    ...subject,
    ...implementation,
    complexity: "complex",
    requirementIndices: [0],
    prerequisiteIds: [prerequisite],
    productionChange: "Remove obsolete search index.",
  };
  expect(
    await f.planIdle({ implementation: draft, inspections: [inspection] }),
  ).toEqual({
    action: "finish",
    requestId: goal.id,
    leaseId: goal.revision,
    commit: f.commit,
    proposal: null,
    implementation: { ...draft, releaseMode: "deploy" },
    inspections: [inspection],
  });
  expect(f.turns).toHaveLength(1);
  expect(f.profiles).toEqual([planningProfile("review")]);
  expect(f.results).toEqual([]);
  expect(await readdir(f.root)).toEqual([]);
});

it("only drafts against an eligible goal and validated project inputs when idle", async () => {
  await using f = await fixture({ "orumai:verify": "check" });
  const subject = { goalId: goal.id, taskId: null };
  const draft = { ...subject, ...implementation };
  const { productionChange: _unused, ...work } = draft;
  const plan = (fields: object = {}) =>
    f.planIdle({ implementation: { ...draft, ...fields } });
  expect(await plan()).toEqual({
    action: "finish",
    requestId: goal.id,
    leaseId: goal.revision,
    commit: f.commit,
    proposal: null,
    implementation: { ...work, releaseMode: "review" },
  });
  const failed = { action: "failed" };
  for (const invalid of [
    { complexity: undefined },
    { complexity: "ultra" },
    { goalId: crypto.randomUUID() },
    { releaseMode: "deploy" },
    { requirementIndices: [1] },
    { prerequisiteIds: [crypto.randomUUID()] },
  ])
    expect(await plan(invalid)).toMatchObject(failed);
  const noTask = {
    ...subject,
    reason: "satisfied",
    summary: "Search is complete.",
  };
  expect(await f.planIdle({ implementation: draft, noTask })).toMatchObject(
    failed,
  );
  f.subjects[0] = subject;
  expect(await plan()).toMatchObject(failed);
  f.subjects[0] = {
    ...subject,
    canDraft: false,
    review: {
      kind: "evidence",
      title: "Release",
      detail: "The release is unconfirmed.",
    },
  };
  expect(await plan()).toMatchObject(failed);
  f.subjects[0] = {
    ...subject,
    canDraft: true,
    review: {
      kind: "stale",
      title: "Older scope",
      detail: "The goal changed.",
    },
  };
  expect(await plan()).toMatchObject(failed);
  const taskId = crypto.randomUUID();
  f.subjects[0] = { ...subject, canDraft: true, taskId };
  expect(await plan({ taskId })).toMatchObject(failed);
  f.subjects[0] = { ...subject, canDraft: true };
  f.beforeReply.mockImplementationOnce(f.advanceBase);
  expect(await plan()).toMatchObject(failed);
}, 15_000);

it("records an idle hold or completion, stays quiet without progress and requires a release mode only for drafts", async () => {
  await using f = await fixture();
  const subject = { goalId: goal.id, taskId: null };
  const finish = {
    action: "finish",
    requestId: goal.id,
    leaseId: goal.revision,
    commit: f.commit,
    proposal: null,
  };
  for (const reason of ["satisfied", "blocked", "no-progress"]) {
    const noTask = { ...subject, reason, summary: "Published evidence." };
    expect(await f.planIdle({ noTask })).toEqual(
      reason === "no-progress" ? finish : { ...finish, noTask },
    );
  }
  expect(
    await f.planIdle({ implementation: { ...subject, ...implementation } }),
  ).toMatchObject({
    action: "failed",
  });
});

for (const releaseMode of ["review", "deploy"]) {
  it(`derives ${releaseMode} from the published manifest while drafting a task`, async () => {
    await using f = await fixture({
      "orumai:verify": "check",
      ...(releaseMode === "deploy" ? { "orumai:deploy": "ship" } : {}),
    });
    const task = {
      id: crypto.randomUUID(),
      title: "Confirm search rules",
      status: "not-started",
    };
    const draft = {
      ...implementation,
      complexity: releaseMode === "deploy" ? "exceptional" : "routine",
      productionChange:
        releaseMode === "deploy" ? "Remove the retired column." : null,
      prerequisiteIds: [task.id],
      requirementIndices: releaseMode === "review" ? [1] : [],
    };
    f.queue.push({
      ...claim(),
      implementation: true,
      goal: {
        ...goal,
        requirements: ["Keep saved searches.", "Include direct files."],
      },
      tasks: [task],
    });
    f.replies.push({ ...quiet, implementation: draft });
    await (await f.worker.start())!.done;
    const { productionChange, ...work } = draft;
    expect(f.results[0]).toMatchObject({
      outcome: "completed",
      commit: f.commit,
      implementation: {
        ...work,
        ...(productionChange && { productionChange }),
        releaseMode,
      },
      reply: null,
      proposal: null,
    });
    expect(f.turns[0]).toMatchObject({
      outputSchema: {
        additionalProperties: false,
        required: ["implementation", "proposal", "noTask"],
        properties: {
          implementation: {
            anyOf: expect.arrayContaining([
              expect.objectContaining({
                required: expect.arrayContaining(Object.keys(implementation)),
                additionalProperties: false,
              }),
            ]),
          },
        },
      },
    });
    expect(JSON.stringify(f.turns[0])).not.toContain("releaseMode");
    expect(f.profiles).toEqual([planningProfile("planning")]);
    expect(await readdir(f.root)).toEqual([]);
  });
}

it("returns a pinned reason for stopping without a task or a decision", async () => {
  await using f = await fixture({
    "orumai:verify": "check",
    "orumai:deploy": "ship",
  });
  for (const [reason, summary] of [
    ["satisfied", "The published search.ts already deduplicates matches."],
    [
      "blocked",
      "The index is unavailable until the external importer finishes.",
    ],
    ["no-progress", "An existing task covers the remaining work."],
  ]) {
    const request = { ...claim(), implementation: true };
    const noTask = { reason, summary };
    f.queue.push(request);
    f.replies.push({ ...quiet, noTask });
    await (await f.worker.start())!.done;
    expect(f.results.at(-1)).toEqual({
      outcome: "completed",
      requestId: request.requestId,
      leaseId: request.leaseId,
      commit: f.commit,
      proposal: null,
      reply: null,
      noTask,
    });
  }
  expect(await readdir(f.root)).toEqual([]);
}, 15_000);

it("rejects ambiguous answers, invented or duplicate scope, and stale no-task notes", async () => {
  await using f = await fixture({ "orumai:verify": "check" });
  const noTask = { reason: "blocked", summary: "Private assessment." };
  const inspect = async (reply: object) => {
    f.queue.push({
      ...claim(),
      implementation: true,
      goal: { ...goal, requirements: ["Include direct files."] },
    });
    f.replies.push({ ...quiet, ...reply });
    await (await f.worker.start())!.done;
    expect(f.results.at(-1)).toMatchObject({ outcome: "failed" });
  };
  await inspect({ implementation, noTask });
  await inspect({ implementation, proposal });
  await inspect({ proposal, noTask });
  await inspect(quiet);
  await inspect({
    implementation: null,
    noTask: { ...noTask, releaseMode: "deploy" },
  });
  for (const requirementIndices of [[1], [-1], [0, 0], undefined]) {
    await inspect({
      implementation: { ...implementation, requirementIndices },
      noTask: null,
    });
  }
  f.beforeReply.mockImplementationOnce(f.advanceBase);
  await inspect({ implementation: null, noTask });
  expect(JSON.stringify(f.results)).not.toContain(noTask.summary);
  expect(await readdir(f.root)).toEqual([]);
}, 15_000);

it("rejects invented prerequisites, model-supplied release modes and unsupported repositories", async () => {
  await using f = await fixture({ "orumai:verify": "check" });
  for (const reply of [
    { ...implementation, prerequisiteIds: [crypto.randomUUID()] },
    { ...implementation, releaseMode: "deploy" },
  ]) {
    f.queue.push({ ...claim(), implementation: true });
    f.replies.push({ ...quiet, implementation: reply });
    await (await f.worker.start())!.done;
  }
  expect(f.results).toMatchObject([
    { outcome: "failed" },
    { outcome: "failed" },
  ]);
  await using unsupported = await fixture();
  unsupported.queue.push({ ...claim(), implementation: true });
  unsupported.replies.push({ ...quiet, implementation });
  await (await unsupported.worker.start())!.done;
  expect(unsupported.results[0]).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("release mode"),
  });
  expect(unsupported.turns).toHaveLength(1);
}, 15000);
