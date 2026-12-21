import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { vi } from "vitest";
import type {
  Decision,
  DecisionsSnapshot,
  Implementation,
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

it.effect("explains whether saving a direction requests a draft", () =>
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
    withDraft
      .click(button("Save direction"))
      .emitted({ ...answer, draftTask: true });
    const withoutDraft = yield* routeScene(route, {
      ...pilot,
      draftTask: false,
    });
    withoutDraft.expect(detail).toHaveText(/No tasks start/);
    withoutDraft.click(button("Save direction")).emitted(answer);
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
        scene.expect(button("Ask Oru to propose a decision")).toBeDisabled();
        scene.expect(button("Ask Oru for a task proposal")).toBeDisabled();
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
          "Ask Oru for a task proposal",
        ])
          scene.expect(button(name)).toBeAbsent();
      }
    }),
);

it.effect(
  "requests one draft from Plan or an answered direction without approving work",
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
        scene.click(button("Ask Oru for a task proposal")).emitted({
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
        .click(button("Ask Oru for a task proposal"))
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
