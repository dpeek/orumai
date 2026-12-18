import { taskViewDefinition, asTaskView } from "./saved-views-contract.ts";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import { refreshItems } from "./item-replica.ts";
import {
  itemReadHeaders,
  itemsAccountHeader,
  itemsFallbackHeader,
} from "./item-sync-contract.ts";
import { isTaskRunInterrupted, type TaskRun } from "./task-run-contract.ts";
import {
  type TaskView,
  revisionedTaskViewsApi,
} from "./task-views-contract.ts";
import * as Projects from "./task-projects.ts";
import * as Views from "./task-views.ts";
import { type Task, tasksVersionHeader } from "./tasks-contract.ts";
import { emptyFilters } from "./tasks-filters.ts";
import * as Tasks from "./tasks.ts";

vi.mock("./item-replica.ts", () => ({ refreshItems: vi.fn() }));
vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const rowMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const menu = {
    ...dropdown,
    create: () => ({ update: dropdown.createUpdate() }),
  };
  return {
    Dialog,
    DropdownMenu: { ...menu, SingleSelect: menu },
    ItemActionMenu: {
      ...rowMenu,
      create: () => ({ update: rowMenu.createUpdate() }),
    },
  };
});

beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
afterEach(() => vi.unstubAllGlobals());

const task: Task = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title: "Fixture",
  description: "Confirmed Markdown",
  status: "not-started",
  author: "owner",
  assignee: "owner",
  priority: null,
  dueOn: null,
  tagIds: [],
  createdAt: 1,
  updatedAt: 1,
  latestRun: null,
};
const tag = { id: crypto.randomUUID(), name: "Tag" };
const { Message, update } = Tasks;
const receive = (model: Tasks.Model, version: number, tasks: readonly Task[]) =>
  update(
    model,
    Message.IndexChanged({ index: { version, tasks, tags: [tag] } }),
  ).model;
const open = () =>
  receive({ ...Tasks.init("owner"), selectedId: task.id }, 1, [task]);

const view: TaskView = {
  id: crypto.randomUUID(),
  createdAt: 3,
  name: "Open",
  filters: { ...emptyFilters, statuses: ["not-started"] },
  sort: "due",
};
const openView = () =>
  update(
    Tasks.init("owner"),
    Message.Opened({
      id: null,
      list: null,
      viewId: view.id,
      refresh: true,
    }),
  ).model;
const originalRevision = crypto.randomUUID();
const typedView = (row: TaskView) => ({
  id: row.id,
  name: row.name,
  createdAt: row.createdAt,
  revision: row === view ? originalRevision : crypto.randomUUID(),
  updatedAt: row === view ? 3 : 4,
  definition: taskViewDefinition(row),
});
const selectedView = (model: Tasks.Model) => {
  const selected = Tasks.selectedView(model);
  return selected && asTaskView(selected);
};
const syncViews = (model: Tasks.Model, ...views: TaskView[]) =>
  update(
    model,
    Tasks.toViewMessage(Views.Message.Synced({ views: views.map(typedView) })),
  );

