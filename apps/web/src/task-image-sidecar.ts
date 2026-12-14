import { Schema } from "effect";
import type { ItemIndex } from "./item-sync-contract.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { requestResult } from "./replica-cache.ts";
import { taskImageIds } from "./task-image-markdown.ts";

const Entry = Schema.Struct({
  taskId: Schema.String,
  imageId: Schema.String,
  body: Schema.instanceOf(Blob),
});
export type TaskImageEntry = typeof Entry.Type;
const decodeImages = Schema.decodeUnknownOption(
  Schema.Struct({
    generation: Schema.String,
    version: Schema.Natural,
    entries: Schema.Array(Entry),
    invalidations: Schema.Record(Schema.String, Schema.String),
  }),
);
export const taskImagesKey = (accountId: string) => [accountId];
export const readImages = async (store: IDBObjectStore, accountId: string) => {
  const decoded = decodeImages(
    await requestResult(store.get(taskImagesKey(accountId))),
  );
  return decoded._tag === "Some" ? decoded.value : null;
};

// This runs in the same transaction that replaces the shared index. The
// Tasks version is independent of changes to other kinds of item.
const reconcile = async (
  store: IDBObjectStore,
  accountId: string,
  index: ItemIndex,
) => {
  if (index.tasksVersion == null) return;
  const state = await readImages(store, accountId);
  if (!state || state.version >= index.tasksVersion) return;
  const snapshot = tasksFromItems(index);
  if (!snapshot) return;
  const tasks = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const references = new Map<string, ReadonlySet<string>>();
  const entries = state.entries.filter(({ taskId, imageId }) => {
    const task = tasks.get(taskId);
    if (!task) return false;
    const images =
      references.get(taskId) ?? taskImageIds(task.description, taskId);
    references.set(taskId, images);
    return images.has(imageId);
  });
  return { ...state, version: snapshot.version, entries };
};

export const taskImageSidecar = { key: taskImagesKey, reconcile };
