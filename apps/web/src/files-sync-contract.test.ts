import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { vi } from "vitest";
import { FileIndex, type StoredFile } from "./files-contract.ts";
import {
  applyFileIndexChange,
  fileIndexChange,
} from "./files-sync-contract.ts";
import * as Search from "./search.ts";

vi.mock("@orumai/ui", async () => {
  const { Combobox, Popover } = await import(
    import.meta.resolve("@foldkit/ui", import.meta.resolve("@orumai/ui"))
  );
  const multi = Combobox.Multi.create();
  return {
    Popover,
    filesIconPaths: [],
    mailIconPaths: [],
    taskIconPaths: [],
    MultiCombobox: {
      Model: Combobox.Multi.Model,
      Message: Combobox.Message,
      init: (id: string) => multi.open(Combobox.Multi.init({ id })).model,
      update: multi.update,
    },
  };
});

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

it("replaces cold Files search with the replica and ignores late work", () => {
  const account = Search.init("owner");
  const cold = Search.update(
    Search.update(account, Search.Message.SelectedType({ type: "files" }))
      .model,
    Search.Message.Typed({ query: "draft" }),
  ).model;
  const unavailable = Search.Message.Loaded({
    request: cold.request!,
    response: null,
  });
  const failed = Search.update(cold, unavailable).model;
  expect(failed.failed).toBe(true);
  expect(
    Search.update(failed, Search.Message.RetriedSearch()).commands,
  ).toHaveLength(1);

  const draft = file(crypto.randomUUID(), "Draft notes", 1);
  const index = { version: 4, files: [draft], tags: [] };
  const warm = Search.receiveFileIndex(cold, index, true);
  expect(warm.response?.results.map(({ id }) => id)).toEqual([draft.id]);
  expect(warm.request).toBeNull();
  expect(warm.tagsRequest).toBeNull();
  expect(Search.update(warm, unavailable).model).toBe(warm);
  expect(
    Search.update(warm, Search.Message.RequestedTags()).commands,
  ).toBeUndefined();

  const deleted = Search.receiveFileIndex(
    warm,
    { ...index, files: [], version: 5 },
    true,
  );
  expect(deleted.response?.results).toEqual([]);
  expect(Search.receiveFileIndex(deleted, index, true)).toBe(deleted);
  const tasks = Search.update(
    warm,
    Search.Message.SelectedType({ type: "tasks" }),
  ).model;
  expect(tasks.request).not.toBeNull();
  expect(
    Search.receiveFileIndex(tasks, { ...index, version: 5 }, false).request,
  ).toBe(tasks.request);
  const switched = Search.init("another-account");
  expect(Search.update(switched, unavailable).model).toBe(switched);
  expect(switched.filesIndex).toBeNull();
});
