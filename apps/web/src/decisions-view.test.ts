import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { vi } from "vitest";
import type {
  Decision,
  DecisionsSnapshot,
  Implementation,
  RequirementInspection,
} from "./decisions-contract.ts";
import { FocusDecision, view } from "./decisions-view.ts";
import { initial, update, type Message, type Model } from "./decisions.ts";
import { routeScene } from "./route-view-test-support.ts";
import { taskProjectPath, tasksPath } from "./tasks-contract.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const route = {
  update: (before: Model, message: Message) => {
    const { model } = update(before, message);
    if (!model.attempt) return { model };
    const { requestId: _, ...outMessage } = model.attempt;
    return { model, outMessage };
  },
  view: (model: Model, h: Html.H<Message>) =>
    view(model, { screenSwitcher: () => null }, h),
};
const button = (name: string) => HtmlLocator.role("button", { name });
const empty: DecisionsSnapshot = {
  projects: [],
  goals: [],
  tasks: [],
  planning: [],
  decisions: [],
};
const projectId = crypto.randomUUID();
const goalId = crypto.randomUUID();
const id = crypto.randomUUID();
const record = {
  projectId,
  createdAt: 1,
  updatedAt: 1,
  revision: crypto.randomUUID(),
};
const data: DecisionsSnapshot = {
  ...empty,
  projects: [
    {
      id: projectId,
      name: "Library",
      repositoryUrl: "https://github.com/example/library",
      baseBranch: "main",
    },
  ],
  goals: [
    {
      ...record,
      id: goalId,
      title: "Improve search",
      brief: "",
      taskIds: [],
      requirements: [],
      horizon: "now",
    },
  ],
  decisions: [
    {
      ...record,
      id,
      goalId,
      status: "open",
      question: "Search annotations?",
      rationale: "Authors need to find notes.",
      options: ["Include notes", "Only search titles"],
      recommended: 0,
      sources: [],
      events: [],
      commit: null,
      deferredUntil: null,
    },
  ],
};
const selected = {
  ...initial,
  accountId: "owner",
  selectedId: id,
  choice: 0,
  data,
};

it.effect("links to Tasks when the owner has no eligible projects", () =>
  Effect.gen(function* () {
    const scene = yield* routeScene(route, { ...initial, data: empty });
    scene
      .expect(HtmlLocator.role("link", { name: "Open Tasks" }))
      .toHaveAttribute("href", tasksPath);
    scene.expect(button("Add goal")).toBeAbsent();
  }),
);

it.effect("protects a discussion draft from being lost when deciding", () =>
  Effect.gen(function* () {
    const scene = yield* routeScene(route, selected);
    scene
      .click(button("Discuss"))
      .expectMount(FocusDecision())
      .type(HtmlLocator.label("Discuss with Oru"), "What about permissions?");
    for (const name of ["Save direction", "Defer until tomorrow", "Decline"])
      scene.expect(button(name)).toBeDisabled();
    scene.expect(button("Send to Oru")).toBeDisabled(false);
    scene
      .click(button("Discard message"))
      .expect(button("Save direction"))
      .toBeDisabled(false);
  }),
);

it.effect("keeps a typed answer visible and saves it with a preset", () =>
  Effect.gen(function* () {
    const scene = yield* routeScene(route, selected);
    const answer = "Only for their authors.";
    scene.click(HtmlLocator.role("radio", { name: "Write my own answer" }));
    scene.expect(button("Save direction")).toBeDisabled();
    scene.type(HtmlLocator.label("Your answer"), answer);
    scene.click(HtmlLocator.role("radio", { name: /Include notes/ }));
    scene
      .expect(HtmlLocator.label("Additional context for your answer"))
      .toHaveValue(answer);
    scene.click(button("Save direction")).emitted({
      action: "answer",
      decisionId: id,
      revision: record.revision,
      choice: 0,
      text: answer,
    });
  }),
);

