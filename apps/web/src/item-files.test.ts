import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { FileIndex } from "./files-contract.ts";
import { filesFromItems } from "./item-files.ts";
import type {
  IndexedFile,
  IndexedItem,
  ItemIndex,
} from "./item-sync-contract.ts";
import { searchLimit } from "./search-contract.ts";

const snapshot = (...items: IndexedItem[]): ItemIndex => ({
  version: 91,
  filesVersion: 7,
  items,
  relations: [],
});
const tag: IndexedItem = {
  id: crypto.randomUUID(),
  kind: "tag",
  title: "Planning",
  updatedAt: 0,
  tagIds: [],
};
const image: IndexedFile = {
  createdAt: 30,
  revision: crypto.randomUUID(),
  mediaType: "image/png",
  size: 128,
  authored: false,
  previewType: "image/png",
};
const upload: IndexedItem = {
  id: "10000000-0000-4000-8000-000000000000",
  kind: "file",
  title: "Preview.png",
  updatedAt: 30,
  tagIds: [],
  file: image,
};

it("projects uploads and authored documents using the Files version and creation order", () => {
  const markdown: IndexedFile = {
    createdAt: 10,
    revision: crypto.randomUUID(),
    mediaType: "text/markdown",
    size: 42,
    authored: true,
    previewType: null,
  };
  const doc = {
    ...upload,
    id: crypto.randomUUID(),
    title: "Plan / Review",
    updatedAt: 50,
    tagIds: [tag.id],
    file: markdown,
  };
  const other = { ...tag, id: crypto.randomUUID(), title: "archive" };
  const task = { ...tag, kind: "task" as const, id: crypto.randomUUID() };
  const index = snapshot(doc, tag, task, upload, other);
  Object.freeze(index.items);
  const projected = filesFromItems(index);
  expect(Schema.is(FileIndex)(projected)).toBe(true);
  expect(projected).toEqual({
    version: 7,
    files: [
      {
        ...image,
        id: upload.id,
        name: upload.title,
        updatedAt: 30,
        tagIds: [],
      },
      {
        ...markdown,
        id: doc.id,
        name: doc.title,
        updatedAt: 50,
        tagIds: [tag.id],
      },
    ],
    tags: [
      { id: other.id, name: "archive" },
      { id: tag.id, name: "Planning" },
    ],
  });
  expect(filesFromItems(index)).toBe(projected);
  const sameCursor = snapshot({ ...upload, title: "Renamed.png" });
  expect(filesFromItems(sameCursor)?.files.map(({ name }) => name)).toEqual([
    "Renamed.png",
  ]);
});

it("keeps all files past the search limit, breaking timestamp ties by descending binary ID", () => {
  const files = Array.from({ length: searchLimit + 1 }, (_, i) => ({
    ...upload,
    id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  }));
  files.push(
    { ...upload, id: "A0000000-0000-4000-8000-000000000000" },
    { ...upload, id: "a0000000-0000-4000-8000-000000000001" },
  );
  const rows = filesFromItems(snapshot(...files))?.files;
  expect(rows?.map(({ id }) => id)).toEqual(
    files.map(({ id }) => id).toReversed(),
  );
});

it("distinguishes an empty version-zero collection from unavailable or invalid coverage", () => {
  const empty = { version: 4, items: [], relations: [] };
  expect(filesFromItems({ ...empty, filesVersion: 0 })).toEqual({
    version: 0,
    files: [],
    tags: [],
  });
  expect(filesFromItems(null)).toBeNull();
  expect(filesFromItems(empty)).toBeNull();
  for (const filesVersion of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(filesFromItems({ ...empty, filesVersion })).toBeNull();
});

it("falls back for the entire list if even one file or tag is incomplete", () => {
  const { file: _, ...missing } = { ...upload, id: crypto.randomUUID() };
  for (const index of [
    snapshot(upload, missing),
    snapshot(upload, upload),
    snapshot(upload, { ...missing, file: { ...image, size: -1 } }),
    snapshot(upload, { ...missing, file: { ...image, revision: "invalid" } }),
    snapshot(upload, { ...missing, file: { ...image, createdAt: Number.NaN } }),
    snapshot(upload, { ...tag, title: "" }),
    snapshot({ ...upload, tagIds: [tag.id] }),
    { ...snapshot(upload), tagsComplete: false },
  ])
    expect(filesFromItems(index)).toBeNull();
});
