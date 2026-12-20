import { expect, it } from "@effect/vitest";
import type { Html } from "effect/ui/html";
import { routeScene } from "./route-view-test-support.ts";
import { vi } from "vitest";
import {
  creationProblems,
  resolveDestination,
} from "./creation-destination.ts";
import {
  binding,
  destinations,
  type Draft,
  loaded,
  opened,
  pickProject,
  pickTaskTag,
  pickWorkspace,
  withoutWorkspace,
} from "./creation-draft.ts";
import { view } from "./creation-draft-view.ts";
import { clearTagChoice } from "./tag-picker.ts";
import * as Tasks from "./tasks.ts";
import { creationScreen, TaskEditor } from "./task-editor-view.ts";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene as EffectScene } from "effect/ui/testing";
import { Combobox, ActionMenu as DropdownMenu } from "@orumai/ui";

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

const personal = {
  id: "personal",
  name: "Personal",
  initial: true,
  audience: "[]",
  projects: [],
  tags: [{ id: "personal-tag", name: "Personal tag" }],
};
const studio = {
  id: "studio",
  name: "Studio",
  initial: false,
  audience: '["member"]',
  projects: [{ id: "project", name: "Studio project" }],
  tags: [{ id: "studio-tag", name: "Studio tag" }],
};

it.effect(
  "shows a workspace selector for multiple destinations and keeps the shared notice for one",
  () =>
    Effect.gen(function* () {
      const form = {
        update: (model: Draft, id: string) => ({
          model: pickWorkspace(model, id),
        }),
        view: (model: Draft, h: Html.H<string>) =>
          view(
            model,
            h,
            {
              workspace: (id) => id,
              tag: () => "",
              reload: "",
            },
            false,
          ),
      };
      const draft = (ids: readonly string[] | null) =>
        loaded(opened("document", ids, null, null), [personal, studio]);
      const workspace = Locator.tag("select");
      {
        const scene = yield* routeScene(form, draft(null));
        scene.expect(Locator.text("Workspace")).toExist();
        scene.expect(workspace).toHaveValue("");
        scene.expect(HtmlLocator.role("alert")).toBeAbsent();
        scene.change(workspace, studio.id);
        scene.expect(workspace).toHaveValue(studio.id);
        scene
          .expect(HtmlLocator.role("status"))
          .toHaveText(new RegExp("Studio is shared"));
      }
      {
        const scene = yield* routeScene(form, draft([studio.id]));
        scene.expect(workspace).toBeAbsent();
        scene
          .expect(HtmlLocator.role("status"))
          .toHaveText(new RegExp("Studio is shared"));
      }
      {
        const scene = yield* routeScene(
          form,
          loaded(opened("document", [studio.id], null, null), [
            personal,
            { ...studio, audience: "[]" },
          ]),
        );
        scene.expect(workspace).toBeAbsent();
        scene.expect(HtmlLocator.role("status")).toHaveText("Studio · Private");
      }
    }),
);

const taskModel = Tasks.update(
  Tasks.initial,
  Tasks.Message.OpenedCreate({}),
).model;
const screenFor = (
  draft: Draft,
  title?: string,
  hiddenTaskFields = { priority: false, dueOn: false },
) => {
  const id = taskModel.creation!.draft.id;
  const model =
    title === undefined
      ? taskModel
      : Tasks.update(
          taskModel,
          Tasks.Message.EditedText({ id, field: "title", value: title }),
        ).model;
  return creationScreen(model, {
    blocked: !binding(draft),
    scopedDraft: draft,
    owner: null,
    ownerEmail: "owner@example.test",
    hiddenTaskFields,
  });
};

const taskTitle = HtmlLocator.role("textbox", { name: "Task title" });
const submit = HtmlLocator.role("button", { name: "Add task" });