it("switches embedded task editors without changing the task collection or losing pending text", () => {
  const other = { ...task, id: crypto.randomUUID(), title: "Other" };
  const current = receive(syncViews(openView(), view).model, 1, [task, other]);
  const collection = {
    list: current.list,
    viewId: view.id,
    filters: emptyFilters,
    sort: "priority" as const,
  };
  const first = update(
    { ...current, ...collection },
    Message.OpenedDetail({ id: task.id }),
  ).model;
  expect(Tasks.selectedTask(first)).toEqual(task);
  expect(Tasks.hasUnsavedChanges(first)).toBe(true);
  expect(Tasks.hasUnsavedSelectedTask(first)).toBe(false);
  const editing = update(
    first,
    Message.EditedText({ id: task.id, field: "title", value: "Renamed" }),
  ).model;
  expect(Tasks.hasUnsavedSelectedTask(editing)).toBe(true);
  const switched = update(editing, Message.OpenedDetail({ id: other.id }));
  expect(switched.model).toMatchObject(collection);
  expect(Tasks.selectedTask(switched.model)).toEqual(other);
  expect(Tasks.hasUnsavedSelectedTask(switched.model)).toBe(false);
  const flight = switched.model.edits[task.id]?.flight;
  expect(flight?.patch).toEqual({ title: "Renamed" });
  expect(switched.commands).toHaveLength(1);
  const settled = update(
    switched.model,
    Message.TaskSaved({
      request: flight!.request,
      task: { ...task, title: "Renamed", revision: crypto.randomUUID() },
      version: 2,
      conflict: false,
    }),
  ).model;
  expect(Tasks.selectedTask(settled)).toEqual(other);
  const second = update(
    settled,
    Message.EditedText({ id: other.id, field: "description", value: "Next" }),
  ).model;
  const left = update(second, Message.LeftDetail());
  expect(left.model).toMatchObject({ ...collection, selectedId: null });
  expect(left.model.edits[other.id]?.flight?.patch).toEqual({
    description: "Next",
  });
  expect(left.outMessage).toBeUndefined();
});

it("only asks the host to close an embedded task that is still selected after deletion", () => {
  const first = update(open(), Message.RequestedDelete()).model;
  const pending = update(first, Message.ConfirmedDelete()).model;
  const deleted = Message.TaskDeleted({
    id: task.id,
    request: pending.request!.id,
    version: 2,
  });
  const closed = update(
    update(pending, deleted).model,
    Message.ClosedDeleteDialog(),
  );
  expect(closed.outMessage).toEqual(
    Tasks.OutMessage.OpenList({ mode: "replace" }),
  );
  const switched = update(
    pending,
    Message.OpenedDetail({ id: crypto.randomUUID() }),
  ).model;
  const late = update(switched, deleted);
  expect(late.outMessage).toBeUndefined();
  expect(late.model.selectedId).toEqual(switched.selectedId);
});

it("counts a changed project description as an unsaved project edit", () => {
  const project = {
    id: crypto.randomUUID(),
    name: "Launch",
    description: "Original",
    repositoryUrl: "https://example.test/project",
    baseBranch: "main",
  };
  const opened = update(
    { ...open(), projects: { ...Projects.initial, projects: [project] } },
    Tasks.toProjectMessage(Projects.Message.OpenedEdit({ id: project.id })),
  ).model;
  expect(Tasks.hasUnsavedProject(opened)).toBe(false);
  const changed = update(
    opened,
    Tasks.toProjectMessage(
      Projects.Message.ChangedField({ field: "description", value: "Revised" }),
    ),
  ).model;
  expect(Tasks.hasUnsavedProject(changed)).toBe(true);
  expect(Tasks.hasUnsavedChanges(changed)).toBe(true);
  expect(Tasks.hasUnsavedSelectedTask(changed)).toBe(false);
});

it("opens saved task views from the item catalog and applies remote edits only while clean", () => {
  const opened = openView();
  expect(opened.savedViews.load).toBeNull();
  const first = syncViews(opened, view);
  expect(first.commands).toEqual([]);
  expect(first.model).toMatchObject({ filters: view.filters, sort: view.sort });
  const latest: TaskView = {
    ...view,
    name: "Updated",
    filters: emptyFilters,
    sort: "priority",
  };
  const clean = syncViews(first.model, latest).model;
  expect(clean).toMatchObject({ filters: latest.filters, sort: latest.sort });
  const local = { ...first.model, sort: "updated" as const };
  const dirty = syncViews(local, latest).model;
  expect(selectedView(dirty)).toEqual(latest);
  expect(dirty).toMatchObject({ filters: local.filters, sort: local.sort });
  const stale = update(dirty, Message.SavedViewFilters()).model;
  expect(stale.savedViews.writes[view.id]?.input).toMatchObject({
    _tag: "Save",
    revision: originalRevision,
  });
  expect(update(dirty, Message.CanceledViewFilters()).model).toMatchObject({
    filters: latest.filters,
    sort: latest.sort,
  });
});

