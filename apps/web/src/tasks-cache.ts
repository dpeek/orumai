import { Schema } from "effect";
import { ImageMediaType } from "./image-upload.ts";
import { createReplicaCache, requestResult } from "./replica-cache.ts";
import { replicaFormats } from "./replica-formats.ts";
import { taskImageIds } from "./task-image-markdown.ts";
import { TaskSnapshot } from "./tasks-contract.ts";

export const taskImageCacheLimit = 1024 * 1024;
const accountByteLimit = 16 * taskImageCacheLimit;
const accountImageLimit = 64;

const Entry = Schema.Struct({
  taskId: Schema.String,
  imageId: Schema.String,
  body: Schema.instanceOf(Blob),
});
const decodeImages = Schema.decodeUnknownOption(
  Schema.Struct({
    generation: Schema.String,
    entries: Schema.Array(Entry),
    invalidations: Schema.Record(Schema.String, Schema.String),
  }),
);
const taskImagesKey = (accountId: string) => [accountId];
const readImages = async (store: IDBObjectStore, accountId: string) => {
  const decoded = decodeImages(
    await requestResult(store.get(taskImagesKey(accountId))),
  );
  return decoded._tag === "Some" ? decoded.value : null;
};

const reconcileTaskImages = async (
  store: IDBObjectStore,
  accountId: string,
  snapshot: typeof TaskSnapshot.Type,
) => {
  const state = await readImages(store, accountId);
  if (!state?.entries.length) return;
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
  if (entries.length < state.entries.length) return { ...state, entries };
};

export const tasksCache = createReplicaCache({
  databaseName: "orumai-tasks",
  cacheVersion: replicaFormats.tasks.cacheVersion,
  schema: TaskSnapshot,
  versionOf: (snapshot) => snapshot.version,
  // The snapshot and image reconciliation share a transaction across tabs.
  sidecar: { key: taskImagesKey, reconcile: reconcileTaskImages },
});

export type TaskImage = {
  accountId: string;
  taskId: string;
  imageId: string;
  version: number;
};

const imageKey = ({ taskId, imageId }: TaskImage) => `${taskId}/${imageId}`;

type ImageLease = { generation: string; invalidation: string | undefined };

const imageReference = async (
  store: IDBObjectStore,
  { accountId, taskId, imageId, version }: TaskImage,
) => {
  const snapshot = await tasksCache.readInStore(store, accountId);
  const task = snapshot?.tasks.find(({ id }) => id === taskId);
  if (task && taskImageIds(task.description, taskId).has(imageId))
    return "linked";
  // An individual confirmed write can reach the view before the collection.
  return snapshot && snapshot.version >= version ? "unlinked" : "unknown";
};

export const beginTaskImageRead = (
  image: TaskImage,
  isCurrent: () => boolean,
) =>
  tasksCache.withStore(
    "readwrite",
    async (store): Promise<ImageLease | null> => {
      const reference = await imageReference(store, image);
      if (reference === "unlinked" || !isCurrent()) return null;
      const state = await readImages(store, image.accountId);
      if (!isCurrent()) return null;
      if (state)
        return {
          generation: state.generation,
          invalidation: state.invalidations[imageKey(image)],
        };
      const generation = crypto.randomUUID();
      await requestResult(
        store.put(
          { generation, entries: [], invalidations: {} },
          taskImagesKey(image.accountId),
        ),
      );
      return { generation, invalidation: undefined };
    },
  );

type TaskImageResponse =
  | { kind: "loaded"; body: Blob }
  | { kind: "missing" | "unavailable" | "invalid" };

const isCacheable = (body: Blob) =>
  Schema.is(ImageMediaType)(body.type) &&
  body.size > 0 &&
  body.size <= taskImageCacheLimit;

export const resolveTaskImage = (
  image: TaskImage,
  lease: ImageLease,
  response: TaskImageResponse,
  isCurrent: () => boolean,
) =>
  tasksCache.withStore("readwrite", async (store) => {
    const { accountId, taskId, imageId } = image;
    const state = await readImages(store, accountId);
    const reference = await imageReference(store, image);
    if (
      !isCurrent() ||
      state?.generation !== lease.generation ||
      state.invalidations[imageKey(image)] !== lease.invalidation ||
      reference === "unlinked"
    )
      return null;
    const matches = (entry: typeof Entry.Type) =>
      entry.taskId === taskId && entry.imageId === imageId;
    const key = taskImagesKey(accountId);
    if (response.kind === "missing") {
      // A late response from another tab cannot undo this 404. Rotate the
      // account generation when the per-image invalidations reach their cap.
      const invalidations = {
        ...state.invalidations,
        [imageKey(image)]: crypto.randomUUID(),
      };
      const full = Object.keys(invalidations).length > accountImageLimit;
      await requestResult(
        store.put(
          {
            generation: full ? crypto.randomUUID() : state.generation,
            entries: state.entries.filter((entry) => !matches(entry)),
            invalidations: full ? {} : invalidations,
          },
          key,
        ),
      );
      return null;
    }
    const body =
      response.kind === "loaded"
        ? response.body
        : response.kind === "unavailable" && reference === "linked"
          ? (state.entries.find(matches)?.body ?? null)
          : null;
    if (body && isCacheable(body) && reference === "linked") {
      const entries = state.entries.filter((entry) => !matches(entry));
      entries.push({ taskId, imageId, body });
      let size = entries.reduce((sum, entry) => sum + entry.body.size, 0);
      while (size > accountByteLimit || entries.length > accountImageLimit)
        size -= entries.shift()!.body.size;
      await requestResult(store.put({ ...state, entries }, key));
    }
    return isCurrent() &&
      (response.kind === "loaded" || (body && isCacheable(body)))
      ? body
      : null;
  });
