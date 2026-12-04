import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { vi } from "vitest";
import { FileIndex, type StoredFile } from "./files-contract.ts";
import {
  applyFileIndexChange,
  fileIndexChange,
} from "./files-sync-contract.ts";
import * as Search from "./search.ts";
import { searchLimit } from "./search-contract.ts";
import type { Task } from "./tasks-contract.ts";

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
    excludeFiles: false,
  });
  const failed = Search.update(cold, unavailable).model;
  expect(failed.failed).toBe(true);
  expect(
    Search.update(failed, Search.Message.RetriedSearch()).commands,
  ).toHaveLength(1);

  const draft = file(crypto.randomUUID(), "Draft notes", 1);
  const index = { version: 4, files: [draft], tags: [] };
  const { model: warm } = Search.receiveFileIndex(cold, index, true);
  expect(Search.resultsFor(warm).map(({ id }) => id)).toEqual([draft.id]);
  expect(warm.request).toBeNull();
  expect(warm.tagsRequest).toBeNull();
  expect(Search.update(warm, unavailable).model).toBe(warm);
  expect(
    Search.update(warm, Search.Message.RequestedTags()).commands,
  ).toBeUndefined();

  const { model: deleted } = Search.receiveFileIndex(
    warm,
    { ...index, files: [], version: 5 },
    true,
  );
  expect(Search.resultsFor(deleted)).toEqual([]);
  expect(Search.receiveFileIndex(deleted, index, true).model).toBe(deleted);
  const tasks = Search.update(
    warm,
    Search.Message.SelectedType({ type: "tasks" }),
  ).model;
  expect(tasks.request).not.toBeNull();
  expect(
    Search.receiveFileIndex(tasks, { ...index, version: 5 }, false).model
      .request,
  ).toBe(tasks.request);
  const switched = Search.init("another-account");
  expect(Search.update(switched, unavailable).model).toBe(switched);
  expect(switched.filesIndex).toBeNull();
});

