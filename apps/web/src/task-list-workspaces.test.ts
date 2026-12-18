import * as Soup from "./soup.ts";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type {
  IndexedTask,
  ItemIndex,
  ItemSource,
  WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { relationMembers, taskRelationMembers } from "./item-membership.ts";
import {
  taskListRows,
  taskListWorkspaces,
  taskTagGroups,
} from "./task-list-workspaces.ts";
import * as Edits from "./task-edits.ts";
import * as Tasks from "./tasks.ts";
import { taskListFilters } from "./tasks-filters.ts";
import * as Editor from "./workspace-editor.ts";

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

const personal: ItemSource = {
  workspaceId: crypto.randomUUID(),
  initial: true,
  name: "Personal",
  writable: true,
  accessRevision: "a".repeat(32),
};
const team: ItemSource = {
  ...personal,
  workspaceId: crypto.randomUUID(),
  initial: false,
  name: "Team",
};

// Both replicas contain the same IDs, including the task revisions and tag.
const first = crypto.randomUUID();
const second = crypto.randomUUID();
const tag = crypto.randomUUID();
const fields: IndexedTask = {
  revision: crypto.randomUUID(),
  createdAt: 1,
  description: "",
  author: "owner",
  assignee: "owner",
  status: "not-started",
  priority: "low",
  dueOn: null,
  latestRun: null,
};

const snapshot = (source: ItemSource): ItemIndex => ({
  source,
  version: 1,
  tasksVersion: 1,
  items: [
    { id: tag, kind: "tag", title: "Follow up", tagIds: [], updatedAt: 1 },
    {
      id: first,
      kind: "task",
      title: source.initial ? "A1" : "B1",
      tagIds: [tag],
      updatedAt: source.initial ? 5 : 4,
      task: source.initial
        ? fields
        : { ...fields, priority: "medium", dueOn: "2027-02-01" },
    },
    {
      id: second,
      kind: "task",
      title: source.initial ? "A2" : "B2",
      tagIds: [],
      updatedAt: source.initial ? 2 : 6,
      task: source.initial
        ? {
            ...fields,
            status: "completed",
            priority: "high",
            dueOn: "2027-02-02",
          }
        : {
            ...fields,
            assignee: null,
            priority: "urgent",
            dueOn: "2027-02-03",
          },
    },
  ],
  relations: [{ firstId: first, secondId: second }],
  edges: [{ kind: "dependency", sourceId: first, targetId: second }],
});

const initialIndex = snapshot(personal);
const sharedIndex = snapshot(team);
const tasks: Tasks.Model = {
  ...Tasks.initial,
  source: personal,
  index: tasksFromItems(initialIndex),
  dependencyEdges: initialIndex.edges!,
  list: "all",
  filters: taskListFilters.all,
};
const ready: WorkspaceItemSync = {
  source: team,
  snapshot: sharedIndex,
  status: "ready",
  progress: 1,
};
const soup = {
  ...Soup.initial,
  sources: [personal, team],
  workspaceSync: { [team.workspaceId]: ready },
};
const listFor = (
  model: Tasks.Model,
  selection: Soup.Model & { activeWorkspaceIds?: readonly string[] | null },
  editors: Parameters<typeof taskListWorkspaces>[3],
) =>
  taskListWorkspaces(
    model,
    {
      ...selection,
      workspaceSync: {
        [personal.workspaceId]: {
          source: personal,
          status: "ready",
          snapshot: initialIndex,
          progress: 1,
        },
        ...selection.workspaceSync,
      },
    },
    selection.activeWorkspaceIds ?? null,
    editors,
  );
const { workspaces } = listFor(tasks, soup, {});
const titles = (model: Tasks.Model, sources = workspaces) =>
  taskListRows(model, sources).map(({ task }) => task.title);

it("respects active workspaces before and after discovering the inventory", () => {
  const selected = { ...soup, activeWorkspaceIds: [team.workspaceId] };
  const pending = listFor(tasks, { ...selected, sources: null }, {});
  expect(pending.loading).toBe(true);
  expect(pending.workspaces).toEqual([]);
  const active = listFor(tasks, selected, {});
  expect(titles(tasks, active.workspaces)).toEqual(["B2", "B1"]);
  expect(taskTagGroups(active.workspaces)[0]?.label).toBeUndefined();
  expect(taskTagGroups(workspaces).map(({ label }) => label)).toEqual([
    "Personal",
    "Team",
  ]);
});

it("sorts once across workspaces, retaining both rows for each identical task ID", () => {
  expect(titles(tasks)).toEqual(["B2", "A1", "B1", "A2"]);
  expect(titles({ ...tasks, sort: "priority" })).toEqual([
    "B2",
    "A2",
    "B1",
    "A1",
  ]);
  expect(titles({ ...tasks, sort: "due" })).toEqual(["B1", "A2", "B2", "A1"]);
});

it("limits My tasks to active assignments in workspaces owned by the viewer", () => {
  const mine: Tasks.Model = {
    ...tasks,
    list: "mine",
    filters: taskListFilters.mine,
  };
  expect(titles(mine)).toEqual(["A1", "B1"]);
  const readOnly = listFor(
    tasks,
    {
      ...soup,
      sources: [personal, { ...team, writable: false }],
    },
    {},
  );
  expect(titles(mine, readOnly.workspaces)).toEqual(["A1"]);
  expect(titles(tasks, readOnly.workspaces)).toEqual(titles(tasks));
});

it("isolates pending edits and discards them when the writable grant changes", () => {
  const editor = Editor.receive(
    Editor.init({ id: crypto.randomUUID(), accountId: "owner" }, team),
    sharedIndex,
  ).model;
  const task = editor.tasks.index!.tasks.find(({ id }) => id === first)!;
  const edits = {
    [first]: Edits.stage(task, Edits.init(task), { title: "Team draft" }),
  };
  const editors = {
    [team.workspaceId]: { ...editor, tasks: { ...editor.tasks, edits } },
  };
  const current = listFor(tasks, soup, editors);
  expect(titles(tasks, current.workspaces)).toEqual([
    "B2",
    "A1",
    "Team draft",
    "A2",
  ]);
  for (const source of [
    { ...team, writable: false },
    { ...team, accessRevision: "b".repeat(32) },
  ]) {
    const sync = { ...ready, source, snapshot: snapshot(source) };
    const changed = listFor(
      tasks,
      {
        ...soup,
        sources: [personal, source],
        workspaceSync: { [source.workspaceId]: sync },
      },
      editors,
    );
    expect(titles(tasks, changed.workspaces)).toEqual(titles(tasks));
  }
});

it("does not borrow personal tasks when an active shared snapshot is unreadable or incomplete", () => {
  for (const status of [
    "checking-access",
    "access-lost",
    "syncing",
    "unavailable",
  ] as const) {
    const sync = {
      ...ready,
      status,
      snapshot:
        status === "syncing" || status === "unavailable" ? null : sharedIndex,
    };
    const list = listFor(
      tasks,
      {
        ...soup,
        activeWorkspaceIds: [team.workspaceId],
        workspaceSync: { [team.workspaceId]: sync },
      },
      {},
    );
    expect(titles(tasks, list.workspaces)).toEqual([]);
    expect(list.loading).toBe(
      status === "checking-access" || status === "syncing",
    );
    expect(list.unavailable).toEqual(status === "unavailable" ? ["Team"] : []);
  }
});

it("evaluates tag, relationship and dependency filters inside each workspace", () => {
  const filtered = (patch: Partial<Tasks.Model["filters"]>) =>
    titles({ ...tasks, filters: { ...tasks.filters, ...patch } });
  expect(filtered({ tagIds: [tag] })).toEqual(["A1"]);
  expect(
    filtered({ workspaceTags: [{ workspaceId: team.workspaceId, id: tag }] }),
  ).toEqual(["B1"]);
  const linked = { relatedWorkspaceId: team.workspaceId, relatedTo: second };
  expect(filtered(linked)).toEqual(["B1"]);
  expect(filtered({ ...linked, relatedTo: tag })).toEqual(["B1"]);
  expect(filtered({ ...linked, relationType: "dependsOn" })).toEqual(["B1"]);
  expect(filtered({ ...linked, relationType: "blocks" })).toEqual([]);
  // The prerequisite in Personal is complete. Its Team counterpart is still open.
  expect(filtered({ dependencyState: "blocked" })).toEqual(["B1"]);
});

it("combines links with direct prerequisites and dependents, without following the chain", () => {
  const extra = (title: string) => ({
    ...initialIndex.items[1]!,
    id: crypto.randomUUID(),
    title,
  });
  const dependent = extra("Dependent");
  const indirect = extra("Indirect");
  const linked = extra("Linked");
  const index: ItemIndex = {
    ...initialIndex,
    items: [...initialIndex.items, dependent, indirect, linked],
    relations: [{ firstId: linked.id, secondId: first }],
    edges: [
      ...initialIndex.edges!,
      { kind: "dependency", sourceId: dependent.id, targetId: first },
      { kind: "dependency", sourceId: indirect.id, targetId: dependent.id },
    ],
  };
  const selected = taskRelationMembers(index, first);
  expect(selected?.ids).toEqual({
    [linked.id]: true,
    [second]: true,
    [dependent.id]: true,
  });
  expect(taskRelationMembers(index, first, selected)).toBe(selected);
  expect(relationMembers(index, first, selected)?.ids).toEqual({
    [linked.id]: true,
  });
  const removed = {
    ...index,
    items: index.items.filter(({ id }) => id !== first),
  };
  expect(taskRelationMembers(removed, first, selected)?.ids).toEqual({});
});

it("combines assigned tasks with explicit links to a project or tag only while the source exists", () => {
  const project = crypto.randomUUID();
  const index: ItemIndex = {
    ...initialIndex,
    items: [
      ...initialIndex.items.map((item) =>
        item.id === first
          ? { ...item, task: { ...fields, projectId: project } }
          : item,
      ),
      {
        id: project,
        kind: "project",
        title: "Launch",
        updatedAt: 1,
        tagIds: [],
      },
    ],
    relations: [project, tag].map((id) => ({ firstId: id, secondId: second })),
  };
  for (const source of [project, tag]) {
    expect(taskRelationMembers(index, source)?.ids).toEqual({
      [first]: true,
      [second]: true,
    });
    const removed = {
      ...index,
      items: index.items.filter(({ id }) => id !== source),
    };
    expect(taskRelationMembers(removed, source)?.ids).toEqual({});
  }
});