it.effect("explains whether saving a direction requests planning", () =>
  Effect.gen(function* () {
    const detail = HtmlLocator.role("region", { name: "Decision details" });
    const pilot = {
      ...selected,
      data: {
        ...data,
        automaticPlanning: [
          { projectId, enabled: true, revision: crypto.randomUUID() },
        ],
      },
    };
    const answer = {
      action: "answer" as const,
      decisionId: id,
      revision: record.revision,
      choice: 0,
      text: "",
    };
    const withDraft = yield* routeScene(route, pilot);
    withDraft.expect(detail).toHaveText(/one read-only turn/);
    withDraft.expect(detail).toHaveText(/task or ask a question/);
    withDraft
      .click(button("Save direction"))
      .emitted({ ...answer, draftTask: true });
    const withoutDraft = yield* routeScene(route, {
      ...pilot,
      draftTask: false,
    });
    withoutDraft.expect(detail).toHaveText(/No tasks start/);
    withoutDraft.click(button("Save direction")).emitted(answer);
    const review = yield* routeScene(route, {
      ...pilot,
      data: {
        ...pilot.data,
        decisions: [
          { ...data.decisions[0]!, productionReview: crypto.randomUUID() },
        ],
      },
    });
    review
      .expect(HtmlLocator.role("button", { name: /Production review/ }))
      .toHaveAttribute("aria-current", "page");
    review.expect(detail).toHaveText(/No tasks start/);
    review.click(button("Save direction")).emitted(answer);
  }),
);

it.effect(
  "prevents duplicate planning requests and exposes retry on a failed request",
  () =>
    Effect.gen(function* () {
      for (const status of ["queued", "active", "failed"] as const) {
        const job = {
          requestId: crypto.randomUUID(),
          goalId,
          decisionId: null,
          status,
          error: null,
        };
        const scene = yield* routeScene(route, {
          ...initial,
          tab: "plan",
          selectedId: goalId,
          data: { ...data, planning: [job] },
        });
        if (status === "active")
          scene.expect(Locator.text("Oru is planning next steps…")).toExist();
        scene.expect(button("Plan next steps")).toBeDisabled();
        if (status === "failed") {
          scene.click(button("Try again")).emitted({
            action: "retry",
            jobId: job.requestId,
          });
        } else scene.expect(button("Try again")).toBeAbsent();
      }
    }),
);

const question = data.decisions[0]!;
const draft: Implementation = {
  title: "Index annotations",
  scope: "Find notes by title.",
  exclusions: "Leave shared notes out.",
  checks: ["Search for a private note."],
  prerequisites: [],
  directions: [],
  goalRevision: record.revision,
  repositoryUrl: data.projects[0]!.repositoryUrl,
  baseBranch: "main",
  releaseMode: "review",
};
const proposal: Decision = {
  ...question,
  question: draft.title,
  implementation: draft,
  commit: "d".repeat(40),
};

const review = HtmlLocator.role("group", { name: "Backlog review" });
const plan = { ...selected, tab: "plan" as const, selectedId: goalId };

it.effect("explains when Oru plans before enabling it", () =>
  Effect.gen(function* () {
    const scene = yield* routeScene(route, {
      ...selected,
      data: {
        ...data,
        automaticPlanning: [{ projectId, enabled: false, revision: null }],
      },
    });
    scene
      .expect(Locator.text("When the queue runs low and Codex has capacity"))
      .toExist();
    scene.click(button("Enable automatic planning for Library")).emitted({
      action: "setAutomaticPlanning",
      projectId,
      enabled: true,
      revision: null,
    });
  }),
);

it.effect(
  "reviews an open Oru question or task instead of requesting another plan",
  () =>
    Effect.gen(function* () {
      const asked = { ...question, commit: proposal.commit };
      for (const [decision, reviewLabel, nextAction] of [
        [asked, "Review question", "Save direction"],
        [proposal, "Review task proposal", "Queue for branch review"],
      ] as const) {
        const scene = yield* routeScene(route, {
          ...plan,
          data: { ...data, decisions: [decision] },
        });
        scene.expect(button("Plan next steps")).toBeAbsent();
        scene.click(button(reviewLabel)).expectMount(FocusDecision());
        scene.expect(button(nextAction)).toBeDisabled(false);
      }
      for (const decision of [question, { ...asked, createdAt: 0 }]) {
        const scene = yield* routeScene(route, {
          ...plan,
          data: { ...data, decisions: [decision] },
        });
        scene.expect(button("Plan next steps")).toBeDisabled(false);
      }
    }),
);

