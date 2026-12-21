import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { vi } from "vitest";
import type { DecisionsSnapshot } from "./decisions-contract.ts";
import { FocusDecision, view } from "./decisions-view.ts";
import { initial, update, type Message, type Model } from "./decisions.ts";
import { routeScene } from "./route-view-test-support.ts";
import { tasksPath } from "./tasks-contract.ts";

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
        if (status === "failed") {
          scene.click(button("Try again")).emitted({
            action: "retry",
            jobId: job.requestId,
          });
        } else scene.expect(button("Try again")).toBeAbsent();
      }
    }),
);
