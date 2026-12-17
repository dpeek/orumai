import { expect, it } from "@effect/vitest";
import type { HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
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
  pickWorkspace,
  withoutWorkspace,
} from "./creation-draft.ts";
import { view } from "./creation-draft-view.ts";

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
  tags: [],
};
const studio = {
  id: "studio",
  name: "Studio",
  initial: false,
  audience: '["member"]',
  projects: [{ id: "project", name: "Studio project" }],
  tags: [],
};

it("shows a workspace selector for multiple destinations and keeps the shared notice for one", () => {
  const form = {
    update: (model: Draft, id: string) => ({ model: pickWorkspace(model, id) }),
    view: (model: Draft, h: HtmlBuilder<string>) =>
      view(
        model,
        h,
        {
          workspace: (id) => id,
          project: () => "",
          tag: () => "",
          reload: "",
        },
        false,
      ),
  };
  const draft = (ids: readonly string[] | null) =>
    loaded(opened("document", ids, null, null), [personal, studio]);
  const workspace = Scene.selector("select");
  Scene.scene(
    form,
    Scene.given(draft(null)),
    Scene.expect(Scene.text("Workspace")).toExist(),
    Scene.expect(workspace).toHaveValue(""),
    Scene.expect(Scene.role("alert")).toBeAbsent(),
    Scene.change(workspace, studio.id),
    Scene.expect(workspace).toHaveValue(studio.id),
    Scene.expect(Scene.role("status")).toContainText("Studio is shared"),
  );
  Scene.scene(
    form,
    Scene.given(draft([studio.id])),
    Scene.expect(workspace).toBeAbsent(),
    Scene.expect(Scene.role("status")).toContainText("Studio is shared"),
  );
  Scene.scene(
    form,
    Scene.given(
      loaded(opened("document", [studio.id], null, null), [
        personal,
        { ...studio, audience: "[]" },
      ]),
    ),
    Scene.expect(workspace).toBeAbsent(),
    Scene.expect(Scene.role("status")).toHaveText("Studio · Private"),
  );
});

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
  const tagged = { ...draft, tagIds: ["personal-tag"] };
  const projected = pickProject(tagged, "studio/project");
  expect(projected).toMatchObject({
    workspaceId: studio.id,
    tagIds: [],
    notice: "Select tags from the new workspace.",
  });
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