it.effect(
  "supports blocking and resuming from Edit goal without dropping links",
  () =>
    Effect.gen(function* () {
      const status = HtmlLocator.label("Goal status", { exact: false });
      const reason = HtmlLocator.label("Reason (optional)");
      const taskId = crypto.randomUUID();
      const linked = { ...data.goals[0]!, taskIds: [taskId] };
      const scene = yield* routeScene(route, {
        ...plan,
        data: { ...data, goals: [linked] },
      });
      scene
        .click(button("Edit goal"))
        .expectMount(FocusDecision())
        .expect(status)
        .toHaveValue("active");
      scene.expect(reason).toBeAbsent();
      scene.change(status, "blocked").type(reason, "Awaiting access.");
      const update = {
        action: "updateGoal" as const,
        goalId,
        revision: record.revision,
        title: linked.title,
        horizon: linked.horizon,
        brief: "",
        requirements: [],
        taskIds: [taskId],
      };
      scene.click(button("Save goal")).emitted({
        ...update,
        state: "blocked",
        stateReason: "Awaiting access.",
      });
      const paused = {
        ...data,
        goals: [
          {
            ...linked,
            state: "blocked" as const,
            stateReason: "Awaiting access.",
          },
        ],
      };
      const view = yield* routeScene(route, { ...plan, data: paused });
      view
        .expect(HtmlLocator.role("region", { name: "Plan details" }))
        .toHaveText(/Awaiting access/);
      view.expect(button("Plan next steps")).toBeAbsent();
      view.expect(button("Add question")).toBeAbsent();
      view
        .click(button("Edit goal"))
        .expectMount(FocusDecision())
        .expect(reason)
        .toHaveValue("Awaiting access.");
      view
        .change(status, "active")
        .click(button("Save goal"))
        .emitted({ ...update, state: "active" });
    }),
);

it.effect(
  "preserves pending decisions on closed goals for dismissal only",
  () =>
    Effect.gen(function* () {
      for (const decision of [question, proposal]) {
        const scene = yield* routeScene(route, {
          ...selected,
          tab: "history",
          data: {
            ...data,
            decisions: [decision],
            goals: [{ ...data.goals[0]!, state: "achieved" }],
          },
        });
        scene
          .expect(
            HtmlLocator.role("button", { name: /On hold · Goal achieved/ }),
          )
          .toHaveAttribute("aria-current", "page");
        for (const caption of [
          "Discuss",
          "Queue for branch review",
          "Save direction",
          "Reconsider",
          "Plan next steps",
        ]) {
          scene.expect(button(caption)).toBeAbsent();
        }
        scene.click(button("Decline")).emitted({
          action: "decline",
          decisionId: decision.id,
          revision: decision.revision,
        });
      }
    }),
);

it.effect(
  "explains a planning note and offers a fresh review on the active goal",
  () =>
    Effect.gen(function* () {
      const note = {
        reason: "no-progress" as const,
        summary: "A review would repeat the existing rehearsal.",
        commit: "b".repeat(40),
      };
      const scene = yield* routeScene(route, {
        ...plan,
        data: { ...data, goals: [{ ...data.goals[0]!, planningNote: note }] },
      });
      const info = HtmlLocator.role("region", {
        name: "Oru found no useful next step",
      });
      scene.expect(info).toHaveText(/existing rehearsal/);
      scene.expect(info).toHaveText(/bbbbbbbb/);
      scene
        .expect(info)
        .toHaveText(/Automatic planning for this goal is paused/);
      scene.expect(button("Try again")).toBeAbsent();
      scene
        .click(button("Plan next steps"))
        .emitted({ action: "implement", goalId, revision: record.revision });
    }),
);

it.effect(
  "shows the selected requirements before approval and distinguishes an empty scope",
  () =>
    Effect.gen(function* () {
      const targeted = { text: "Search linked files", version: goalId };
      const other = { text: "Search attached files", version: goalId };
      for (const requirements of [[targeted], []]) {
        const implementation = {
          ...draft,
          reviewedRequirements: requirements,
          requirementIndices: requirements.length ? [0] : [],
        };
        const snapshot = {
          ...data,
          goals: [
            { ...data.goals[0]!, requirements: [targeted.text, other.text] },
          ],
          decisions: [{ ...proposal, implementation }],
        };
        const scene = yield* routeScene(route, { ...selected, data: snapshot });
        const scope = HtmlLocator.role("region", {
          name: "Requirements in scope",
        });
        scene
          .expect(scope)
          .toHaveText(
            requirements.length
              ? /Search linked files/
              : /no specific goal requirements/,
          );
        scene.expect(button("Queue for branch review")).toBeDisabled(false);
      }
    }),
);

