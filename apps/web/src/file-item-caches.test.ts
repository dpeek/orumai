import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { cacheDocument, readCachedDocument } from "./file-document-cache.ts";
import { readCachedImagePreview } from "./file-image-preview-cache.ts";
import {
  cacheConfirmedImagePreview,
  reconcileFileCaches,
} from "./file-item-caches.ts";
import type { StoredFile } from "./files-contract.ts";
import { itemCache } from "./item-cache.ts";
import { filesFromItems } from "./item-files.ts";
import type { ItemIndex } from "./item-sync-contract.ts";

const image = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  name: "Preview.png",
  previewType: "image/png" as const,
  mediaType: "image/png",
  size: 4,
  authored: false,
  tagIds: [],
  createdAt: 1,
  updatedAt: 2,
};
const document = {
  ...image,
  id: crypto.randomUUID(),
  name: "Draft",
  mediaType: "text/markdown",
  previewType: null,
  authored: true,
};
const snapshot = (
  filesVersion: number | null,
  ...files: StoredFile[]
): ItemIndex => ({
  version: 100 + (filesVersion ?? 0),
  filesVersion,
  items: files.map(({ id, name, tagIds, updatedAt, ...file }) => ({
    kind: "file",
    id,
    title: name,
    tagIds,
    updatedAt,
    file,
  })),
  relations: [],
});
const current = () => true;
const read = () => readCachedImagePreview("owner", image, current);
const preview = new Blob(["body"], { type: image.previewType });
const writeIndex = (index: ItemIndex) =>
  itemCache.write("owner", index, new AbortController().signal);

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterEach(() => vi.unstubAllGlobals());

it("checks delayed previews against the account's file version and revision in the item cache", async () => {
  const { generation } = (await read())!;
  const live = snapshot(4, image);
  await writeIndex(live);
  await reconcileFileCaches("owner", null, filesFromItems(live)!, current);
  await cacheConfirmedImagePreview(
    "owner",
    image,
    preview,
    2,
    generation,
    current,
  );
  expect(await (await read())!.body?.text()).toBe("body");

  const changed = { ...image, revision: crypto.randomUUID() };
  await writeIndex(snapshot(5, changed));
  await cacheConfirmedImagePreview(
    "owner",
    image,
    new Blob(["late"], { type: image.previewType }),
    4,
    generation,
    current,
  );
  expect(await (await read())!.body?.text()).toBe("body");
  // A confirmed upload can precede the next file change despite the much higher item cursor.
  await cacheConfirmedImagePreview(
    "owner",
    image,
    new Blob(["next"], { type: image.previewType }),
    6,
    generation,
    current,
  );
  expect(await (await read())!.body?.text()).toBe("next");
  expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain(
    "orumai-files-index",
  );
});

it("keeps the last preview when the cached file projection is incomplete", async () => {
  const { generation } = (await read())!;
  await cacheConfirmedImagePreview(
    "owner",
    image,
    preview,
    2,
    generation,
    current,
  );
  const partial = snapshot(null);
  await writeIndex(partial);
  expect(filesFromItems(partial)).toBeNull();
  const changed = { ...image, revision: crypto.randomUUID() };
  await cacheConfirmedImagePreview(
    "owner",
    changed,
    preview,
    3,
    generation,
    current,
  );
  expect(await (await read())!.body?.text()).toBe("body");
});

it("cleans up only deleted, confirmed revisions within the active account", async () => {
  const newer = { ...document, id: crypto.randomUUID() };
  const { generation } = (await read())!;
  const before = filesFromItems(snapshot(2, image, document, newer))!;
  const after = filesFromItems(snapshot(3))!;
  await cacheConfirmedImagePreview(
    "owner",
    image,
    preview,
    2,
    generation,
    current,
  );
  const old = { file: document, markdown: "old" };
  await cacheDocument("owner", old, 2, current);
  await cacheDocument("other", old, 2, current);
  await cacheDocument("owner", { file: newer, markdown: "edited" }, 4, current);
  const body = (account = "owner") =>
    readCachedDocument(account, document.id, document.revision);

  await reconcileFileCaches("owner", before, { ...after, version: 1 }, current);
  await reconcileFileCaches("owner", before, after, () => false);
  expect(await body()).toBe("old");
  expect((await read())!.body).not.toBeNull();
  await reconcileFileCaches("owner", before, after, current);
  await cacheDocument("owner", old, 2, current);
  await cacheConfirmedImagePreview(
    "owner",
    image,
    preview,
    2,
    generation,
    current,
  );
  expect(await body()).toBeNull();
  expect((await read())!.body).toBeNull();
  expect(await body("other")).toBe("old");
  expect(await readCachedDocument("owner", newer.id, newer.revision)).toBe(
    "edited",
  );
});
