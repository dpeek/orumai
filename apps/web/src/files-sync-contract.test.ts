import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { vi } from "vitest";
import { FileIndex, type StoredFile } from "./files-contract.ts";
import {
  applyFileIndexChange,
  filesAccountHeader,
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

const taskFixture = (title: string, updatedAt = 1): Task => ({
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title,
  description: "",
  status: "completed",
  assignee: null,
  author: "owner",
  createdAt: 1,
  updatedAt,
  priority: null,
  dueOn: null,
  tagIds: [],
  latestRun: null,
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
    }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([draft.id]);

  const retried = Search.update(failed, Search.Message.RetriedSearch());
  expect(retried.commands?.[0]?.args).toMatchObject({ excludeFiles: true });
  const loaded = Search.Message.Loaded({
    request: retried.model.request!,
    response: { results: [task], mailIncomplete: true },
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
  const task = taskFixture("December reading list");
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

it("uses confirmed Tasks matches when All Search fails", () => {
  const task = taskFixture("Backlog fixture reading list");
  const warm = Search.receiveTaskSnapshot(
    Search.init("owner"),
    { version: 1, tasks: [task], tags: [] },
    false,
  ).model;
  const pending = Search.update(
    warm,
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const failed = Search.update(
    pending,
    Search.Message.Loaded({
      request: pending.request!,
      response: null,
    }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([task.id]);
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])("merges All with warmed Files %s and Tasks %s", (warmFiles, warmTasks) => {
  const doc = file(crypto.randomUUID(), "Backlog notes", 1);
  const task = taskFixture("Backlog reading list");
  let model = Search.init("owner");
  if (warmFiles)
    model = Search.receiveFileIndex(
      model,
      { version: 1, files: [doc], tags: [] },
      false,
    ).model;
  if (warmTasks)
    model = Search.receiveTaskSnapshot(
      model,
      { version: 1, tasks: [task], tags: [] },
      false,
    ).model;
  const pending = Search.update(
    model,
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const request = pending.request!;
  const http = Search.update(pending, Search.Message.Debounced({ request }));
  expect(http.commands?.[0]?.args).toMatchObject({
    excludeFiles: warmFiles,
    excludeTasks: warmTasks,
  });
  const docResult = {
    id: doc.id,
    kind: "file",
    title: doc.name,
    timestamp: 1,
  } as const;
  const taskResult = {
    id: task.id,
    kind: "task",
    title: task.title,
    timestamp: 1,
  } as const;
  const mailResult = {
    id: "0-0000000000001-00000000-0000-4000-8000-000000000001",
    kind: "mail",
    mailboxId: "personal",
    title: "Backlog mail",
    timestamp: 1,
  } as const;
  const loaded = Search.Message.Loaded({
    request,
    response: {
      results: [
        ...(warmFiles ? [] : [docResult]),
        ...(warmTasks ? [] : [taskResult]),
        mailResult,
      ],
      mailIncomplete: true,
    },
  });
  const complete = Search.update(http.model, loaded).model;
  expect(Search.resultsFor(complete)).toEqual([
    docResult,
    taskResult,
    mailResult,
  ]);
  expect(complete.serverResponse?.mailIncomplete).toBe(true);
  for (const switched of [Search.init(), Search.init("pilot")]) {
    expect(Search.update(switched, loaded).model).toBe(switched);
    expect(Search.resultsFor(switched)).toEqual([]);
  }
});

it("repairs an All response capped by Tasks when a complete empty snapshot arrives", () => {
  const doc = file(crypto.randomUUID(), "Backlog notes", 1);
  const index = { version: 1, files: [doc], tags: [] };
  const warm = Search.receiveFileIndex(
    Search.init("owner"),
    index,
    false,
  ).model;
  const pending = Search.update(
    warm,
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const loaded = Search.Message.Loaded({
    request: pending.request!,
    response: {
      results: Array.from({ length: searchLimit }, () => ({
        id: crypto.randomUUID(),
        kind: "task",
        title: "Backlog task",
        timestamp: 2,
      })),
      mailIncomplete: true,
    },
  });
  const empty = { version: 1, tasks: [], tags: [] };
  const outcomes = [
    Search.receiveTaskSnapshot(
      Search.update(pending, loaded).model,
      empty,
      true,
    ),
    Search.update(
      Search.receiveTaskSnapshot(pending, empty, true).model,
      loaded,
    ),
  ];
  for (const refill of outcomes) {
    expect(refill.commands?.[0]?.args).toMatchObject({
      excludeFiles: true,
      excludeTasks: true,
    });
    expect(Search.resultsFor(refill.model).map(({ id }) => id)).toEqual([
      doc.id,
    ]);
    const failed = Search.update(
      refill.model,
      Search.Message.Loaded({
        request: refill.model.request!,
        response: null,
      }),
    ).model;
    expect(failed.failed).toBe(true);
    expect(failed.serverResponse?.mailIncomplete).toBe(true);
    const retried = Search.update(failed, Search.Message.RetriedSearch());
    expect(retried.commands?.[0]?.args).toMatchObject({
      excludeFiles: true,
      excludeTasks: true,
    });
    const changed = Search.receiveTaskSnapshot(
      retried.model,
      {
        ...empty,
        version: 2,
        tasks: [taskFixture("Backlog renamed", 3)],
      },
      true,
    );
    expect(changed.commands).toBeUndefined();
    expect(changed.model.request).toBe(retried.model.request);
    expect(Search.resultsFor(changed.model).map(({ title }) => title)).toEqual([
      "Backlog renamed",
      doc.name,
    ]);
  }
});

it("finishes a tagged All query locally when the final replica arrives", () => {
  const tag = { id: crypto.randomUUID(), name: "Backlog" };
  const doc = { ...file(crypto.randomUUID(), "Notes", 2), tagIds: [tag.id] };
  const task = { ...taskFixture("Reading list"), tagIds: [tag.id] };
  const warmTasks = Search.receiveTaskSnapshot(
    Search.init("pilot"),
    { version: 1, tasks: [task], tags: [tag] },
    false,
  ).model;
  const pending = Search.update(
    {
      ...warmTasks,
      filters: { ...warmTasks.filters, tagIds: [tag.id] },
    },
    Search.Message.Opened(),
  );
  expect(pending.commands?.[0]?.args).toMatchObject({
    excludeFiles: false,
    excludeTasks: true,
    filters: { query: "", tagIds: [tag.id] },
  });
  const index = { version: 1, files: [doc], tags: [tag] };
  const complete = Search.receiveFileIndex(pending.model, index, true);
  expect(complete.commands).toEqual([]);
  expect(Search.resultsFor(complete.model).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  expect(complete.model.request).toBeNull();
  expect(complete.model.tagsRequest).toBeNull();
  expect(
    Search.update(
      complete.model,
      Search.Message.Loaded({
        request: pending.model.request!,
        response: null,
      }),
    ).model,
  ).toBe(complete.model);

  const noMail = Search.update(
    {
      ...complete.model,
      mailAvailable: false,
      filters: { ...complete.model.filters, tagIds: [] },
    },
    Search.Message.Typed({ query: "Reading" }),
  );
  expect(noMail.commands).toEqual([]);
  const deleted = Search.receiveTaskSnapshot(
    noMail.model,
    { version: 2, tasks: [], tags: [tag] },
    true,
  );
  expect(deleted.commands).toEqual([]);
  expect(Search.resultsFor(deleted.model)).toEqual([]);
  expect(deleted.model.request).toBeNull();
  expect(deleted.model.failed).toBe(false);
});

it("runs Mail immediately without tags and restores the tagged All results after opening a message", async () => {
  const tag = { id: crypto.randomUUID(), name: "Planning" };
  const task = { ...taskFixture("Backlog planning"), tagIds: [tag.id] };
  const untagged = taskFixture("Backlog review");
  const snapshot = { version: 1, tasks: [task, untagged], tags: [tag] };
  const warm = Search.receiveTaskSnapshot(
    Search.receiveFileIndex(
      Search.init("owner"),
      { version: 1, files: [], tags: [tag] },
      false,
    ).model,
    snapshot,
    false,
  ).model;
  const filtered = {
    ...warm,
    filters: { ...warm.filters, query: "Backlog", tagIds: [tag.id] },
  };
  expect(Search.resultsFor(filtered).map(({ id }) => id)).toEqual([task.id]);

  const mail = Search.update(
    filtered,
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(mail.model.filters.tagIds).toEqual([]);
  expect(mail.commands?.map(({ name }) => name)).toEqual(["LoadSearchResults"]);
  const message = {
    id: "0-0000000000001-00000000-0000-4000-8000-000000000001",
    kind: "mail",
    mailboxId: "personal",
    title: "Backlog briefing",
    timestamp: 2,
  };
  const fetchSearch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ results: [message], mailIncomplete: false }),
  );
  vi.stubGlobal("fetch", fetchSearch);
  try {
    const loaded = await Effect.runPromise(mail.commands![0]!.effect);
    expect(fetchSearch).toHaveBeenCalledWith(
      "/api/search?q=Backlog&type=mail",
      expect.objectContaining({ headers: { [filesAccountHeader]: "owner" } }),
    );
    const result = Search.update(mail.model, loaded).model;
    expect(Search.resultsFor(result)).toEqual([message]);
    const historyEntry = Search.mailReturn(result);
    expect(Search.init("owner", historyEntry)).toMatchObject({
      filters: { type: "mail", query: "Backlog", tagIds: [] },
      savedTagIds: [tag.id],
    });
    expect(Search.init("pilot", historyEntry)).toEqual(Search.init("pilot"));
    const left = Search.update(result, Search.Message.Left()).model;
    const reopened = Search.update(left, Search.Message.Opened());
    expect(reopened.commands?.map(({ name }) => name)).toEqual([
      "LoadSearchResults",
    ]);
    const all = Search.update(
      reopened.model,
      Search.Message.SelectedType({ type: "all" }),
    );
    expect(all.commands?.map(({ name }) => name)).toEqual(["LoadSearchTags"]);
    const restored = Search.update(
      all.model,
      Search.Message.LoadedTags({
        request: all.model.tagsRequest!,
        tags: [tag],
      }),
    );
    expect(restored.model.filters.tagIds).toEqual([tag.id]);
    expect(Search.resultsFor(restored.model).map(({ id }) => id)).toEqual([
      task.id,
    ]);
    expect(restored.commands).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ignores a saved tag removed during Mail and keeps an empty query idle", () => {
  const tag = { id: crypto.randomUUID(), name: "Temporary" };
  const task = { ...taskFixture("Backlog"), tagIds: [tag.id] };
  const warm = Search.receiveTaskSnapshot(
    Search.init("owner"),
    { version: 1, tasks: [task], tags: [tag] },
    false,
  ).model;
  const mail = Search.update(
    { ...warm, filters: { ...warm.filters, tagIds: [tag.id] } },
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(mail.model.request).toBeNull();
  expect(mail.commands).toEqual([]);
  const tasks = Search.update(
    mail.model,
    Search.Message.SelectedType({ type: "tasks" }),
  );
  const restored = Search.update(
    tasks.model,
    Search.Message.LoadedTags({
      request: tasks.model.tagsRequest!,
      tags: [],
    }),
  );
  expect(restored.model.filters.tagIds).toEqual([]);
  expect(Search.resultsFor(restored.model)).toEqual([]);
  expect(restored.commands).toEqual([]);
});

it("keeps only the current search and account when switching types rapidly", () => {
  const tag = { id: crypto.randomUUID(), name: "Planning" };
  const owner = Search.init("owner");
  const tagged = {
    ...owner,
    filters: { ...owner.filters, query: "Backlog", tagIds: [tag.id] },
  };
  const mail = Search.update(
    tagged,
    Search.Message.SelectedType({ type: "mail" }),
  );
  const tasks = Search.update(
    mail.model,
    Search.Message.SelectedType({ type: "tasks" }),
  );
  const lateTags = Search.Message.LoadedTags({
    request: tasks.model.tagsRequest!,
    tags: [tag],
  });
  const backToMail = Search.update(
    tasks.model,
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(Search.update(backToMail.model, lateTags).model).toBe(
    backToMail.model,
  );
  const files = Search.update(
    backToMail.model,
    Search.Message.SelectedType({ type: "files" }),
  );
  const restored = Search.update(
    files.model,
    Search.Message.LoadedTags({
      request: files.model.tagsRequest!,
      tags: [tag],
    }),
  );
  expect(restored.commands?.map(({ name }) => name)).toEqual([
    "DebounceSearch",
  ]);
  expect(restored.model.filters.tagIds).toEqual([tag.id]);

  const current = Search.update(
    restored.model,
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(
    Search.update(
      current.model,
      Search.Message.Debounced({
        request: restored.model.request!,
      }),
    ).commands,
  ).toBeUndefined();
  const lateMail = Search.Message.Loaded({
    request: mail.model.request!,
    response: null,
  });
  expect(Search.update(current.model, lateMail).model).toBe(current.model);

  const pilot = Search.init("pilot");
  expect(Search.update(pilot, lateTags).model).toBe(pilot);
  expect(Search.update(pilot, lateMail).model).toBe(pilot);
  const noMailbox = Search.update(
    {
      ...pilot,
      mailAvailable: false,
      filters: { ...pilot.filters, query: "Backlog" },
    },
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(noMailbox.commands).toEqual([]);
  expect(noMailbox.model.savedTagIds).toEqual([]);
});