it("confirms a missing route once and discards stale confirmations when a newer catalog arrives", () => {
  const missing = syncViews(openView());
  expect(missing.outMessage).toBeUndefined();
  expect(missing.commands).toHaveLength(1);
  const repeated = syncViews(missing.model);
  expect(repeated.commands).toHaveLength(0);
  const request = missing.model.savedViews.load!;
  const absent = Tasks.toViewMessage(
    Views.Message.Loaded({ request, views: [] }),
  );
  const found = syncViews(repeated.model, view).model;
  expect(update(found, absent).outMessage).toBeUndefined();
  expect(selectedView(update(found, absent).model)).toEqual(view);
  expect(update(repeated.model, absent).outMessage?._tag).toBe("MissingView");
  const failed = update(
    repeated.model,
    Tasks.toViewMessage(Views.Message.Loaded({ request, views: null })),
  );
  expect(failed.outMessage).toBeUndefined();
  expect(failed.model.savedViews.loadError).toBe(true);
  expect(syncViews(failed.model).commands).toHaveLength(0);
  expect(
    update(failed.model, Tasks.toViewMessage(Views.Message.Load())).commands,
  ).toHaveLength(1);
});

it("retains confirmed views when the fallback GET fails and accepts a successful retry", async () => {
  const current = syncViews(openView(), view).model;
  const load = Tasks.toViewMessage(Views.Message.Load());
  const fallback = update(current, load);
  const get = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 503 }),
  );
  vi.stubGlobal("fetch", get);
  const failed = update(
    fallback.model,
    await Effect.runPromise(fallback.commands![0]!.effect),
  );
  expect(get).toHaveBeenCalledWith(
    revisionedTaskViewsApi,
    expect.objectContaining({
      headers: {
        ...itemReadHeaders,
        [itemsAccountHeader]: "owner",
        [itemsFallbackHeader]: "1",
      },
    }),
  );
  expect(selectedView(failed.model)).toEqual(view);
  expect(failed.model.savedViews.loadError).toBe(false);
  expect(failed.outMessage).toBeUndefined();
  const retry = update(failed.model, load);
  const changed = { ...view, name: "New" };
  get.mockResolvedValueOnce(Response.json([typedView(changed)]));
  const done = update(
    retry.model,
    await Effect.runPromise(retry.commands![0]!.effect),
  );
  expect(selectedView(done.model)).toEqual(changed);
  expect(done.model.savedViews.loadError).toBe(false);
});

it("keeps a task view write and newer local edits through sync and refreshes the account after saving", async () => {
  const current = syncViews(openView(), view).model;
  const pending = update(
    { ...current, sort: "priority" },
    Message.SavedViewFilters(),
  );
  const saved: TaskView = { ...view, sort: "priority" };
  const during = syncViews({ ...pending.model, sort: "updated" }, saved).model;
  expect(during.savedViews.writes).toMatchObject(
    pending.model.savedViews.writes,
  );
  expect(during.sort).toBe("updated");
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(typedView(saved)),
  );
  vi.stubGlobal("fetch", post);
  const completed = update(
    during,
    await Effect.runPromise(pending.commands![0]!.effect),
  );
  expect(post).toHaveBeenCalledWith(
    revisionedTaskViewsApi,
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({
        [itemsAccountHeader]: "owner",
        "x-effect-auth-csrf": "1",
      }),
    }),
  );
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);
  expect(completed.model.savedViews.writes).toEqual({});
  const replayed = syncViews(completed.model, view).model;
  expect(selectedView(replayed)).toEqual(saved);
  expect(replayed.sort).toBe("updated");
  expect(syncViews(replayed, saved).model.sort).toBe("updated");
});