it.effect("shows a collapsed review only when a goal needs attention", () =>
  Effect.gen(function* () {
    const current = yield* routeScene(route, {
      ...plan,
      data: { ...data, decisions: [proposal] },
    });
    current.expect(review).toBeAbsent();

    const stale = yield* routeScene(route, {
      ...plan,
      data: {
        ...data,
        projects: [{ ...data.projects[0]!, baseBranch: "trunk" }],
        decisions: [proposal],
      },
    });
    stale.expect(review).toHaveText(/1 stale proposal/);
    stale
      .expect(HtmlLocator.role("button", { name: /View proposal/ }))
      .toBeAbsent();
    stale
      .click(
        HtmlLocator.role("button", { name: /View proposal/, hidden: true }),
      )
      .expectMount(FocusDecision());
    stale
      .expect(HtmlLocator.role("region", { name: "Decision details" }))
      .toHaveText(/The repository or base branch changed/);
    stale.expect(button("Queue for branch review")).toBeAbsent();
  }),
);

it.effect(
  "links a blocker to its task and an evidence gap to its approval in History",
  () =>
    Effect.gen(function* () {
      const taskId = crypto.randomUUID();
      const task = { id: taskId, projectId, title: draft.title };
      const text = "Search annotations by title.";
      const snapshot: DecisionsSnapshot = {
        ...data,
        goals: [
          {
            ...data.goals[0]!,
            taskIds: [taskId],
            requirements: [text],
            requirementVersions: [{ text, version: crypto.randomUUID() }],
          },
        ],
        decisions: [
          {
            ...proposal,
            implementation: {
              ...draft,
              reviewedRequirements: [{ text, version: crypto.randomUUID() }],
            },
            approvedTaskId: taskId,
            status: "answered",
            events: [{ kind: "approve", text: "", at: 2, choice: null }],
          },
        ],
      };
      const blocked = yield* routeScene(route, {
        ...plan,
        data: {
          ...snapshot,
          tasks: [{ ...task, status: "not-started", hold: "approval" }],
        },
      });
      blocked.expect(review).toHaveText(/1 blocker/);
      blocked
        .expect(HtmlLocator.role("link", { name: /Open task/, hidden: true }))
        .toHaveAttribute("href", taskProjectPath(projectId, taskId));

      const completed = yield* routeScene(route, {
        ...plan,
        data: { ...snapshot, tasks: [{ ...task, status: "completed" }] },
      });
      completed.expect(review).toHaveText(/Check delivery evidence/);
      completed.expect(review).toHaveText(/Search annotations by title/);
      completed
        .click(
          HtmlLocator.role("button", { name: /View in History/, hidden: true }),
        )
        .expectMount(FocusDecision());
      completed.expect(HtmlLocator.label("Search history")).toHaveValue("");
      completed
        .expect(HtmlLocator.role("region", { name: "Reviewed requirements" }))
        .toHaveText(/Earlier version/);
      completed
        .expect(HtmlLocator.role("region", { name: "Reviewed requirements" }))
        .toHaveText(/whole goal for context/);
    }),
);

