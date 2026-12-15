import { scopeRevoked } from "./replica-scope.ts";
import { Schema } from "effect";
import { ImageMediaType } from "./image-upload.ts";
import { itemCache } from "./item-cache.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { requestResult } from "./replica-cache.ts";
import { taskImageIds } from "./task-image-markdown.ts";
import {
  readImages,
  taskImagesKey,
  type TaskImageEntry,
} from "./task-image-sidecar.ts";

export const taskImageCacheLimit = 1024 * 1024;
const accountByteLimit = 16 * taskImageCacheLimit;
const accountImageLimit = 64;

export type TaskImage = {
  accountId: string;
  scope?: string;
  taskId: string;
  imageId: string;
  version: number;
};

const imageKey = ({ taskId, imageId }: TaskImage) => `${taskId}/${imageId}`;

type ImageLease = {
  generation: string;
  invalidation: string | undefined;
  version: number;
};

const readReference = async (
  store: IDBObjectStore,
  { accountId, scope = accountId, taskId, imageId, version }: TaskImage,
) => {
  const [index, state] = await Promise.all([
    itemCache.readInStore(store, scope),
    readImages(store, scope),
  ]);
  const snapshot = tasksFromItems(index);
  const tasksVersion = snapshot?.version ?? 0;
  // A tab can have a newer shared cursor but older Tasks data. Never use
  // that data to reauthorize a reference superseded by another tab.
  if (snapshot && state && snapshot.version < state.version)
    return {
      state,
      tasksVersion,
      reference: version <= state.version ? "unlinked" : "unknown",
    };
  const task = snapshot?.tasks.find(({ id }) => id === taskId);
  if (task && taskImageIds(task.description, taskId).has(imageId))
    return { state, tasksVersion, reference: "linked" };
  // An individual confirmed write can reach the view before the collection.
  return {
    state,
    tasksVersion,
    reference: snapshot && snapshot.version >= version ? "unlinked" : "unknown",
  };
};

export const beginTaskImageRead = (
  image: TaskImage,
  isCurrent: () => boolean,
) =>
  itemCache.withStore(
    "readwrite",
    async (store): Promise<ImageLease | null> => {
      const { state, reference, tasksVersion } = await readReference(
        store,
        image,
      );
      if (
        reference === "unlinked" ||
        !isCurrent() ||
        scopeRevoked(image.scope ?? image.accountId)
      )
        return null;
      if (state)
        return {
          generation: state.generation,
          invalidation: state.invalidations[imageKey(image)],
          version: state.version,
        };
      const generation = crypto.randomUUID();
      await requestResult(
        store.put(
          { generation, version: tasksVersion, entries: [], invalidations: {} },
          taskImagesKey(image.scope ?? image.accountId),
        ),
      );
      return { generation, version: tasksVersion, invalidation: undefined };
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
  itemCache.withStore("readwrite", async (store) => {
    const { accountId, taskId, imageId } = image;
    const { state, reference } = await readReference(store, image);
    if (
      !isCurrent() ||
      scopeRevoked(image.scope ?? image.accountId) ||
      state?.generation !== lease.generation ||
      state.invalidations[imageKey(image)] !== lease.invalidation ||
      reference === "unlinked" ||
      // A deletion may have committed during this request, followed by
      // a partial index that can no longer confirm the reference.
      (reference === "unknown" &&
        state.version > lease.version &&
        image.version <= state.version)
    )
      return null;
    const matches = (entry: TaskImageEntry) =>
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
            version: state.version,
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
