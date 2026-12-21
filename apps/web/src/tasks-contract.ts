import { Schema } from "effect";
import { ItemId, ItemTagIds, itemTagLimit, Tag } from "./items-contract.ts";
import { TaskRun } from "./task-run-contract.ts";

export {
  defaultTaskList,
  TaskList,
  taskListPath,
  taskPath,
  taskProjectPath,
  TaskRoute,
  taskRouteFor,
  tasksPath,
  taskViewPath,
} from "./tasks-route.ts";

export const tasksApi = "/api/tasks";
export const tasksVersionHeader = "x-orumai-tasks-version";
export const tasksAccountHeader = "x-orumai-tasks-account";
export const tasksChanged = "tasks.changed";
export const taskApi = (id: string) => `${tasksApi}/${id}` as const;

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
export const taskStatusLabels = {
  "not-started": "Not started",
  "in-progress": "In progress",
  "in-review": "In review",
  completed: "Complete",
  canceled: "Cancelled",
} satisfies Record<typeof TaskStatus.Type, string>;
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
