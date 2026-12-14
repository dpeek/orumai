import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import { TaskSnapshot, tasksApi } from "./tasks-contract.ts";

export const tasksPageApi = `${tasksApi}/collection`;
const TaskPageCursor = Schema.TaggedUnion({
  Tasks: { updatedAt: Schema.Int, id: ItemId },
  Tags: { nameKey: Schema.NullOr(Schema.String) },
});

export const TaskPageRequest = Schema.Struct({
  version: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  after: Schema.fromJsonString(TaskPageCursor),
});

export const TaskPage = Schema.Struct({
  ...TaskSnapshot.fields,
  next: Schema.NullOr(TaskPageCursor),
});
export type TaskPage = typeof TaskPage.Type;

export const taskPageByteLimit = 192 * 1024;