it.effect(
  "opens the task form with an inline property strip and no private destination copy",
  () =>
    Effect.gen(function* () {
      const draft = loaded(opened("task", null, null, null), [personal]);
      const scene = yield* HtmlScene.make(TaskEditor, {
        screen: screenFor(draft),
      });
      scene.expect(taskTitle).toHaveAttributes({
        placeholder: "New task",
        "aria-required": "true",
        required: false,
      });
      expect(EffectScene.children(scene.view, Combobox)).toHaveLength(1);
      const menuIds = EffectScene.children(scene.view, DropdownMenu).map(
        (child) => child.key,
      );
      for (const field of ["projectId", "priority", "dueOn"])
        expect(menuIds).toContain(
          `task-creation-${field}-${taskModel.creation!.draft.id}`,
        );
      scene.expect(Locator.attr("class", "creation-destination")).toBeAbsent();
      scene.expect(submit).toHaveAttribute("disabled");
      scene.type(taskTitle, "Ready to save").emitted({
        _tag: "Interacted",
        action: {
          _tag: "Task",
          message: Tasks.Message.EditedText({
            id: taskModel.creation!.draft.id,
            field: "title",
            value: "Ready to save",
          }),
        },
      });
      const blank = yield* HtmlScene.make(TaskEditor, {
        screen: screenFor(draft, "   "),
      });
      blank.expect(submit).toHaveAttribute("disabled");
      const saved = yield* HtmlScene.make(TaskEditor, {
        screen: screenFor(draft, "Ready to save", {
          priority: true,
          dueOn: true,
        }),
      });
      saved.expect(submit).toHaveAttribute("disabled", false);
      expect(EffectScene.children(saved.view, DropdownMenu)).toHaveLength(3);
      saved.click(submit).emitted({
        _tag: "Interacted",
        action: { _tag: "Task", message: Tasks.Message.Created() },
      });
    }),
);

it.effect(
  "shows the task workspace selector only for a choice and warns for shared destinations",
  () =>
    Effect.gen(function* () {
      const choose = yield* HtmlScene.make(TaskEditor, {
        screen: screenFor(
          loaded(opened("task", null, null, null), [personal, studio]),
        ),
      });
      const workspace = HtmlLocator.role("combobox", { name: "Workspace" });
      choose.expect(workspace).toExist();
      const unbound = yield* HtmlScene.make(TaskEditor, {
        screen: screenFor(
          loaded(opened("task", null, null, null), [personal, studio]),
          "Choose where to save",
        ),
      });
      unbound.expect(submit).toHaveAttribute("disabled");
      choose.change(workspace, studio.id).emitted({
        _tag: "Interacted",
        action: { _tag: "PickedWorkspace", id: studio.id },
      });
      for (const draft of [
        loaded(opened("task", [studio.id], null, null), [personal, studio]),
        loaded(
          opened("task", [personal.id], null, {
            id: "parent",
            workspaceId: studio.id,
          }),
          [personal, studio],
        ),
        pickProject(
          loaded(opened("task", null, null, null), [personal, studio]),
          "studio/project",
        ),
      ]) {
        const scene = yield* HtmlScene.make(TaskEditor, {
          screen: screenFor(draft, "Shared task"),
        });
        scene.expect(workspace).toBeAbsent();
        scene.expect(Locator.text("Studio is shared")).toExist();
        scene.expect(submit).toHaveAttribute("disabled", false);
      }
    }),
);

it.effect(
  "retains task text and selections when access is lost and blocks submission",
  () =>
    Effect.gen(function* () {
      const draft = pickTaskTag(
        pickProject(
          loaded(opened("task", null, null, null), [personal, studio]),
          "studio/project",
        ),
        "studio-tag",
      );
      const revoked = withoutWorkspace(draft, studio.id);
      expect(revoked.tagIds).toEqual(["studio-tag"]);
      expect(revoked.projectId).toBe("project");
      const screen = screenFor(revoked, "Keep this draft");
      expect(screen?.task.title).toBe("Keep this draft");
      const scene = yield* HtmlScene.make(TaskEditor, { screen });
      scene.expect(Locator.text(creationProblems.unavailable)).toExist();
      scene
        .expect(HtmlLocator.role("button", { name: "Review destination" }))
        .toExist();
      scene
        .expect(HtmlLocator.role("combobox", { name: "Workspace" }))
        .toBeAbsent();
      scene.expect(submit).toHaveAttribute("disabled");
    }),
);