it("refreshes the edited workspace feed and preserves text typed during the write", async () => {
  vi.mocked(refreshItems).mockClear();
  const source = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: false,
  };
  const input = { id: task.id, field: "description" as const };
  const draft = update(
    { ...open(), source },
    Message.EditedText({ ...input, value: "First" }),
  ).model;
  const saving = update(draft, Message.BlurredText(input));
  const next = update(
    saving.model,
    Message.EditedText({ ...input, value: "Next" }),
  ).model;
  const saved = {
    ...task,
    description: "First",
    revision: crypto.randomUUID(),
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(saved, { headers: { [tasksVersionHeader]: "3" } }),
      ),
  );
  const response = await Effect.runPromise(saving.commands![0]!.effect);
  expect(response._tag).toBe("TaskSaved");
  expect(refreshItems).toHaveBeenCalledExactlyOnceWith("owner", source);
  const acknowledged = update(next, response).model;
  const stale = receive(acknowledged, 2, [task]);
  expect(Tasks.selectedTask(stale)).toEqual(saved);
  const caughtUp = receive(stale, 3, [saved]);
  expect(caughtUp.edits[task.id]?.text.description?.value).toBe("Next");
  const second = update(caughtUp, Message.BlurredText(input));
  expect(second.model.edits[task.id]).toMatchObject({
    revision: saved.revision,
    flight: { patch: { description: "Next" } },
  });
});

it("keeps the local task write visible until the shared index reaches its version", () => {
  const request = crypto.randomUUID();
  const opened = open();
  const sending = {
    ...opened,
    edits: {
      [task.id]: {
        revision: task.revision,
        flight: { request, patch: { title: "Saved locally" } },
        pending: {},
        text: {},
        error: null,
      },
    },
  };
  const saved = {
    ...task,
    title: "Saved locally",
    revision: crypto.randomUUID(),
  };
  const response = Message.TaskSaved({
    request,
    task: saved,
    conflict: false,
    version: 3,
  });
  const immediate = update(sending, response).model;
  expect(Tasks.selectedTask(immediate)).toEqual(saved);
  expect(immediate.index?.version).toBe(1);

  const other = { ...task, id: crypto.randomUUID() };
  const middle = receive(immediate, 2, [other, task]);
  expect(Tasks.selectedTask(middle)).toEqual(saved);
  expect(middle.index?.tasks).toContainEqual(other);
  const remote = { ...saved, title: "Latest", revision: crypto.randomUUID() };
  const latest = receive(middle, 4, [remote, other]);
  expect(latest.writeVersions.tasks).toEqual({});
  expect(Tasks.selectedTask(latest)).toEqual(remote);
  expect(Tasks.selectedTask(receive(latest, 3, [saved]))).toEqual(remote);
  expect(
    Tasks.selectedTask(update(receive(sending, 4, [remote]), response).model),
  ).toEqual(remote);
  expect(update(Tasks.init("pilot"), response).model.index).toBeNull();
});

it("keeps unsaved text and detects a revision conflict when the draft is flushed", () => {
  const input = { id: task.id, field: "description" as const };
  const draft = update(
    open(),
    Message.EditedText({ ...input, value: "Unsaved **Markdown**" }),
  ).model;
  const remote = {
    ...task,
    description: "Remote change",
    revision: crypto.randomUUID(),
  };
  const changed = receive(draft, 2, [remote]);
  expect(Tasks.selectedTask(changed)).toEqual(remote);
  expect(changed.edits[task.id]?.text.description?.value).toBe(
    "Unsaved **Markdown**",
  );
  const blur = update(changed, Message.BlurredText(input));
  expect(blur.model.edits[task.id]?.error).toBe("conflict");
  expect(Tasks.editedTask(blur.model, remote).description).toBe(
    "Unsaved **Markdown**",
  );
  expect(blur.commands).toHaveLength(0);
});

it("distinguishes a cold failure from an empty confirmed snapshot", () => {
  const unavailable = update(
    Tasks.init("owner"),
    Message.IndexUnavailable(),
  ).model;
  expect(unavailable.index).toBeNull();
  expect(unavailable.error?.message).toContain("Could not load tasks");
  const empty = update(
    unavailable,
    Message.IndexChanged({ index: { version: 0, tasks: [], tags: [] } }),
  ).model;
  expect(empty.index?.tasks).toEqual([]);
  expect(empty.error).toBeNull();
  expect(update(empty, Message.IndexUnavailable()).model).toEqual(empty);
});

