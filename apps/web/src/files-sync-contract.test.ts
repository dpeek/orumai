import { expect, it } from "@effect/vitest";
import type { StoredFile } from "./files-contract.ts";
import {
  applyFileIndexChange,
  fileIndexChange,
} from "./files-sync-contract.ts";

const file = (id: string, name: string, createdAt: number): StoredFile => ({
  id,
  name,
  createdAt,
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