it("gives parents priority, requires compatible explicit intent and never falls through from a missing parent", () => {
  const available = [personal, studio];
  expect(
    resolveDestination(available, {
      parents: ["studio"],
      filter: ["personal"],
    }),
  ).toEqual(studio);
  expect(
    resolveDestination(available, {
      parents: ["studio"],
      explicit: "personal",
    }),
  ).toEqual({ error: creationProblems.conflict });
  expect(
    resolveDestination(available, { parents: ["studio", "personal"] }),
  ).toEqual({ error: creationProblems.conflict });
  expect(
    resolveDestination(available, { parents: ["unknown"], global: true }),
  ).toEqual({ error: creationProblems.unavailable });
});

it("uses a single selected workspace or a verified private default and asks in ambiguous and formerly private contexts", () => {
  const available = [personal, studio];
  expect(resolveDestination(available, { filter: ["studio"] })).toEqual(studio);
  expect(resolveDestination(available, { global: true })).toEqual(personal);
  expect(resolveDestination([personal], {})).toEqual(personal);
  expect(
    resolveDestination(available, {
      filter: ["personal", "studio"],
      global: true,
    }),
  ).toEqual({ error: creationProblems.choose });
  expect(resolveDestination([studio], { global: true })).toEqual({
    error: creationProblems.choose,
  });
  const sharedInitial = { ...personal, audience: studio.audience };
  expect(resolveDestination([sharedInitial, studio], { global: true })).toEqual(
    { error: creationProblems.choose },
  );
  expect(resolveDestination([personal], { filter: ["read-only"] })).toEqual({
    error: creationProblems.unavailable,
  });
});

it("asks for a destination only when multiple active workspaces can accept the new item", () => {
  for (const kind of ["task", "document", "link", "upload"] as const) {
    const available = [personal, studio];
    const all = loaded(opened(kind, null, null, null), available);
    expect(binding(all)).toBeUndefined();
    expect(all.error).toBe(creationProblems.choose);
    expect(binding(pickWorkspace(all, studio.id))?.workspaceId).toBe(studio.id);
    const single = loaded(
      opened(kind, [studio.id, "read-only"], null, null),
      available,
    );
    expect(single.workspaces).toEqual([studio]);
    expect(binding(single)).toMatchObject({
      workspaceId: studio.id,
      audience: studio.audience,
    });
    expect(pickWorkspace(single, personal.id)).toBe(single);
    expect(
      binding(loaded(opened(kind, null, null, null), [studio]))?.workspaceId,
    ).toBe(studio.id);
  }
});

const search = { type: "all", query: "", tagIds: [] } as const;
it("intersects the workspace, project, tag and related filters when creating from Search", () => {
  const all = [personal.id, studio.id];
  const team = { workspaceId: studio.id, id: "team" };
  const mine = { workspaceId: personal.id, id: "mine" };
  const query = { ...search, workspaceIds: all, workspaceTags: [team] };
  expect(destinations(null, [studio.id])).toEqual([studio.id]);
  expect(destinations({ ...search, workspaceIds: [] }, null)).toBeNull();
  expect(destinations(query, [personal.id])).toEqual([]);
  expect(destinations(query, all)).toEqual([studio.id]);
  expect(destinations({ ...query, workspaceProjects: [mine] }, all)).toEqual(
    [],
  );
  expect(destinations({ ...query, workspaceRelated: mine }, all)).toEqual([]);
  expect(
    destinations(
      {
        ...query,
        workspaceTags: [mine, team],
        workspaceProjects: [mine, team],
        workspaceRelated: team,
      },
      all,
    ),
  ).toEqual([studio.id]);
  expect(
    destinations({ ...query, tagIds: ["legacy"] }, [personal.id], personal.id),
  ).toEqual([personal.id]);
  expect(
    destinations({ ...query, relatedTo: "legacy" }, all, personal.id),
  ).toEqual([]);
  expect(destinations(search, all, personal.id)).toEqual([personal.id]);
  expect(destinations(search, all)).toEqual([]);
  expect(destinations({ ...search, type: "mail" }, all)).toEqual(all);
});

