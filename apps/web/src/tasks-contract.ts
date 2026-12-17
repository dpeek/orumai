import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { ItemId, ItemTagIds, itemTagLimit, Tag } from "./items-contract.ts";
import { TaskRun } from "./task-run-contract.ts";

export const tasksPath = `${workspacePath}/tasks`;
export const tasksApi = "/api/tasks";
export const tasksVersionHeader = "x-orumai-tasks-version";
export const tasksAccountHeader = "x-orumai-tasks-account";
export const tasksChanged = "tasks.changed";
export const taskPath = (id: string) => `${tasksPath}/${id}`;
export const taskApi = (id: string) => `${tasksApi}/${id}` as const;

export const TaskList = Schema.Literals(["mine", "all"]);
export type TaskList = typeof TaskList.Type;
export const defaultTaskList = "mine";
export const taskListPath = (list: TaskList) =>
  list === defaultTaskList ? tasksPath : `${tasksPath}/${list}`;

export const taskViewPath = (viewId: string, taskId?: string) =>
  `${tasksPath}/views/${viewId}${taskId ? `/${taskId}` : ""}`;
export const taskProjectPath = (projectId: string, taskId?: string) =>
  `${tasksPath}/projects/${projectId}${taskId ? `/${taskId}` : ""}`;

export const TaskRoute = Schema.Struct({
  id: Schema.NullOr(ItemId),
  list: Schema.NullOr(TaskList),
  viewId: Schema.optionalKey(ItemId),
  projectId: Schema.optionalKey(ItemId),
});
export const taskRouteFor = (
  pathname: string,
): typeof TaskRoute.Type | null => {
  const path = pathname.replace(/\/$/u, "");
  const list = TaskList.literals.find((list) => taskListPath(list) === path);
  if (list) return { id: null, list };
  if (!path.startsWith(`${tasksPath}/`)) return null;
  const id = path.slice(tasksPath.length + 1);
  if (id === "in-review" || id === "complete") return { id: null, list: "all" };
  const isId = Schema.is(ItemId);
  const [section, collectionId, taskId, ...extra] = id.split("/");
  if (
    (section === "views" || section === "projects") &&
    isId(collectionId) &&
    (taskId === undefined || isId(taskId)) &&
    extra.length === 0
  )
    return {
      id: taskId ?? null,
      list: null,
      ...(section === "views"
        ? { viewId: collectionId }
        : { projectId: collectionId }),
    };
  return isId(id) ? { id, list: null } : null;
};

export const defaultTaskStatus = "not-started";
export const activeTaskStatuses = [
  defaultTaskStatus,
  "in-progress",
  "in-review",
] as const;
export const taskStatuses = [
  ...activeTaskStatuses,
  "completed",
  "canceled",
] as const;
export const TaskStatus = Schema.Literals(taskStatuses);
export const taskPriorities = ["low", "medium", "high", "urgent"] as const;
export const TaskPriority = Schema.NullOr(Schema.Literals(taskPriorities));
export const workspaceActorKinds = ["owner", "oru"] as const;
export const taskAuthorKinds = [...workspaceActorKinds, "contributor"] as const;
export const TaskAuthorKind = Schema.Literals(taskAuthorKinds);
export const WorkspaceActorKind = Schema.Literals(workspaceActorKinds);
export const TaskAssignee = Schema.NullOr(WorkspaceActorKind);
export const TaskProjectId = Schema.NullOr(ItemId);

// Legacy authenticated task writers act in their original private workspace.
export type WorkspaceActor = {
  accountId: string;
  kind: typeof WorkspaceActorKind.Type;
};

export const taskTitleLimit = 200;
export const taskDescriptionLimit = 20_000;
export const taskTagLimit = itemTagLimit;

export const TaskTitle = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(taskTitleLimit),
);
export const TaskDate = Schema.String.check(
  Schema.isPattern(/^(?!0000)\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }),
);
export const TaskFields = Schema.Struct({
  title: TaskTitle,
  description: Schema.String.check(Schema.isMaxLength(taskDescriptionLimit)),
  status: TaskStatus,
  priority: TaskPriority,
  dueOn: Schema.NullOr(TaskDate),
  tagIds: ItemTagIds,
});
export const TaskCreate = Schema.Struct({
  id: ItemId,
  title: TaskTitle,
  description: Schema.optional(TaskFields.fields.description),
  status: Schema.optionalKey(TaskStatus),
  priority: Schema.optional(TaskPriority),
  dueOn: Schema.optional(TaskFields.fields.dueOn),
  tagIds: Schema.optional(TaskFields.fields.tagIds),
  assignee: Schema.optionalKey(TaskAssignee),
  projectId: Schema.optionalKey(TaskProjectId),
  prerequisiteFor: Schema.optionalKey(ItemId),
});
export const TaskUpdate = Schema.Struct({
  ...TaskFields.fields,
  revision: ItemId,
  assignee: Schema.optionalKey(TaskAssignee),
  projectId: Schema.optionalKey(TaskProjectId),
});
export const TaskDelete = Schema.Struct({ revision: ItemId });
export const Task = Schema.Struct({
  ...TaskUpdate.fields,
  author: Schema.NullOr(TaskAuthorKind),
  authorName: Schema.optionalKey(Schema.String),
  assignee: TaskAssignee,
  id: ItemId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  latestRun: Schema.NullOr(TaskRun),
});
export type Task = typeof Task.Type;
export const TaskIndex = Schema.Struct({
  tasks: Schema.Array(Task),
  tags: Schema.Array(Tag),
});
export const TaskSnapshot = Schema.Struct({
  ...TaskIndex.fields,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