it("uses the newest matching lease through snapshots and marks an expired run interrupted", () => {
  const now = Date.now();
  const run: TaskRun = {
    id: crypto.randomUUID(),
    phase: "implementation",
    startedAt: now - 60_000,
    updatedAt: now - 60_000,
    expiresAt: now + 30_000,
    finishedAt: null,
    outcome: null,
    summary: null,
    reason: null,
    deploymentUrl: null,
  };
  const running = { ...task, latestRun: run };
  const newer = { ...run, id: crypto.randomUUID() };
  const finished: TaskRun = {
    ...newer,
    phase: "finished",
    expiresAt: null,
    finishedAt: now,
    outcome: "deployed",
  };
  const renew = (model: Tasks.Model, runId: string, expiresAt: number) =>
    update(
      model,
      Message.RunLeasesRenewed({
        leases: [{ taskId: task.id, runId, expiresAt }],
      }),
    ).model;
  // The reconnect read can complete before the cached collection loads.
  const renewedAt = now + 60_000;
  const warm = renew(Tasks.init("owner"), run.id, renewedAt);
  const resumed = receive(warm, 1, [running]);
  expect(Tasks.nextRunExpiry(resumed)).toBe(renewedAt);
  const delayed = renew(resumed, run.id, now + 45_000);
  expect(Tasks.nextRunExpiry(delayed)).toBe(renewedAt);
  expect(delayed.index?.version).toBe(1);
  const sameRun = receive(delayed, 2, [
    { ...running, latestRun: { ...run, phase: "deployment" } },
  ]);
  const active = Tasks.taskRunActivity(sameRun, sameRun.index!.tasks[0]!)!;
  expect(active).toMatchObject({ phase: "deployment", expiresAt: renewedAt });
  const stillActive = update(
    sameRun,
    Message.RunExpired({ at: renewedAt - 1 }),
  ).model;
  expect(isTaskRunInterrupted(active, stillActive.runActivityTime)).toBe(false);
  const expired = update(
    stillActive,
    Message.RunExpired({ at: renewedAt }),
  ).model;
  expect(isTaskRunInterrupted(active, expired.runActivityTime)).toBe(true);
  expect(Tasks.nextRunExpiry(expired)).toBeNull();

  const superseded = renew(
    receive(sameRun, 3, [{ ...task, latestRun: newer }]),
    run.id,
    now + 90_000,
  );
  expect(
    Tasks.taskRunActivity(superseded, superseded.index!.tasks[0]!),
  ).toEqual(newer);
  const done = renew(
    receive(superseded, 4, [{ ...task, latestRun: finished }]),
    newer.id,
    now + 95_000,
  );
  expect(Tasks.taskRunActivity(done, done.index!.tasks[0]!)).toEqual(finished);
  expect(Tasks.nextRunExpiry(done)).toBeNull();
});

it("toggles identical tag IDs separately and retargets a relation across workspaces", () => {
  const workspaceId = crypto.randomUUID();
  const initial = update(
    open(),
    Message.ToggledTagFilter({ value: tag.id }),
  ).model;
  const toggle = Message.ToggledTagFilter({ value: tag.id, workspaceId });
  const both = update(initial, toggle).model;
  expect(both.filters).toMatchObject({
    tagIds: [tag.id],
    workspaceTags: [{ id: tag.id, workspaceId }],
  });
  expect(update(both, toggle).model.filters).toStrictEqual(initial.filters);
  const target = { id: task.id, relationType: "blocks" } as const;
  const local = update(both, Message.SelectedRelation(target)).model;
  const remote = update(
    local,
    Message.SelectedRelation({ ...target, workspaceId }),
  ).model;
  expect(remote.filters).toStrictEqual({
    ...local.filters,
    relatedWorkspaceId: workspaceId,
  });
  expect(
    update(remote, Message.SelectedRelation(target)).model.filters,
  ).toStrictEqual(local.filters);
  expect(
    update(remote, Message.SelectedRelation({ id: null })).model.filters,
  ).toStrictEqual(both.filters);
});