it("intersects saved view and active workspace choices without falling back to Personal", () => {
  const available = [personal, studio];
  const view = { ...search, workspaceIds: [personal.id] };
  const scoped = loaded(
    opened("task", destinations(view, [personal.id, studio.id]), null, null),
    available,
  );
  expect(scoped.workspaces).toEqual([personal]);
  expect(pickProject(scoped, "studio/project")).toBe(scoped);
  for (const draft of [
    opened("task", destinations(view, [studio.id]), null, null),
    opened("task", ["read-only"], null, null),
    opened("task", [], null, null),
  ]) {
    const blocked = loaded(draft, available);
    expect(blocked.error).toBe(creationProblems.unavailable);
    expect(blocked.workspaces).toEqual([]);
    expect(binding(blocked)).toBeUndefined();
  }
});

it("uses the parent workspace for a prerequisite or project even outside the active selection", () => {
  for (const draft of [
    opened("task", [personal.id], null, {
      id: "parent",
      workspaceId: studio.id,
    }),
    {
      ...opened("task", [personal.id], "project", null),
      projectWorkspace: studio.id,
    },
  ]) {
    const scoped = loaded(draft, [personal, studio]);
    expect(scoped.workspaces).toEqual([studio]);
    expect(binding(scoped)?.workspaceId).toBe(studio.id);
    expect(pickWorkspace(scoped, personal.id)).toBe(scoped);
    if (scoped.projectId) expect(pickProject(scoped, "")).toBe(scoped);
    expect(binding(loaded(draft, [personal]))).toBeUndefined();
    expect(binding(withoutWorkspace(scoped, personal.id))?.workspaceId).toBe(
      studio.id,
    );
  }
});

it("keeps a revoked destination from silently changing while a user is editing", () => {
  const draft = loaded(opened("document", null, null, null), [
    personal,
    studio,
  ]);
  const chosen = pickWorkspace(draft, studio.id);
  const revoked = withoutWorkspace(chosen, studio.id);
  expect(binding(revoked)).toBeUndefined();
  expect(binding(loaded(revoked, [personal]))).toBeUndefined();
  expect(binding(withoutWorkspace(draft, personal.id))?.workspaceId).toBe(
    studio.id,
  );
});

it("pins the draft across later context changes and retries and clears incompatible choices on project change", () => {
  const draft = pickWorkspace(
    loaded(opened("task", null, null, null), [personal, studio]),
    personal.id,
  );
  expect(binding(draft)?.workspaceId).toBe(personal.id);
  const tagged = pickTaskTag(draft, "personal-tag");
  expect(pickTaskTag(tagged, "studio-tag").tagIds).toEqual(["personal-tag"]);
  expect(pickTaskTag(tagged, clearTagChoice).tagIds).toEqual([]);
  expect(pickWorkspace(tagged, studio.id).tagIds).toEqual([]);
  const projected = pickProject(tagged, "studio/project");
  expect(projected).toMatchObject({
    workspaceId: studio.id,
    tagIds: [],
    notice: "Select tags from the new workspace.",
  });
  const reviewed = loaded(pickTaskTag(projected, "studio-tag"), [
    personal,
    studio,
  ]);
  expect(reviewed.tagIds).toEqual(["studio-tag"]);
  expect(pickProject(reviewed, "").workspaces).toEqual([personal, studio]);
  const pending = { ...projected, locked: true };
  expect(pickWorkspace(pending, personal.id)).toEqual(pending);
  expect(pickProject(pending, "")).toEqual(pending);
  const revoked = loaded(pending, [personal]);
  expect(binding(revoked)).toBeUndefined();
  expect(revoked.workspaceId).toBe(studio.id);
  expect(
    binding(loaded(pending, [personal, { ...studio, audience: "[]" }])),
  ).toMatchObject({
    workspaceId: studio.id,
    audience: "[]",
  });
});