it("retains local All matches through failure, retry, and replica changes", () => {
  const draft = file(crypto.randomUUID(), "Draft notes", 2);
  const task = {
    kind: "task" as const,
    id: crypto.randomUUID(),
    timestamp: 2,
    title: "Draft task",
  };
  const index = { version: 1, files: [draft], tags: [] };
  const { model: cold } = Search.update(
    Search.init("owner"),
    Search.Message.Typed({ query: "draft" }),
  );
  const search = Search.update(
    cold,
    Search.Message.Debounced({ request: cold.request! }),
  );
  expect(search.commands?.[0]?.args).toMatchObject({ excludeFiles: false });

  const warm = Search.receiveFileIndex(search.model, index, true);
  expect(warm.commands).toBeUndefined();
  expect(Search.resultsFor(warm.model).map(({ id }) => id)).toEqual([draft.id]);
  expect(Search.matchesRequest(warm.model, cold.request!)).toBe(true);
  const failed = Search.update(
    warm.model,
    Search.Message.Loaded({
      request: cold.request!,
      response: null,
      excludeFiles: false,
    }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([draft.id]);

  const retried = Search.update(failed, Search.Message.RetriedSearch());
  expect(retried.commands?.[0]?.args).toMatchObject({ excludeFiles: true });
  const loaded = Search.Message.Loaded({
    request: retried.model.request!,
    response: { results: [task], mailIncomplete: true },
    excludeFiles: true,
  });
  const complete = Search.update(retried.model, loaded).model;
  expect(Search.resultsFor(complete).map(({ id }) => id)).toEqual([
    draft.id,
    task.id,
  ]);
  expect(complete.serverResponse?.mailIncomplete).toBe(true);

  const renamed = Search.receiveFileIndex(
    complete,
    { ...index, version: 2, files: [{ ...draft, name: "Draft revised" }] },
    true,
  );
  expect(renamed.commands).toBeUndefined();
  expect(Search.resultsFor(renamed.model).map(({ title }) => title)).toEqual([
    "Draft revised",
    task.title,
  ]);
  const deleted = Search.receiveFileIndex(
    renamed.model,
    { ...index, version: 3, files: [] },
    true,
  );
  expect(deleted.commands).toBeUndefined();
  expect(Search.resultsFor(deleted.model)).toEqual([task]);

  const typed = Search.update(
    retried.model,
    Search.Message.Typed({ query: "unrelated" }),
  ).model;
  const files = Search.update(
    typed,
    Search.Message.SelectedType({ type: "files" }),
  ).model;
  for (const model of [
    typed,
    files,
    Search.init("another-account"),
    Search.init(),
  ]) {
    expect(Search.update(model, loaded).model).toBe(model);
    expect(Search.resultsFor(model)).toEqual([]);
  }
});

it("fills out non-file results when a cold response was capped by files", () => {
  const files = Array.from({ length: searchLimit }, (_, i) =>
    file(crypto.randomUUID(), `Draft ${i}`, i),
  );
  const index = { version: 1, files, tags: [] };
  const { model: cold } = Search.update(
    Search.init("owner"),
    Search.Message.Typed({ query: "draft" }),
  );
  const loaded = Search.Message.Loaded({
    request: cold.request!,
    response: {
      results: files.map(({ id, name, updatedAt }) => ({
        id,
        kind: "file",
        title: name,
        timestamp: updatedAt,
      })),
      mailIncomplete: false,
    },
    excludeFiles: false,
  });
  const outcomes = [
    Search.receiveFileIndex(Search.update(cold, loaded).model, index, true),
    Search.update(Search.receiveFileIndex(cold, index, true).model, loaded),
  ];
  for (const outcome of outcomes) {
    expect(outcome.commands?.[0]?.args).toMatchObject({ excludeFiles: true });
    expect(Search.resultsFor(outcome.model)).toHaveLength(searchLimit);
    const task = {
      kind: "task" as const,
      id: crypto.randomUUID(),
      title: "Draft task",
      timestamp: 40,
    };
    const complete = Search.update(
      outcome.model,
      Search.Message.Loaded({
        request: outcome.model.request!,
        response: { results: [task], mailIncomplete: false },
        excludeFiles: true,
      }),
    ).model;
    expect(Search.resultsFor(complete)).toHaveLength(searchLimit);
    expect(
      Search.resultsFor(complete)
        .slice(8, 11)
        .map(({ title }) => title),
    ).toEqual(["Draft 41", "Draft 40", task.title]);
  }
});

it("uses a complete Tasks snapshot for search and discards superseded HTTP replies", () => {
  const task: Task = {
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    title: "December reading list",
    description: "",
    status: "completed",
    assignee: null,
    author: "owner",
    createdAt: 1,
    updatedAt: 1,
    priority: null,
    dueOn: null,
    tagIds: [],
    latestRun: null,
  };
  const snapshot = { version: 1, tasks: [task], tags: [] };
  const selectTasks = Search.Message.SelectedType({ type: "tasks" });
  const query = Search.Message.Typed({ query: "December" });
  const cold = Search.update(Search.init("owner"), selectTasks).model;
  const pending = Search.update(cold, query).model;
  const http = Search.update(
    pending,
    Search.Message.Debounced({ request: pending.request! }),
  );
  expect(http.commands?.[0]?.args).toMatchObject({
    accountId: "owner",
    filters: { query: "December", type: "tasks" },
  });
  const response = {
    results: [
      {
        id: task.id,
        kind: "task" as const,
        title: task.title,
        timestamp: task.updatedAt,
      },
    ],
    mailIncomplete: false,
  };
  const loaded = Search.Message.Loaded({
    request: pending.request!,
    response,
    excludeFiles: false,
  });
  expect(Search.resultsFor(Search.update(pending, loaded).model)).toEqual(
    response.results,
  );

  const warm = Search.receiveTaskSnapshot(pending, snapshot, true);
  expect(warm.commands).toEqual([]);
  expect(Search.resultsFor(warm.model)).toEqual(response.results);
  expect(warm.model.tagsRequest).toBeNull();
  const loadedTags = Search.Message.LoadedTags({
    request: pending.tagsRequest!,
    tags: [],
  });
  for (const model of [
    warm.model,
    Search.update(pending, Search.Message.SelectedType({ type: "mail" })).model,
    Search.update(pending, Search.Message.Left()).model,
    Search.init(),
    Search.init("pilot"),
  ]) {
    expect(Search.matchesRequest(model, pending.request!)).toBe(false);
    expect(Search.matchesRequest(model, pending.tagsRequest!)).toBe(false);
    expect(Search.update(model, loaded).model).toBe(model);
    expect(Search.update(model, loadedTags).model).toBe(model);
  }

  const warmedInTasks = Search.receiveTaskSnapshot(
    Search.init("owner"),
    snapshot,
    false,
  ).model;
  const selected = Search.update(warmedInTasks, selectTasks);
  expect(selected.commands ?? []).toEqual([]);
  const typed = Search.update(selected.model, query);
  expect(typed.commands).toEqual([]);
  expect(Search.resultsFor(typed.model)).toEqual(response.results);
  const opened = Search.update(typed.model, Search.Message.Opened());
  expect(opened.commands ?? []).toEqual([]);
  expect(Search.resultsFor(opened.model)).toEqual(response.results);

  const renamed = Search.receiveTaskSnapshot(
    opened.model,
    { ...snapshot, version: 2, tasks: [{ ...task, title: "December notes" }] },
    true,
  );
  expect(Search.resultsFor(renamed.model)[0]?.title).toBe("December notes");
  const deleted = Search.receiveTaskSnapshot(
    renamed.model,
    { ...snapshot, version: 3, tasks: [] },
    true,
  );
  expect(deleted.commands).toEqual([]);
  expect(deleted.model.request).toBeNull();
  expect(Search.resultsFor(deleted.model)).toEqual([]);
  expect(Search.receiveTaskSnapshot(deleted.model, snapshot, true).model).toBe(
    deleted.model,
  );
});