it.effect(
  "shows a source review for a legacy requirement and links the exact inspected revision",
  () =>
    Effect.gen(function* () {
      const inspection: RequirementInspection = {
        text: "Search annotations by title.",
        version: goalId,
        status: "supported",
        summary: "The title is indexed and matched in the search test.",
        code: { path: "src/private notes.ts", line: 5 },
        test: { path: "src/search.test.ts", line: 26 },
        commit: "d".repeat(40),
        at: 3,
        current: true,
      };
      const goal = { ...data.goals[0]!, requirements: [inspection.text] };
      const scene = yield* routeScene(route, {
        ...plan,
        data: {
          ...data,
          goals: [{ ...goal, inspections: [inspection] }],
          projects: [
            {
              ...data.projects[0]!,
              repositoryUrl: "git@github.com:dpeek/orumai.git",
            },
          ],
        },
      });
      const details = HtmlLocator.role("group", {
        name: `Code review · ${inspection.text}`,
      });
      scene
        .expect(details)
        .toHaveText(/Code and tests support this requirement/);
      scene
        .expect(details)
        .toHaveText(/No test result or deployment is linked to this review/);
      const blob = `https://github.com/dpeek/orumai/blob/${inspection.commit}/src/`;
      scene
        .expect(HtmlLocator.role("link", { name: /Code · src/ }))
        .toBeAbsent();
      scene
        .expect(HtmlLocator.role("link", { name: /Code · src/, hidden: true }))
        .toHaveAttribute("href", blob + "private%20notes.ts#L5");
      scene
        .expect(HtmlLocator.role("link", { name: /Test · src/, hidden: true }))
        .toHaveAttribute("href", blob + "search.test.ts#L26");

      const earlier = yield* routeScene(route, {
        ...plan,
        data: {
          ...data,
          goals: [
            { ...goal, inspections: [{ ...inspection, current: false }] },
          ],
        },
      });
      earlier.expect(details).toHaveText(/Earlier code review · dddddddd/);
      earlier.expect(details).toHaveText(/src\/search\.test\.ts#L26/);
      earlier
        .expect(HtmlLocator.role("link", { name: /Test · src/, hidden: true }))
        .toBeAbsent();
    }),
);

it.effect(
  "separates source support, the pinned Worker test and deployment evidence",
  () =>
    Effect.gen(function* () {
      const text = "Only one runner can plan at a time.";
      const details = HtmlLocator.role("group", {
        name: `Code review · ${text}`,
      });
      const review = HtmlLocator.role("group", { name: "Backlog review" });
      for (const [result, current] of [
        ["passed", true],
        ["failed", true],
        ["unavailable", true],
        ["failed", false],
      ] as const) {
        const inspection: RequirementInspection = {
          text,
          version: goalId,
          status: "supported",
          summary: "The claim reserves a single turn.",
          code: { path: "apps/web/src/server/automatic-planning.ts", line: 15 },
          test: { path: "apps/web/src/server/decisions.test.ts", line: 1684 },
          check: { id: "planning-race", result },
          commit: "d".repeat(40),
          at: 3,
          current,
        };
        const scene = yield* routeScene(route, {
          ...plan,
          data: {
            ...data,
            goals: [
              {
                ...data.goals[0]!,
                requirements: [text],
                inspections: [inspection],
              },
            ],
            projects: [
              {
                ...data.projects[0]!,
                repositoryUrl: "git@github.com:dpeek/orumai.git",
              },
            ],
          },
        });
        const source = current ? "Supported in code" : "Earlier code review";
        scene
          .expect(details)
          .toHaveText(
            new RegExp(`${source} · Worker test ${result} · dddddddd`),
          );
        scene.expect(details).toHaveText(/Concurrent planning by two runners/);
        scene
          .expect(details)
          .toHaveText(
            result === "unavailable"
              ? /The test result was unavailable. No deployment was checked/
              : /tested the Worker with an in-memory database. No deployment was checked/,
          );
        scene
          .expect(
            HtmlLocator.role("link", { name: /Test · apps/, hidden: true }),
          )
          .toHaveAttribute(
            "href",
            `https://github.com/dpeek/orumai/blob/${inspection.commit}/apps/web/src/server/decisions.test.ts#L1684`,
          );
        if (current && result === "failed")
          scene.expect(review).toHaveText(/Worker test failed/);
        else scene.expect(review).toBeAbsent();
      }
    }),
);

it.effect(
  "shows a blocked claim with a log reference and no duplicate approval or retry action",
  () =>
    Effect.gen(function* () {
      const taskId = crypto.randomUUID();
      const reference = crypto.randomUUID();
      for (const tab of ["needs", "history"] as const) {
        const scene = yield* routeScene(route, {
          ...selected,
          tab,
          data: {
            ...data,
            decisions: [
              {
                ...proposal,
                approvedTaskId: taskId,
                status: "answered",
                events: [{ kind: "approve", text: "", at: 2, choice: null }],
              },
            ],
            tasks: [
              {
                id: taskId,
                projectId,
                title: draft.title,
                status: "not-started",
                claimFailure: { kind: "depth", at: 3, attempts: 2, reference },
              },
            ],
          },
        });
        const detail = HtmlLocator.role("region", { name: "Approved task" });
        scene
          .expect(
            HtmlLocator.role("button", {
              name: /Approved · blocked before start/,
            }),
          )
          .toHaveAttribute("aria-current", "page");
        scene.expect(detail).toHaveText(/D1’s expression depth limit/);
        scene.expect(detail).toHaveText(/2 failed attempts/);
        scene.expect(detail).toHaveText(new RegExp(reference));
        scene
          .expect(HtmlLocator.role("link", { name: draft.title }))
          .toHaveAttribute("href", taskProjectPath(projectId, taskId));
        for (const name of [
          "Queue for branch review",
          "Reconsider",
          "Try again",
          "Plan next steps",
        ])
          scene.expect(button(name)).toBeAbsent();
      }
    }),
);

it.effect(
  "offers one planning action from Plan or an answered direction without approving work",
  () =>
    Effect.gen(function* () {
      const answered: Decision = {
        ...question,
        status: "answered",
        events: [{ kind: "answer", text: "", at: 2, choice: 0 }],
      };
      for (const tab of ["plan", "history"] as const) {
        const scene = yield* routeScene(route, {
          ...selected,
          tab,
          selectedId: tab === "plan" ? goalId : id,
          data: { ...data, decisions: [answered] },
        });
        scene.expect(button("Ask Oru to propose a decision")).toBeAbsent();
        scene.expect(button("Ask Oru for a task proposal")).toBeAbsent();
        scene.click(button("Plan next steps")).emitted({
          action: "implement",
          goalId,
          revision: record.revision,
        });
      }
    }),
);

it.effect(
  "shows the exact task and only the release action the proposal allows",
  () =>
    Effect.gen(function* () {
      for (const releaseMode of ["review", "deploy"] as const) {
        const implementation = { ...draft, releaseMode };
        const scene = yield* routeScene(route, {
          ...selected,
          data: { ...data, decisions: [{ ...proposal, implementation }] },
        });
        const review = "Queue for branch review";
        const deploy = "Queue and deploy after checks";
        scene.expect(button("Save direction")).toBeAbsent();
        scene
          .expect(button(releaseMode === "review" ? deploy : review))
          .toBeAbsent();
        scene
          .expect(HtmlLocator.role("region", { name: "Scope" }))
          .toHaveText(/Find notes by title/);
        scene
          .expect(HtmlLocator.role("region", { name: "Out of scope" }))
          .toHaveText(/Leave shared notes out/);
        scene
          .expect(HtmlLocator.role("region", { name: "Acceptance checks" }))
          .toHaveText(/Search for a private note/);
        const approve = button(releaseMode === "review" ? review : deploy);
        scene
          .click(button("Discuss"))
          .expectMount(FocusDecision())
          .type(HtmlLocator.label("Discuss with Oru"), "Can this wait?");
        scene.expect(approve).toBeDisabled();
        scene.click(button("Discard message")).click(approve).emitted({
          action: "approve",
          decisionId: id,
          revision: record.revision,
        });
      }
    }),
);

it.effect(
  "offers to refresh a stale draft and links a completed approval to its latest run",
  () =>
    Effect.gen(function* () {
      const stale = yield* routeScene(route, {
        ...selected,
        data: {
          ...data,
          projects: [{ ...data.projects[0]!, baseBranch: "trunk" }],
          decisions: [proposal],
        },
      });
      stale.expect(button("Queue for branch review")).toBeAbsent();
      stale
        .click(button("Plan next steps"))
        .emitted({ action: "implement", goalId, revision: record.revision });
      const taskId = crypto.randomUUID();
      const reviewUrl = "https://github.com/example/library/tree/review";
      const snapshot: DecisionsSnapshot = {
        ...data,
        goals: [{ ...data.goals[0]!, taskIds: [taskId] }],
        decisions: [
          {
            ...proposal,
            approvedTaskId: taskId,
            status: "answered",
            events: [{ kind: "approve", text: "", at: 2, choice: null }],
          },
        ],
        tasks: [
          {
            id: taskId,
            projectId,
            title: draft.title,
            status: "in-review",
            latestRun: {
              id: crypto.randomUUID(),
              phase: "finished",
              startedAt: 3,
              updatedAt: 4,
              finishedAt: 4,
              expiresAt: null,
              outcome: "published",
              summary: null,
              reason: null,
              reviewUrl,
              deploymentUrl: null,
            },
          },
        ],
      };
      for (const tab of ["plan", "history"] as const) {
        const scene = yield* routeScene(route, {
          ...selected,
          tab,
          selectedId: tab === "plan" ? goalId : id,
          data: snapshot,
        });
        scene.expect(button("Queue for branch review")).toBeAbsent();
        scene.expect(button("Reconsider")).toBeAbsent();
        scene
          .expect(HtmlLocator.role("link", { name: draft.title }))
          .toHaveAttribute("href", taskProjectPath(projectId, taskId));
        if (tab === "history")
          scene
            .expect(HtmlLocator.role("link", { name: "View review branch" }))
            .toHaveAttribute("href", reviewUrl);
      }
    }),
);
