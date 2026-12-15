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
import {
  activeTaskStatuses,
  TaskPriority,
  type Task,
  TaskAssignee,
  type TaskList,
  TaskStatus,
} from "./tasks-contract.ts";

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
  relatedTo: Schema.optionalKey(ItemId),
  relationType: Schema.optionalKey(TaskRelation),
  dependencyState: Schema.optionalKey(DependencyState),
}).check(
  Schema.makeFilter(
    ({ relatedTo, relationType }) => !relationType || !!relatedTo,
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

export const toggleFilter = <Value>(values: readonly Value[], value: Value) =>
  values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];

export const taskFilterCount = ({
  statuses,
  priorities,
  assignees,
  tagIds,
  relatedTo,
  dependencyState,
}: typeof Filters.Type) =>
  statuses.length +
  priorities.length +
  assignees.length +
  tagIds.length +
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
