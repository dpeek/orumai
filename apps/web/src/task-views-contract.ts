import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { TaskTitle } from "./tasks-contract.ts";
import { Filters } from "./tasks-filters.ts";

export const taskViewsApi = "/api/task-views";
export const revisionedTaskViewsApi = "/api/views/tasks";
export const TaskSort = Schema.Literals(["updated", "priority", "due"]);
export const defaultTaskSort = "updated";

export const TaskViewOptions = Schema.Struct({
  filters: Filters,
  sort: TaskSort,
});

export const TaskView = Schema.Struct({
  id: ItemId,
  name: TaskTitle,
  createdAt: Schema.Number,
  ...TaskViewOptions.fields,
});
export type TaskView = typeof TaskView.Type;
export const TaskViews = Schema.Array(TaskView);

export const TaskViewUndo = Schema.Struct({ id: ItemId, receipt: ItemId });
const create = Schema.TaggedStruct("Create", { id: ItemId });
const restore = Schema.TaggedStruct("Restore", TaskViewUndo.fields);
const rename = { id: ItemId, name: TaskTitle };
const save = { id: ItemId, ...TaskViewOptions.fields };
const revision = { revision: ItemId };
export const TaskViewWrite = Schema.Union([
  create,
  Schema.TaggedStruct("Rename", rename),
  Schema.TaggedStruct("Save", save),
  Schema.TaggedStruct("Delete", TaskViewUndo.fields),
  restore,
]);
export type TaskViewWrite = typeof TaskViewWrite.Type;

export const RevisionedTaskViewWrite = Schema.Union([
  create,
  Schema.TaggedStruct("Rename", { ...rename, ...revision }),
  Schema.TaggedStruct("Save", { ...save, ...revision }),
  Schema.TaggedStruct("Delete", { ...TaskViewUndo.fields, ...revision }),
  restore,
]);
export type RevisionedTaskViewWrite = typeof RevisionedTaskViewWrite.Type;
