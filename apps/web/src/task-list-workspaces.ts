import type {
  ItemIndex,
  ItemSource,
  WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { sameItemSource } from "./item-sync-contract.ts";
import { includesWorkspace } from "./active-workspaces.ts";
import { readableSource, sourceSnapshot } from "./workspace-search-sources.ts";
import { workspaceSourceLabel } from "./workspace.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { taskRelationMembers } from "./item-membership.ts";
import type { Tag } from "./items-contract.ts";
import type { Task } from "./tasks-contract.ts";
import { filtersForWorkspace } from "./tasks-filters.ts";
import * as Tasks from "./tasks.ts";
import type * as WorkspaceEditor from "./workspace-editor.ts";

type SearchState = {
  sources: readonly ItemSource[] | null;
  workspaceSync: Readonly<Record<string, WorkspaceItemSync>>;
  initialIndex: ItemIndex | null;
  activeWorkspaceIds: readonly string[] | null;
};

export type TaskListWorkspace = {
  id: string;
  initial: boolean;
  name: string;
  source?: ItemSource;
  index: ItemIndex | null;
  tasks: Tasks.Model;
  tags: readonly Tag[];
};

export type TaskRow = {
  task: Task;
  workspace: TaskListWorkspace;
};

export const sortedTags = (tasks: Tasks.Model) =>
  [...(tasks.index?.tags ?? [])].sort((a, b) => a.name.localeCompare(b.name));

// Project and legacy task routes can still be opened before the inventory
// arrives. Never substitute a personal snapshot for a missing shared one.
export const taskListWorkspaces = (
  tasks: Tasks.Model,
  search: SearchState,
  editors: Readonly<Record<string, WorkspaceEditor.Model>>,
) => {
  const { sources, activeWorkspaceIds, workspaceSync, initialIndex } = search;
  const workspaces: TaskListWorkspace[] = [];
  let loading = false;
  const unavailable: string[] = [];
  if (tasks.projectId || (!sources && activeWorkspaceIds === null)) {
    const source = initialIndex?.source ?? tasks.source;
    workspaces.push({
      id: source?.workspaceId ?? "initial",
      initial: true,
      ...(source ? { source } : {}),
      name: source?.name ?? "Personal",
      tasks,
      index: initialIndex,
      tags: sortedTags(tasks),
    });
  } else if (!sources) {
    loading = true;
  } else {
    for (const source of sources) {
      const { workspaceId: id, initial } = source;
      if (!includesWorkspace(activeWorkspaceIds, id)) continue;
      const sync = workspaceSync[id];
      if (!readableSource(source, sync)) {
        loading ||= sync?.status === "checking-access";
        continue;
      }
      const name = source.name ?? (initial ? "Personal" : id);
      const index = initial ? initialIndex : sourceSnapshot(source, sync);
      let model = tasks;
      if (!initial) {
        const snapshot = tasksFromItems(index);
        const editor = editors[id];
        if (!snapshot) {
          if (!sync || sync.status === "syncing") loading = true;
          else unavailable.push(name);
        } else if (sync?.status === "unavailable") unavailable.push(name);
        // A write can be newer than the last replica. Prefer its reconciled
        // model only while the exact writable grant and snapshot still exist.
        model =
          snapshot &&
          source.writable &&
          editor &&
          sameItemSource(editor.source, source) &&
          editor.tasks.index
            ? editor.tasks
            : { ...Tasks.initial, source, index: snapshot };
      }
      workspaces.push({
        id,
        initial,
        name,
        source,
        index,
        tasks: model,
        tags: sortedTags(model),
      });
    }
  }
  return { workspaces, loading, unavailable };
};
export type TaskList = ReturnType<typeof taskListWorkspaces>;

export const taskListRows = (
  model: Tasks.Model,
  workspaces: readonly TaskListWorkspace[],
  privateMembers?: ReadonlySet<string>,
) => {
  const rows: TaskRow[] = [];
  for (const workspace of workspaces) {
    const { source, index, tasks, initial } = workspace;
    const filters = filtersForWorkspace(model.filters, source);
    if (!filters || !tasks.index || (privateMembers && !initial)) continue;
    const local = {
      ...tasks,
      filters,
      projectId: initial ? model.projectId : null,
      relationMembers: initial
        ? model.relationMembers
        : filters.relationType
          ? null
          : taskRelationMembers(index, filters.relatedTo),
      dependencyEdges: initial ? model.dependencyEdges : (index?.edges ?? []),
    };
    for (const task of Tasks.matchingTasks(local))
      if (!privateMembers || privateMembers.has(task.id))
        rows.push({ task, workspace });
  }
  rows.sort(
    (a, b) =>
      Tasks.compareTasks(model.sort, a.task, b.task) ||
      a.workspace.id.localeCompare(b.workspace.id),
  );
  return rows.map(({ task, workspace }) => ({
    task: Tasks.editedTask(workspace.tasks, task),
    workspace,
  }));
};

export const taskTagGroups = (workspaces: readonly TaskListWorkspace[]) => {
  const tagged = workspaces.filter(({ tags }) => tags.length);
  return tagged.map((workspace) => ({
    ...workspace,
    label:
      tagged.length > 1 ? workspaceSourceLabel(workspace, tagged) : undefined,
  }));
};
