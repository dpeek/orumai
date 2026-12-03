import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  cacheImagePreview,
  clearCachedImagePreviews,
  imagePreviewLimit,
  readCachedImagePreview,
  reconcileCachedImagePreviews,
  removeCachedImagePreview,
} from "./file-image-preview-cache.ts";

const file = (id: string, size = imagePreviewLimit, revision = "first") => ({
  id,
  revision,
  size,
  previewType: "image/png" as const,
  mediaType: "image/png",
  name: id + ".png",
  authored: false,
  createdAt: 0,
  updatedAt: 0,
  tagIds: [],
});
const current = () => true;
const body = (size = imagePreviewLimit, type = "image/png") =>
  new Blob([new Uint8Array(size)], { type });
const read = (preview: ReturnType<typeof file>, account = "owner") =>
  readCachedImagePreview(account, preview, current);
const save = async (preview: ReturnType<typeof file>, account = "owner") => {
  const cached = await read(preview, account);
  await cacheImagePreview(
    account,
    preview,
    body(preview.size),
    1,
    cached!.generation,
    current,
  );
};

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterEach(() => vi.unstubAllGlobals());

it("evicts the least recently used images within the account budget", async () => {
  const first = file("first");
  const second = file("second");
  for (const preview of [
    first,
    second,
    ...Array.from({ length: 14 }, (_, i) => file("image-" + i)),
  ])
    await save(preview);
  await save(second, "other");
  expect((await read(first))?.body?.size).toBe(imagePreviewLimit);
  await save(file("new"));
  expect((await read(second))?.body).toBeNull();
  expect((await read(first))?.body?.size).toBe(imagePreviewLimit);
  expect((await read(second, "other"))?.body?.size).toBe(imagePreviewLimit);
});

it("rejects large bodies and mismatches in type, size, or revision", async () => {
  const oversized = file("large", imagePreviewLimit + 1);
  await save(oversized);
  expect((await read(oversized))?.body).toBeNull();
  const preview = file("small", 8);
  const cached = await read(preview);
  await cacheImagePreview(
    "owner",
    preview,
    body(8, "image/gif"),
    1,
    cached!.generation,
    current,
  );
  await cacheImagePreview(
    "owner",
    preview,
    body(7),
    1,
    cached!.generation,
    current,
  );
  expect((await read(preview))?.body).toBeNull();
  await save(preview);
  expect((await read({ ...preview, revision: "second" }))?.body).toBeNull();
});

it("purges deleted and superseded revisions and rejects late writes from another tab", async () => {
  const deleted = file("deleted", 8);
  const renamed = file("renamed", 8);
  const next = { ...renamed, revision: "second" };
  await save(deleted);
  await save(renamed);
  const request = await read(deleted);
  await reconcileCachedImagePreviews(
    "owner",
    { files: [next], tags: [], version: 2 },
    current,
  );
  for (const preview of [renamed, deleted]) {
    await cacheImagePreview(
      "owner",
      preview,
      body(8),
      1,
      request!.generation,
      current,
    );
    expect((await read(preview))?.body).toBeNull();
  }
  await cacheImagePreview(
    "owner",
    next,
    body(8),
    2,
    request!.generation,
    current,
  );
  await reconcileCachedImagePreviews(
    "owner",
    { files: [renamed, deleted], tags: [], version: 1 },
    current,
  );
  expect((await read(next))?.body?.size).toBe(8);
});

it("fences in-flight writes across a confirmed delete and account cleanup", async () => {
  const preview = file("removed", 8);
  const request = await read(preview);
  await removeCachedImagePreview("owner", preview.id, current);
  await cacheImagePreview(
    "owner",
    preview,
    body(8),
    1,
    request!.generation,
    current,
  );
  expect((await read(preview))?.body).toBeNull();

  await save(preview);
  await save(preview, "other");
  const oldSession = await read(preview);
  await clearCachedImagePreviews("other");
  const newSession = await read(preview);
  await cacheImagePreview(
    "owner",
    preview,
    body(8),
    1,
    oldSession!.generation,
    current,
  );
  expect(newSession?.body).toBeNull();
  expect((await read(preview))?.body).toBeNull();
  expect((await read(preview, "other"))?.body?.size).toBe(8);
});

it("drops reads and writes when the view becomes stale while IndexedDB opens", async () => {
  const preview = file("pending", 8);
  await save(preview);
  const request = await read(preview);
  let active = true;
  const isCurrent = () => active;
  const pendingRead = readCachedImagePreview("owner", preview, isCurrent);
  const pendingWrite = cacheImagePreview(
    "owner",
    file("late", 8),
    body(8),
    1,
    request!.generation,
    isCurrent,
  );
  active = false;
  expect(await pendingRead).toBeNull();
  await pendingWrite;
  expect((await read(file("late", 8)))?.body).toBeNull();
});
