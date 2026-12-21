import { FocusDetail } from "./item-detail.ts";
import { it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Html } from "effect/ui/html";
import { routeScene } from "./route-view-test-support.ts";
import { workspaceProjectTasks } from "./collection-view.ts";
import { ProjectDetail, projectFormScreen } from "./project-detail.ts";
import * as Projects from "./task-projects.ts";
import { projectDetailView } from "./tasks-view.ts";
import { taskProjectPath } from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";

vi.mock("@orumai/ui", async (original) => {
  const { testDetailToolbar } = await import("./route-view-test-support.ts");
  return testDetailToolbar(await original<typeof import("@orumai/ui")>());
});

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

const project = {
  id: crypto.randomUUID(),
  name: "Release",
  description: "Ready for review",
  repositoryUrl: "https://example.test/release.git",
  baseBranch: "main",
};

const pane = {
  update: (model: Tasks.Model, message: Tasks.Message) => ({
    ...Tasks.update(model, message),
    outMessage:
      message._tag === "GotProjectMessage" ? message.message : undefined,
  }),
  view: (model: Tasks.Model, h: Html.H<Tasks.Message>) =>
    projectDetailView(
      model,
      {
        id: project.id,
        related: (id, collections) =>
          h.section
            .attr("aria-label", "Related")
            .children(id, collections ?? []),
        navigation: () =>
          h.a.attr("href", "/results").children("Back to results"),
        href: (id) => `/results#${id}`,
      },
      h,
    ),
};

it.effect(
  "embeds the selected project's editable details independently of the Tasks list",
  () =>
    Effect.gen(function* () {
      const previousProject = {
        ...project,
        id: crypto.randomUUID(),
        name: "Previous project",
      };
      {
        const scene = yield* routeScene(pane, {
          ...Tasks.initial,
          accountId: "member",
          projectId: previousProject.id,
          projects: {
            ...Tasks.initial.projects,
            projects: [previousProject, project],
          },
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(HtmlLocator.role("link", { name: "Back to results" }))
          .toHaveAttribute("href", "/results");
        scene
          .expect(HtmlLocator.role("link", { name: "View project tasks" }))
          .toHaveAttribute("href", taskProjectPath(project.id));
        scene
          .expect(HtmlLocator.label("Related"))
          .toHaveText(new RegExp(project.id));
        scene
          .expect(HtmlLocator.label("Related"))
          .toHaveText(new RegExp("file"));
      }
    }),
);

it.effect(
  "keeps navigation available while project data loads or needs a retry",
  () =>
    Effect.gen(function* () {
      for (const loadError of [false, true]) {
        const scene = yield* routeScene(pane, {
          ...Tasks.initial,
          accountId: "member",
          projects: { ...Tasks.initial.projects, loadError },
        });
        scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
        scene
          .expect(HtmlLocator.role("link", { name: "Back to results" }))
          .toExist();
        scene
          .expect(HtmlLocator.role("button", { name: "Edit project" }))
          .toBeAbsent();
        scene
          .expect(Locator.text(loadError ? "Retry" : "Loading project…"))
          .toExist();
      }
    }),
);

it.effect("keeps a shared project's tasks in its workspace", () =>
  Effect.gen(function* () {
    const source = {
      workspaceId: crypto.randomUUID(),
      accessRevision: "a".repeat(32),
      initial: false,
      writable: true,
    };
    const shared = {
      ...project,
      repositoryUrl: "https://github.com/example/release.git",
    };
    {
      const scene = yield* routeScene(pane, {
        ...Tasks.initial,
        accountId: "owner",
        source,
        projects: { ...Tasks.initial.projects, projects: [shared] },
      });
      scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
      scene
        .expect(HtmlLocator.role("link", { name: "View project tasks" }))
        .toHaveAttribute(
          "href",
          workspaceProjectTasks({
            workspaceId: source.workspaceId,
            id: project.id,
          }),
        );
    }
  }),
);

it.effect(
  "renders a shared project's details and routes edit actions to its project form",
  () =>
    Effect.gen(function* () {
      const shared = {
        ...project,
        repositoryUrl: "https://github.com/example/release.git",
      };
      const model: Tasks.Model = {
        ...Tasks.initial,
        accountId: "owner",
        source: {
          workspaceId: crypto.randomUUID(),
          accessRevision: "a".repeat(32),
          initial: false,
          writable: true,
        },
        projects: { ...Tasks.initial.projects, projects: [shared] },
      };
      const scene = yield* routeScene(pane, model);
      scene.mounted(FocusDetail, { _tag: "FocusUpdated" });
      scene.expect(Locator.text(project.description)).toExist();
      scene
        .expect(HtmlLocator.role("link", { name: "Project chat" }))
        .toBeAbsent();
      const message = Projects.Message.OpenedEdit({ id: project.id });
      scene
        .click(HtmlLocator.role("button", { name: "Edit project" }))
        .emitted(message);
      const opened = Tasks.update(model, Tasks.toProjectMessage(message)).model
        .projects;
      const form = yield* HtmlScene.make(ProjectDetail, {
        screen: projectFormScreen(opened, false),
      });
      const name = HtmlLocator.role("textbox", { name: "Project name" });
      form.expect(name).toExist();
      form
        .expect(HtmlLocator.role("textbox", { name: "Git repository URL" }))
        .toBeAbsent();
      form.type(name, "New project name").emitted({
        _tag: "Project",
        message: Projects.Message.ChangedField({
          field: "name",
          value: "New project name",
        }),
      });
    }),
);