it("saves and resets direct relationship filters alongside task properties", () => {
  const base = {
    ...open(),
    viewId: view.id,
    filters: view.filters,
    sort: view.sort,
    savedViews: { ...Views.initial, catalog: [typedView(view)] },
    viewDraftBase: typedView(view),
  };
  const source = crypto.randomUUID();
  const filtered = update(base, Message.SelectedRelation({ id: source })).model;
  expect(Views.changed(view, filtered)).toBe(true);
  expect(Tasks.visibleTasks(filtered)).toEqual([]);
  const related = {
    ...filtered,
    relationMembers: { source, version: 2, ids: { [task.id]: true as const } },
  };
  expect(Tasks.visibleTasks(related)).toEqual([task]);
  expect(
    Tasks.visibleTasks({
      ...related,
      filters: { ...related.filters, tagIds: [tag.id] },
    }),
  ).toEqual([]);
  expect(
    update(related, Message.SavedViewFilters()).model.savedViews.writes[view.id]
      ?.input,
  ).toMatchObject({
    _tag: "Save",
    filters: { relatedTo: source },
  });
  const canceled = update(related, Message.CanceledViewFilters()).model;
  expect(Views.changed(view, canceled)).toBe(false);
  expect(update(related, Message.ClearedFilters()).model.filters).toEqual(
    emptyFilters,
  );
  expect(
    update(related, Message.SelectedRelation({ id: null })).model.filters,
  ).toEqual(view.filters);
});

it("checks a project link missing from an old sidebar before redirecting", () => {
  const project = {
    id: crypto.randomUUID(),
    name: "Launch",
    repositoryUrl: "https://example.test/project",
    baseBranch: "main",
  };
  const initial = {
    ...open(),
    projects: { ...Projects.initial, projects: [] },
  };
  const opened = update(
    initial,
    Message.Opened({
      id: null,
      list: null,
      projectId: project.id,
      refresh: false,
    }),
  );
  expect(opened.commands ?? []).toHaveLength(0);
  const source = Projects.projectSource(
    { version: 4, projectsComplete: true, items: [], relations: [] },
    false,
    project.id,
  );
  const pending = update(opened.model, Tasks.toProjectMessage(source!));
  expect(pending.outMessage).toBeUndefined();
  expect(pending.model.projects.load).toBeTruthy();
  const loaded = (projects: readonly (typeof project)[]) =>
    update(
      pending.model,
      Tasks.toProjectMessage(
        Projects.Message.Loaded({
          request: pending.model.projects.load!,
          projects,
          itemVersion: 5,
        }),
      ),
    );
  const ready = loaded([project]);
  expect(Tasks.selectedProject(ready.model)).toEqual(project);
  expect(ready.outMessage).toBeUndefined();
  expect(loaded([]).outMessage?._tag).toBe("MissingView");
});

it("scopes active tasks, creation and recent runs to the open project independently of list filters", () => {
  const projectId = crypto.randomUUID();
  const run: TaskRun = {
    id: crypto.randomUUID(),
    phase: "finished",
    startedAt: 1,
    updatedAt: 4,
    expiresAt: null,
    finishedAt: 4,
    outcome: "published",
    summary: "Done",
    reason: null,
    deploymentUrl: null,
  };
  const active = { ...task, projectId, latestRun: run };
  const done = {
    ...active,
    id: crypto.randomUUID(),
    status: "completed" as const,
    latestRun: { ...run, id: crypto.randomUUID(), updatedAt: 7 },
  };
  const other = {
    ...active,
    id: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
  };
  const start = receive(Tasks.init("owner"), 1, [active, done, other]);
  const opened = update(
    start,
    Message.Opened({ list: null, id: null, projectId, refresh: false }),
  ).model;
  expect(Tasks.visibleTasks(opened)).toEqual([active]);
  expect(
    update(opened, Message.OpenedCreate({ projectId })).model.creation?.draft
      .projectId,
  ).toBe(projectId);
  const filtered = {
    ...opened,
    filters: { ...emptyFilters, priorities: ["high" as const] },
  };
  expect(Tasks.visibleTasks(filtered)).toEqual([]);
  expect(Tasks.recentProjectRuns(filtered).map(({ task }) => task.id)).toEqual([
    done.id,
    active.id,
  ]);
  expect(Tasks.recentProjectRuns(start)).toEqual([]);
});

