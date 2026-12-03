import { Action, Source } from "@yielded/sync";
import { Schema } from "effect";
import { Task, TaskSnapshot, tasksApi } from "./tasks-contract.ts";
import { ItemId, Tag, tagNameKey } from "./items-contract.ts";
import { compareBinary, diffById, mergeById } from "./replica-records.ts";

export const tasksSyncPath = `${tasksApi}/sync`;
type Snapshot = typeof TaskSnapshot.Type;

const TaskSnapshotChange = Schema.Struct({
  version: TaskSnapshot.fields.version,
  tasks: Schema.Array(Task),
  removedTasks: Schema.Array(ItemId),
  tags: Schema.Array(Tag),
  removedTags: Schema.Array(ItemId),
});
type TaskSnapshotChange = typeof TaskSnapshotChange.Type;

export const TaskSnapshotSource = Source.make({
  kind: "tasks",
  path: tasksSyncPath,
  schemaVersion: 1,
  snapshot: TaskSnapshot,
  event: TaskSnapshotChange,
  actions: [
    Action.make("project", {
      payload: TaskSnapshot.fields.version,
      success: TaskSnapshot.fields.version,
      error: Schema.Never,
    }),
  ],
});

const taskEquals = Schema.toEquivalence(Task);
const tagEquals = Schema.toEquivalence(Tag);

export const taskSnapshotChange = (
  before: Snapshot,
  after: Snapshot,
): TaskSnapshotChange => {
  const tasks = diffById(before.tasks, after.tasks, taskEquals);
  const tags = diffById(before.tags, after.tags, tagEquals);
  return {
    version: after.version,
    tasks: tasks.changed,
    removedTasks: tasks.removed,
    tags: tags.changed,
    removedTags: tags.removed,
  };
};

export const applyTaskSnapshotChange = (
  index: Snapshot,
  change: TaskSnapshotChange,
): Snapshot =>
  change.version <= index.version
    ? index
    : {
        version: change.version,
        tasks: mergeById(index.tasks, change.tasks, change.removedTasks).sort(
          (a, b) => b.updatedAt - a.updatedAt || compareBinary(b.id, a.id),
        ),
        tags: mergeById(index.tags, change.tags, change.removedTags).sort(
          (a, b) => compareBinary(tagNameKey(a.name), tagNameKey(b.name)),
        ),
      };
