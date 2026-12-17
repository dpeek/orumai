import { Schema } from "effect";
import { matchesRelation, type RelationMembers } from "./item-membership.ts";
import type { ItemEdge } from "./item-relations-contract.ts";
import {
  dependencyClosure,
  dependencyNeighbors,
  TaskRelation,
  taskRelations,
} from "./item-relationships.ts";
import { ItemId } from "./items-contract.ts";
import type { ItemSource } from "./item-sync-contract.ts";
import { WorkspaceItemRef } from "./search-contract.ts";
import {
  activeTaskStatuses,
  TaskPriority,
  type Task,
  TaskAssignee,
  type TaskList,
  TaskStatus,
} from "./tasks-contract.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const DependencyState = Schema.Literals([
  "ready",
  "blocked",
  "blocking",
]);
export const Filters = Schema.Struct({
  statuses: Schema.Array(TaskStatus),
  priorities: Schema.Array(TaskPriority),
  assignees: Schema.Array(TaskAssignee),
  tagIds: Schema.Array(ItemId),
  workspaceTags: Schema.optionalKey(Schema.Array(WorkspaceItemRef)),
  relatedTo: Schema.optionalKey(ItemId),
  relatedWorkspaceId: Schema.optionalKey(WorkspaceId),
  relationType: Schema.optionalKey(TaskRelation),
  dependencyState: Schema.optionalKey(DependencyState),
}).check(
  Schema.makeFilter(
    ({ relatedTo, relationType, relatedWorkspaceId }) =>
      !!relatedTo || (!relationType && !relatedWorkspaceId),
  ),
);
export const emptyFilters: typeof Filters.Type = {
  statuses: [],
  priorities: [],
  assignees: [],
  tagIds: [],
};
export const taskListFilters: Record<TaskList, typeof Filters.Type> = {
  mine: { ...emptyFilters, statuses: activeTaskStatuses, assignees: ["owner"] },
  all: emptyFilters,
};

// Legacy IDs belong to the initial workspace. Project each filter before
// looking up local IDs, so two replicas can safely contain the same UUID.
export const filtersForWorkspace = (
  filters: typeof Filters.Type,
  source?: ItemSource,
): typeof Filters.Type | null => {
  const workspaceId =
    source?.initial === false ? source.workspaceId : undefined;
  const { workspaceTags = [], relatedWorkspaceId, ...local } = filters;
  if (local.relatedTo && relatedWorkspaceId !== workspaceId) return null;
  if (local.tagIds.length || workspaceTags.length) {
    if (workspaceId)
      local.tagIds = workspaceTags
        .filter((tag) => tag.workspaceId === workspaceId)
        .map((tag) => tag.id);
    if (!local.tagIds.length) return null;
  }
  // "Me" is stored as the workspace owner's role. A reader cannot
  // inherit somebody else's assignments through that role.
  const owned =
    source?.initial === false
      ? (source.owner ?? source.writable === true)
      : source?.writable !== false;
  if (!owned && local.assignees.includes("owner")) {
    local.assignees = local.assignees.filter((value) => value !== "owner");
    if (!local.assignees.length) return null;
  }
  return local;
};

export const toggleFilter = <Value>(values: readonly Value[], value: Value) =>
  values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];

export const taskFilterCount = ({
  statuses,
  priorities,
  assignees,
  tagIds,
  workspaceTags,
  relatedTo,
  dependencyState,
}: typeof Filters.Type) =>
  statuses.length +
  priorities.length +
  assignees.length +
  tagIds.length +
  (workspaceTags?.length ?? 0) +
  (relatedTo ? 1 : 0) +
  (dependencyState ? 1 : 0);

const active = (task: Task) =>
  activeTaskStatuses.some((status) => status === task.status);

export const blockedTaskIds = (
  tasks: readonly Pick<Task, "id" | "status">[],
  edges: readonly ItemEdge[],
): ReadonlySet<string> => {
  // Only completed work releases a dependency. A task missing while the
  // two replicas converge must never make a dependent task look ready.
  const completed = new Set(
    tasks.filter((task) => task.status === "completed").map((task) => task.id),
  );
  const unresolved = new Set(
    edges
      .filter((edge) => !completed.has(edge.targetId))
      .map((edge) => edge.targetId),
  );
  return dependencyClosure(edges, unresolved, "blocks");
};

const stateIds = (
  state: typeof DependencyState.Type,
  tasks: readonly Task[],
  edges: readonly ItemEdge[],
) => {
  if (state === "blocking") {
    const needed = dependencyClosure(
      edges,
      new Set(tasks.filter(active).map((task) => task.id)),
      "dependsOn",
    );
    return new Set(
      tasks
        .filter((task) => task.status !== "completed" && needed.has(task.id))
        .map((task) => task.id),
    );
  }
  const blocked = blockedTaskIds(tasks, edges);
  return new Set(
    tasks
      .filter((task) =>
        state === "ready"
          ? task.status === "not-started" && !blocked.has(task.id)
          : active(task) && blocked.has(task.id),
      )
      .map((task) => task.id),
  );
};

const relationIds = (
  relation: TaskRelation,
  target: string,
  tasks: readonly Task[],
  edges: readonly ItemEdge[],
) => {
  const query = taskRelations[relation];
  if (query.target === "project")
    return new Set(
      tasks.filter((task) => task.projectId === target).map((task) => task.id),
    );
  if (!tasks.some((task) => task.id === target)) return new Set<string>();
  return dependencyNeighbors(edges, target, query.fromTarget, query.transitive);
};

export const taskPredicate = (
  filters: typeof Filters.Type,
  tasks: readonly Task[],
  members: RelationMembers | null,
  edges: readonly ItemEdge[] | null,
) => {
  const { relationType, relatedTo, dependencyState } = filters;
  if ((relationType || dependencyState) && !edges) return () => false;
  const related =
    relationType && relatedTo && edges
      ? relationIds(relationType, relatedTo, tasks, edges)
      : undefined;
  const state =
    dependencyState && edges
      ? stateIds(dependencyState, tasks, edges)
      : undefined;
  return (task: Task) =>
    matchesTaskFilters(task, filters, members, related, state);
};

export const matchesTaskFilters = (
  task: Task,
  filters: typeof Filters.Type,
  members?: RelationMembers | null,
  related?: ReadonlySet<string>,
  state?: ReadonlySet<string>,
) =>
  (filters.relationType
    ? related?.has(task.id) === true
    : matchesRelation(task.id, filters.relatedTo, members)) &&
  (!filters.dependencyState || state?.has(task.id) === true) &&
  (!filters.statuses.length || filters.statuses.includes(task.status)) &&
  (!filters.priorities.length || filters.priorities.includes(task.priority)) &&
  (!filters.assignees.length || filters.assignees.includes(task.assignee)) &&
  (!filters.tagIds.length ||
    task.tagIds.some((id) => filters.tagIds.includes(id)));