it("combines live prerequisites with task filters, including canceled work outside the view", () => {
  const prerequisite = {
    ...task,
    id: crypto.randomUUID(),
    status: "canceled" as const,
    assignee: "oru" as const,
  };
  const middle = {
    ...task,
    id: crypto.randomUUID(),
    status: "completed" as const,
  };
  const rows = [prerequisite, middle, task];
  const edges = [
    { kind: "dependency" as const, sourceId: task.id, targetId: middle.id },
    {
      kind: "dependency" as const,
      sourceId: middle.id,
      targetId: prerequisite.id,
    },
  ];
  const state = (
    model: Tasks.Model,
    value: "ready" | "blocked" | "blocking" | null,
  ) => update(model, Message.SelectedDependencyState({ value })).model;
  const loaded = receive(
    { ...Tasks.init("owner"), filters: emptyFilters },
    1,
    rows,
  );
  expect(Tasks.visibleTasks(state(loaded, "ready"))).toEqual([]);
  const connected = update(
    loaded,
    Message.UpdatedRelationMembers({ members: null, edges }),
  ).model;
  expect(Tasks.visibleTasks(state(connected, "blocked"))).toEqual([task]);
  expect(Tasks.visibleTasks(state(connected, "blocking"))).toEqual([
    prerequisite,
  ]);
  const ready = state(connected, "ready");
  expect(Tasks.visibleTasks(ready)).toEqual([]);
  const completed = receive(ready, 2, [
    { ...prerequisite, status: "completed" },
    middle,
    task,
  ]);
  expect(Tasks.visibleTasks(completed)).toEqual([task]);
  const missing = receive(completed, 3, [middle, task]);
  expect(Tasks.visibleTasks(missing)).toEqual([]);
  const unlinked = update(
    missing,
    Message.UpdatedRelationMembers({ members: null, edges: [] }),
  ).model;
  expect(Tasks.visibleTasks(unlinked)).toEqual([task]);
  expect(state(ready, null).filters).toEqual(emptyFilters);
});

it("reads a relationship from the result row and keeps membership separate from explicit links", () => {
  const projectId = crypto.randomUUID();
  const build = { ...task, id: crypto.randomUUID(), projectId };
  const review = { ...task, id: crypto.randomUUID() };
  const tasks = [build, review, task];
  const edges = [
    { kind: "dependency" as const, sourceId: task.id, targetId: review.id },
    { kind: "dependency" as const, sourceId: review.id, targetId: build.id },
  ];
  const loaded = receive(
    { ...Tasks.init("owner"), filters: emptyFilters },
    1,
    tasks,
  );
  const connected = update(
    loaded,
    Message.UpdatedRelationMembers({
      members: { source: build.id, version: 1, ids: { [task.id]: true } },
      edges,
    }),
  ).model;
  const query = (
    id: string,
    relationType?:
      "blocks" | "dependsOn" | "upstreamOf" | "downstreamOf" | "belongsTo",
  ) =>
    Tasks.visibleTasks(
      update(
        connected,
        Message.SelectedRelation({
          id,
          ...(relationType ? { relationType } : {}),
        }),
      ).model,
    )
      .map((t) => t.id)
      .sort();
  expect(query(build.id)).toEqual([task.id]);
  expect(query(build.id, "dependsOn")).toEqual([review.id]);
  expect(query(build.id, "downstreamOf")).toEqual([review.id, task.id].sort());
  expect(query(task.id, "blocks")).toEqual([review.id]);
  expect(query(task.id, "upstreamOf")).toEqual([review.id, build.id].sort());
  expect(query(projectId, "belongsTo")).toEqual([build.id]);
  expect(query(projectId)).toEqual([]);
  expect(query(crypto.randomUUID(), "blocks")).toEqual([]);
});
