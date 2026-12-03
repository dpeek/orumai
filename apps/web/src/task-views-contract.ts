import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { TaskTitle } from "./tasks-contract.ts";
import { Filters } from "./tasks-filters.ts";

export const taskViewsApi = "/api/task-views";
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
export const TaskViewWrite = Schema.Union([
  Schema.TaggedStruct("Create", { id: ItemId }),
  Schema.TaggedStruct("Rename", { id: ItemId, name: TaskTitle }),
  Schema.TaggedStruct("Save", { id: ItemId, ...TaskViewOptions.fields }),
  Schema.TaggedStruct("Delete", TaskViewUndo.fields),
  Schema.TaggedStruct("Restore", TaskViewUndo.fields),
]);
export type TaskViewWrite = typeof TaskViewWrite.Type;
