import { it } from "@effect/vitest";
import { vi } from "vitest";
import type { HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
import { workspaceProjectTasks } from "./collection-view.ts";
import { FocusDetail } from "./item-detail.ts";
import { projectDetailView } from "./tasks-view.ts";
import { taskProjectPath } from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";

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
  update: Tasks.update,
  view: (model: Tasks.Model, h: HtmlBuilder<Tasks.Message>) =>
    h.submodel({
      slotId: "selected-project",
      view: projectDetailView,
      model,
      viewInputs: {
        id: project.id,
        related: (id, collections) =>
          h.section([h.AriaLabel("Related")], [id, ...(collections ?? [])]),
        navigation: () => [h.a([h.Href("/results")], ["Back to results"])],
        href: (id) => `/results#${id}`,
      },
      toParentMessage: (message) => message,
    }),
};

it("embeds the selected project's editable details independently of the Tasks list", () => {
  const previousProject = {
    ...project,
    id: crypto.randomUUID(),
    name: "Previous project",
  };
  Scene.scene(
    pane,
    Scene.given({
      ...Tasks.initial,
      accountId: "member",
      projectId: previousProject.id,
      projects: {
        ...Tasks.initial.projects,
        projects: [previousProject, project],
      },
    }),
    Scene.Mount.resolve(FocusDetail, { _tag: "FocusUpdated" }),
    Scene.expect(Scene.role("link", { name: "Back to results" })).toHaveAttr(
      "href",
      "/results",
    ),
    Scene.expect(Scene.role("link", { name: "View project tasks" })).toHaveAttr(
      "href",
      taskProjectPath(project.id),
    ),
    Scene.expect(Scene.text(project.description)).toExist(),
    Scene.expect(Scene.label("Related")).toContainText(project.id),
    Scene.expect(Scene.label("Related")).toContainText("file"),
    Scene.click(Scene.role("button", { name: "Edit project" })),
    Scene.expect(Scene.label("Project name")).toHaveValue(project.name),
  );
});

it("keeps navigation available while project data loads or needs a retry", () => {
  for (const loadError of [false, true])
    Scene.scene(
      pane,
      Scene.given({
        ...Tasks.initial,
        accountId: "member",
        projects: { ...Tasks.initial.projects, loadError },
      }),
      Scene.Mount.resolve(FocusDetail, { _tag: "FocusUpdated" }),
      Scene.expect(Scene.role("link", { name: "Back to results" })).toExist(),
      Scene.expect(Scene.role("button", { name: "Edit project" })).toBeAbsent(),
      Scene.expect(
        Scene.text(loadError ? "Retry" : "Loading project…"),
      ).toExist(),
    );
});

it("keeps a shared project's tasks in its workspace and hides private project chat", () => {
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
  Scene.scene(
    pane,
    Scene.given({
      ...Tasks.initial,
      accountId: "owner",
      source,
      projects: { ...Tasks.initial.projects, projects: [shared] },
    }),
    Scene.Mount.resolve(FocusDetail, { _tag: "FocusUpdated" }),
    Scene.expect(Scene.role("link", { name: "View project tasks" })).toHaveAttr(
      "href",
      workspaceProjectTasks({
        workspaceId: source.workspaceId,
        id: project.id,
      }),
    ),
    Scene.expect(Scene.role("link", { name: "Project chat" })).toBeAbsent(),
    Scene.click(Scene.role("button", { name: "Edit project" })),
    Scene.expect(Scene.label("Project name")).toHaveValue(shared.name),
  );
});
