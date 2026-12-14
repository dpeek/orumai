import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { FileIndex, type StoredFile } from "./files-contract.ts";
import {
  applyFileIndexChange,
  fileIndexChange,
} from "./files-sync-contract.ts";
const file = (id: string, name: string, createdAt: number): StoredFile => ({
  id,
  name,
  createdAt,
  updatedAt: createdAt,
  revision: id,
  mediaType: "application/octet-stream",
  size: 8,
  authored: false,
  previewType: null,
  tagIds: [],
});

it("replicates only changed metadata and applies tag removal alongside its file changes", () => {
  const tag = { id: crypto.randomUUID(), name: "Archive" };
  const removedTag = { id: crypto.randomUUID(), name: "Draft" };
  const unchanged = file(crypto.randomUUID(), "same.txt", 4);
  const removed = file(crypto.randomUUID(), "removed.txt", 3);
  const changed = {
    ...file(crypto.randomUUID(), "renamed.txt", 2),
    tagIds: [removedTag.id],
  };
  const added = file(crypto.randomUUID(), "new.txt", 5);
  const renamedTag = { ...tag, name: "Final" };
  const before = {
    version: 4,
    files: [unchanged, removed, changed],
    tags: [tag, removedTag],
  };
  const after = {
    version: 7,
    files: [added, unchanged, { ...changed, tagIds: [] }],
    tags: [renamedTag],
  };

  const change = fileIndexChange(before, after);
  expect(change).toEqual({
    version: 7,
    files: [added, after.files[2]],
    removedFiles: [removed.id],
    tags: [renamedTag],
    removedTags: [removedTag.id],
  });
  expect(applyFileIndexChange(before, change)).toEqual(after);
  expect(applyFileIndexChange(after, change)).toBe(after);
});

it("requires the D1 update time and replicates it without reordering Files", () => {
  const older = file(crypto.randomUUID(), "older.txt", 10);
  const newer = file(crypto.randomUUID(), "newer.txt", 20);
  const { updatedAt: _, ...legacyFile } = older;
  const before = { version: 3, files: [newer, older], tags: [] };
  expect(Schema.is(FileIndex)({ ...before, files: [legacyFile] })).toBe(false);
  const edited = { ...older, updatedAt: 30 };
  const after = { ...before, version: 4, files: [newer, edited] };
  const change = fileIndexChange(before, after);
  expect(change.files).toEqual([edited]);
  expect(applyFileIndexChange(before, change)).toEqual(after);
});
