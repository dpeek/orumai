import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect } from "effect";
import { inertHtml } from "foldkit/html";
import * as CollectionView from "./collection-view.ts";
import { itemLink } from "./item-detail.ts";
import {
  itemsAccountHeader,
  itemsFallbackHeader,
  type IndexedItem,
  type ItemIndex,
} from "./item-sync-contract.ts";
import * as Search from "./search.ts";
import { searchLimit } from "./search-contract.ts";
import { taskProjectPath } from "./tasks-contract.ts";

vi.mock("@orumai/ui", async () => {
  return {
    filesIconPaths: [],
    linkIconPaths: [],
    listFilterIconPaths: [],
    mailIconPaths: [],
    outlineIcon: vi.fn(),
    squareChartGanttIconPaths: [],
    taskIconPaths: [],
  };
});

const taskFixture = (title: string, updatedAt = 1): IndexedItem => ({
  id: crypto.randomUUID(),
  title,
  updatedAt,
  kind: "task",
  tagIds: [],
});

const tagItem = ({ id, name }: { id: string; name: string }): IndexedItem => ({
  id,
  kind: "tag",
  title: name,
  updatedAt: 0,
  tagIds: [],
});

const doc: IndexedItem = { ...taskFixture("Backlog notes"), kind: "file" };
const project: IndexedItem = {
  ...taskFixture("Backlog project"),
  kind: "project",
};
const task = taskFixture("Backlog reading list");
const index: ItemIndex = {
  version: 1,
  items: [task, doc],
  relations: [],
};
const mailResult = {
  id: "0-0000000000001-00000000-0000-4000-8000-000000000001",
  kind: "mail",
  mailboxId: "personal",
  title: "Backlog mail",
  timestamp: 1,
} as const;

it("reopens all files related to a project against the current account's links", () => {
  const owner = Search.init("owner");
  const linked = {
    ...index,
    items: [doc, project, task, { ...doc, id: crypto.randomUUID() }],
    relations: [
      { firstId: project.id, secondId: doc.id },
      { firstId: task.id, secondId: project.id },
    ],
  };
  const warm = Search.receiveItemIndex(owner, linked, true).model;
  const files = Search.update(
    warm,
    Search.Message.SelectedType({ type: "files" }),
  ).model;
  const selected = Search.update(
    files,
    Search.Message.SelectedRelation({ id: project.id }),
  ).model;
  const saved = Search.definition(selected);
  expect(saved.query).toEqual({
    query: "",
    type: "files",
    tagIds: [],
    relatedTo: project.id,
  });
  const reopened = Search.applyView(warm, saved);
  expect(reopened.commands ?? []).toEqual([]);
  expect(Search.resultsFor(reopened.model).map(({ id }) => id)).toEqual([
    doc.id,
  ]);
  const unlinked = Search.receiveItemIndex(
    reopened.model,
    { ...linked, version: 2, relations: [] },
    true,
  );
  expect(Search.resultsFor(unlinked.model)).toEqual([]);
});

it("searches by a saved relation without text and keeps a missing source until cleared", () => {
  const linked = {
    ...index,
    relations: [{ firstId: task.id, secondId: doc.id }],
  };
  const owner = Search.receiveItemIndex(
    Search.init("owner"),
    linked,
    true,
  ).model;
  const selected = Search.update(
    owner,
    Search.Message.SelectedRelation({ id: task.id }),
  );
  expect(selected.commands ?? []).toEqual([]);
  expect(Search.resultsFor(selected.model).map((row) => row.id)).toEqual([
    doc.id,
  ]);
  const saved = Search.definition(selected.model);
  expect(saved.query.relatedTo).toBe(task.id);
  const restored = Search.applyView(owner, saved);
  expect(Search.definition(restored.model)).toEqual(saved);
  const deleted = Search.receiveItemIndex(
    restored.model,
    {
      ...index,
      version: 2,
      items: [doc],
    },
    true,
  );
  expect(deleted.model.filters.relatedTo).toBe(task.id);
  const typed = Search.update(
    deleted.model,
    Search.Message.Typed({ query: "backlog" }),
  );
  expect(typed.commands ?? []).toEqual([]);
  expect(Search.resultsFor(typed.model)).toEqual([]);
  const cleared = Search.update(
    typed.model,
    Search.Message.SelectedRelation({ id: null }),
  );
  expect(cleared.model.filters).not.toHaveProperty("relatedTo");
  expect(Search.definition(cleared.model).query).not.toHaveProperty(
    "relatedTo",
  );
  expect(Search.resultsFor(cleared.model).map((row) => row.id)).toEqual([
    doc.id,
  ]);
  expect(cleared.commands?.[0]?.args).toMatchObject({
    filters: { type: "mail" },
  });
});

it("scopes a cold relation query to items and keeps mail isolated when switching", async () => {
  const pending = Search.update(
    Search.init("owner"),
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const selected = Search.update(
    pending,
    Search.Message.SelectedRelation({ id: task.id }),
  );
  const lateMail = Search.Message.Loaded({
    request: pending.request!,
    response: { results: [mailResult], mailIncomplete: true },
  });
  expect(Search.update(selected.model, lateMail).model).toBe(selected.model);
  const fetchSearch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      results: [mailResult, { ...doc, timestamp: 2 }],
      mailIncomplete: true,
    }),
  );
  vi.stubGlobal("fetch", fetchSearch);
  try {
    const loaded = await Effect.runPromise(selected.commands![0]!.effect);
    expect(fetchSearch.mock.lastCall![1].headers).toEqual({
      [itemsAccountHeader]: "owner",
    });
    const params = new URL(
      fetchSearch.mock.lastCall![0],
      "https://example.test",
    ).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: "Backlog",
      type: "items",
      relatedTo: task.id,
    });
    const result = Search.update(selected.model, loaded).model;
    expect(Search.resultsFor(result).map((row) => row.id)).toEqual([doc.id]);
    expect(result.serverResponse?.mailIncomplete).toBe(false);
    const mail = Search.update(
      result,
      Search.Message.SelectedType({ type: "mail" }),
    );
    expect(mail.model.filters).not.toHaveProperty("relatedTo");
    expect(mail.commands?.[0]?.args).toMatchObject({
      filters: { type: "mail" },
    });
    expect(
      Search.update(mail.model, Search.Message.SelectedRelation({ id: doc.id }))
        .model,
    ).toBe(mail.model);
    const all = Search.update(
      mail.model,
      Search.Message.SelectedType({ type: "all" }),
    );
    expect(all.model.filters).not.toHaveProperty("relatedTo");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reopens a saved search against current tags and drops stale requests and results", () => {
  const tag = { id: crypto.randomUUID(), name: "Planning" };
  const saved = {
    source: "search",
    query: {
      query: "backlog",
      type: "all",
      tagIds: [crypto.randomUUID(), tag.id],
    },
    layout: "table",
    sort: "title",
    grouped: false,
    columns: ["title", "date"],
  } as const;
  const current = {
    ...Search.init("owner"),
    initialIndex: {
      ...index,
      items: [tagItem(tag), doc, { ...task, tagIds: [tag.id] }],
    },
    request: "old",
    tagsRequest: "old-tags",
    savedTagIds: [crypto.randomUUID()],
    serverResponse: { results: [mailResult], mailIncomplete: false },
  };
  const opened = Search.applyView(current, saved);
  expect(opened.commands ?? []).toEqual([]);
  expect(Search.definition(opened.model)).toEqual({
    ...saved,
    query: { ...saved.query, tagIds: [tag.id] },
  });
  expect(opened.model).toMatchObject({
    request: null,
    tagsRequest: null,
    serverResponse: null,
    savedTagIds: [],
  });
  expect(Search.resultsFor(opened.model).map((row) => row.id)).toEqual([
    task.id,
  ]);
  const changed = Search.update(
    opened.model,
    Search.Message.GotCollectionView({
      message: CollectionView.Message.ChangedColumn({
        key: "kind",
        visible: true,
      }),
    }),
  );
  expect(Search.definition(changed.model).columns).toEqual([
    "title",
    "kind",
    "date",
  ]);
});

it("keeps a saved mail search scoped to Mail with no mailbox grant", () => {
  const current = {
    ...Search.init("owner"),
    initialIndex: index,
    mailAvailable: false,
  };
  const saved = {
    ...Search.definition(current),
    query: { type: "mail", query: "backlog", tagIds: [] },
  } as const;
  const result = Search.applyView(current, saved);
  expect(Search.definition(result.model)).toEqual(saved);
  expect(Search.resultsFor(result.model)).toEqual([]);
  expect(result.commands ?? []).toEqual([]);
});

it("opens project results on the project's task list", () => {
  expect(itemLink(project, inertHtml).href).toBe(taskProjectPath(project.id));
});

it.each([
  ["tags", "tag"],
  ["links", "link"],
  ["views", "view"],
  ["projects", "project"],
] as const)(
  "loads a blank %s search remotely and then uses the item index",
  (type, kind) => {
    const owner = Search.init("owner");
    const cold = Search.update(owner, Search.Message.SelectedType({ type }));
    expect(cold.commands?.[0]?.args).toMatchObject({
      filters: { type, query: "" },
    });
    const saved = { ...taskFixture(`Backlog ${kind}`), kind };
    expect(Search.definition(cold.model).query.type).toBe(type);
    if (kind === "tag" || kind === "link")
      expect(itemLink(saved, inertHtml).href).toBe(`/app/${type}/${saved.id}`);
    const loaded = Search.update(
      cold.model,
      Search.Message.Loaded({
        request: cold.model.request!,
        response: {
          results: [
            mailResult,
            { ...doc, timestamp: 2 },
            { ...saved, timestamp: 1 },
          ],
          mailIncomplete: false,
        },
      }),
    );
    expect(Search.resultsFor(loaded.model).map((row) => row.id)).toEqual([
      saved.id,
    ]);
    const warm = Search.receiveItemIndex(
      loaded.model,
      {
        ...index,
        items: [doc, task, { ...saved, title: "Renamed" }],
      },
      true,
    );
    expect(warm.commands ?? []).toEqual([]);
    expect(Search.resultsFor(warm.model).map((row) => row.title)).toEqual([
      "Renamed",
    ]);
  },
);

it("changes layout and grouping locally, invalidating only requests with a different sort", () => {
  const data = { ...index, items: [{ ...task, updatedAt: 20 }, doc] };
  const initial = Search.receiveItemIndex(
    Search.init("owner"),
    data,
    true,
  ).model;
  const pending = Search.update(
    initial,
    Search.Message.Typed({ query: "backlog" }),
  ).model;
  const view = (message: CollectionView.Message) =>
    Search.Message.GotCollectionView({ message });
  const table = Search.update(
    pending,
    view(CollectionView.Message.SelectedLayout({ layout: "table" })),
  );
  const grouped = Search.update(
    table.model,
    view(CollectionView.Message.ChangedGrouping({ grouped: true })),
  );
  expect(table.commands ?? []).toEqual([]);
  expect(grouped.model.request).toBe(pending.request);
  expect(Search.resultsFor(grouped.model).map((r) => r.id)).toEqual([
    task.id,
    doc.id,
  ]);
  const byTitle = Search.update(
    grouped.model,
    view(CollectionView.Message.SelectedSort({ sort: "title" })),
  );
  expect(byTitle.commands?.[0]?.args).toMatchObject({
    filters: { sort: "title", type: "mail" },
  });
  expect(byTitle.model.request).not.toBe(pending.request);
  expect(Search.resultsFor(byTitle.model).map((r) => r.id)).toEqual([
    doc.id,
    task.id,
  ]);
  expect(
    Search.update(
      byTitle.model,
      Search.Message.Loaded({ request: pending.request!, response: null }),
    ).model,
  ).toBe(byTitle.model);
  const opened = Search.update(
    byTitle.model,
    view(CollectionView.Message.ChangedOpen({ open: true })),
  );
  const left = Search.update(opened.model, Search.Message.Left()).model;
  expect(left.collectionView).toEqual({
    layout: "table",
    grouped: true,
    sort: "title",
    open: false,
    hiddenColumns: [],
  });
  expect(Search.init("other").collectionView).toEqual(CollectionView.initial);
});

it("lets the index supply tags unless a cold search needs the filter first", async () => {
  const opened = Search.update(Search.init("owner"), Search.Message.Opened());
  expect(opened.commands ?? []).toEqual([]);
  const openTags = Search.Message.ChangedTagPicker({ open: true });
  const cold = Search.update(opened.model, openTags);
  expect(cold.model.tagsRequest).toBeTruthy();
  const fetchTags = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", fetchTags);
  try {
    await Effect.runPromise(cold.commands![0]!.effect);
    expect(fetchTags).toHaveBeenCalledWith(
      "/api/tags",
      expect.objectContaining({
        headers: { [itemsAccountHeader]: "owner", [itemsFallbackHeader]: "1" },
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
  const warm = Search.receiveItemIndex(opened.model, index, true);
  expect(Search.update(warm.model, openTags).model.tagsRequest).toBeNull();
});

it("uses renamed tag items in the open picker, then removes a confirmed deletion", () => {
  const tag = tagItem({ id: crypto.randomUUID(), name: "Draft" });
  const assigned = { ...task, tagIds: [tag.id] };
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    { ...index, items: [tag, assigned] },
    true,
  ).model;
  const picker = Search.update(
    warm,
    Search.Message.ChangedTagPicker({ open: true }),
  ).model;
  const query = Search.update(
    picker,
    Search.Message.QueriedTagPicker({ query: "draft" }),
  ).model;
  const renamed = Search.receiveItemIndex(
    query,
    { ...index, version: 2, items: [{ ...tag, title: "Planning" }, assigned] },
    true,
  ).model;
  const pick = Search.Message.PickedTagOption({ value: tag.id });
  expect(Search.update(renamed, pick).model).toBe(renamed);
  const matching = Search.update(
    renamed,
    Search.Message.QueriedTagPicker({ query: "plan" }),
  ).model;
  const filtered = Search.update(matching, pick).model;
  expect(filtered.filters.tagIds).toEqual([tag.id]);
  expect(filtered.tagsRequest).toBeNull();
  const deleted = Search.receiveItemIndex(
    filtered,
    { ...index, version: 3 },
    true,
  ).model;
  expect(deleted.filters.tagIds).toEqual([]);
  expect(Search.update(deleted, pick).model).toBe(deleted);
});

it("preserves saved filters through a partial item catalog and ignores its late HTTP response", () => {
  const tag = tagItem({ id: crypto.randomUUID(), name: "Planning" });
  const assigned = { ...task, tagIds: [tag.id] };
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    { ...index, items: [assigned, doc] },
    false,
  ).model;
  const saved = {
    ...Search.definition(warm),
    query: { ...warm.filters, type: "all" as const, tagIds: [tag.id] },
  };
  const opened = Search.applyView(warm, saved);
  expect(opened.commands?.map(({ name }) => name)).toEqual(["LoadSearchTags"]);
  const failed = Search.update(
    opened.model,
    Search.Message.LoadedTags({
      request: opened.model.tagsRequest!,
      tags: null,
    }),
  ).model;
  expect(Search.definition(failed)).toEqual(saved);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([assigned.id]);
  const retry = Search.update(failed, Search.Message.RequestedTags()).model;
  const recovered = Search.receiveItemIndex(
    retry,
    { ...index, version: 2, items: [assigned, doc, tag] },
    true,
  ).model;
  expect(recovered.tagsRequest).toBeNull();
  expect(Search.definition(recovered)).toEqual(saved);
  expect(
    Search.update(
      recovered,
      Search.Message.LoadedTags({
        request: retry.tagsRequest!,
        tags: [],
      }),
    ).model,
  ).toBe(recovered);
});

it("preserves filters if a skipped tag invalidates coverage at the same cursor", () => {
  const tag = tagItem({ id: crypto.randomUUID(), name: "Planning" });
  const snapshot = {
    ...index,
    items: [tag],
    tagsComplete: true,
    linksComplete: true,
  };
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    snapshot,
    true,
  ).model;
  const filtered = { ...warm, filters: { ...warm.filters, tagIds: [tag.id] } };
  const partial = Search.receiveItemIndex(
    filtered,
    { ...snapshot, tagsComplete: false, linksComplete: false },
    true,
  );
  expect(partial.model.initialIndex).toMatchObject({
    tagsComplete: false,
    linksComplete: false,
  });
  expect(partial.commands?.map(({ name }) => name)).toEqual(["LoadSearchTags"]);
  expect(Search.receiveItemIndex(partial.model, snapshot, true).model).toBe(
    partial.model,
  );
  const stale = Search.update(
    partial.model,
    Search.Message.LoadedTags({
      request: partial.model.tagsRequest!,
      tags: [],
    }),
  ).model;
  expect(stale.filters.tagIds).toEqual([tag.id]);
  const complete = Search.receiveItemIndex(
    stale,
    { ...index, version: 2 },
    true,
  ).model;
  expect(complete.filters.tagIds).toEqual([]);
});

it("restores the tagged search after leaving Mail even if the cold catalog request fails", () => {
  const tagIds = [crypto.randomUUID()];
  const mail = Search.init("owner", {
    accountId: "owner",
    query: "Backlog",
    tagIds,
  });
  const pending = Search.update(
    mail,
    Search.Message.SelectedType({ type: "all" }),
  ).model;
  const restored = Search.update(
    pending,
    Search.Message.LoadedTags({
      request: pending.tagsRequest!,
      tags: null,
    }),
  );
  expect(restored.model.filters.tagIds).toEqual(tagIds);
  expect(restored.model.savedTagIds).toEqual([]);
  expect(restored.commands?.[0]?.args).toMatchObject({ filters: { tagIds } });
});

it.each([
  ["tasks", task],
  ["files", doc],
  ["projects", project],
] as const)(
  "switches from cold %s to the item index, ignoring stale loads",
  (type, target) => {
    const query = Search.update(
      Search.update(Search.init("owner"), Search.Message.SelectedType({ type }))
        .model,
      Search.Message.Typed({ query: "backlog" }),
    ).model;
    expect(query.tagsRequest).toBeNull();
    const cold = Search.update(query, Search.Message.RequestedTags()).model;
    const unavailable = Search.Message.Loaded({
      request: cold.request!,
      response: null,
    });
    const failed = Search.update(cold, unavailable).model;
    expect(failed.failed).toBe(true);
    expect(
      Search.update(failed, Search.Message.RetriedSearch()).commands,
    ).toHaveLength(1);
    const warm = Search.receiveItemIndex(
      cold,
      { ...index, items: [doc, task, project] },
      true,
    ).model;
    expect(Search.resultsFor(warm).map(({ id }) => id)).toEqual([target.id]);
    expect(warm.request).toBeNull();
    expect(warm.tagsRequest).toBeNull();
    expect(Search.update(warm, unavailable).model).toBe(warm);
    expect(
      Search.update(
        warm,
        Search.Message.LoadedTags({ request: cold.tagsRequest!, tags: [] }),
      ).model,
    ).toBe(warm);
    expect(
      Search.update(warm, Search.Message.RequestedTags()).commands,
    ).toBeUndefined();

    const deleted = Search.receiveItemIndex(
      warm,
      { ...index, items: [], version: 2 },
      true,
    ).model;
    expect(Search.resultsFor(deleted)).toEqual([]);
    expect(Search.receiveItemIndex(deleted, index, true).model).toBe(deleted);
    const switched = Search.init("another-account");
    expect(Search.update(switched, unavailable).model).toBe(switched);
    expect(switched.initialIndex).toBeNull();
  },
);

it.each([false, true])(
  "orders tied All results by item kind, then mail (warm %s)",
  (warm) => {
    const owner = Search.init("owner");
    const tag = { ...taskFixture("Backlog"), kind: "tag" } as const;
    const link = {
      ...taskFixture("https://example.org/backlog"),
      kind: "link",
    } as const;
    const view = { ...taskFixture("Backlog view"), kind: "view" } as const;
    const initial = warm
      ? Search.receiveItemIndex(
          owner,
          { ...index, items: [view, task, tag, project, link, doc] },
          false,
        ).model
      : owner;
    const pending = Search.update(
      initial,
      Search.Message.Typed({ query: "backlog" }),
    ).model;
    const request = pending.request!;
    const http = Search.update(pending, Search.Message.Debounced({ request }));
    expect(http.commands?.[0]?.args).toMatchObject({
      filters: { type: warm ? "mail" : "all" },
    });
    const expected = [doc, link, project, tag, task, view].map(
      ({ id, title, kind }) => ({
        id,
        title,
        kind,
        timestamp: 1,
      }),
    );
    const loaded = Search.Message.Loaded({
      request,
      response: {
        results: [...(warm ? [] : expected), mailResult],
        mailIncomplete: true,
      },
    });
    const complete = Search.update(http.model, loaded).model;
    expect(Search.resultsFor(complete)).toEqual([...expected, mailResult]);
    expect(complete.serverResponse?.mailIncomplete).toBe(true);
    for (const switched of [
      Search.init(),
      Search.init("pilot"),
      Search.update(pending, Search.Message.Left()).model,
    ]) {
      expect(Search.update(switched, loaded).model).toBe(switched);
    }
  },
);

it("keeps local results through failed mail requests, retries and renames", () => {
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    index,
    false,
  ).model;
  const pending = Search.update(
    warm,
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const failed = Search.update(
    pending,
    Search.Message.Loaded({ request: pending.request!, response: null }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  const retried = Search.update(failed, Search.Message.RetriedSearch());
  expect(retried.commands?.[0]?.args).toMatchObject({
    filters: { type: "mail" },
  });
  const renamed = Search.receiveItemIndex(
    retried.model,
    {
      ...index,
      version: 2,
      items: [{ ...doc, title: "Backlog update" }],
    },
    true,
  );
  expect(renamed.commands).toBeUndefined();
  expect(renamed.model.request).toBe(retried.model.request);
  expect(Search.resultsFor(renamed.model).map(({ title }) => title)).toEqual([
    "Backlog update",
  ]);
});

it("refills mail when a capped response and the first item index arrive in either order", () => {
  const cold = Search.update(
    Search.init("owner"),
    Search.Message.Typed({ query: "backlog" }),
  ).model;
  const loaded = Search.Message.Loaded({
    request: cold.request!,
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
  const outcomes = [
    Search.receiveItemIndex(Search.update(cold, loaded).model, index, true),
    Search.update(Search.receiveItemIndex(cold, index, true).model, loaded),
  ];
  for (const outcome of outcomes) {
    expect(outcome.commands?.[0]?.args).toMatchObject({
      filters: { type: "mail" },
    });
    expect(Search.resultsFor(outcome.model).map(({ id }) => id)).toEqual([
      doc.id,
      task.id,
    ]);
    const failed = Search.update(
      outcome.model,
      Search.Message.Loaded({
        request: outcome.model.request!,
        response: null,
      }),
    ).model;
    expect(failed.failed).toBe(true);
    expect(failed.serverResponse?.mailIncomplete).toBe(true);
    const retried = Search.update(failed, Search.Message.RetriedSearch());
    const complete = Search.update(
      retried.model,
      Search.Message.Loaded({
        request: retried.model.request!,
        response: { results: [mailResult], mailIncomplete: false },
      }),
    ).model;
    expect(Search.resultsFor(complete).map(({ id }) => id)).toEqual([
      doc.id,
      task.id,
      mailResult.id,
    ]);
  }
});

it("finishes a tagged All search locally and reconciles tag removal", () => {
  const tag = { id: crypto.randomUUID(), name: "Backlog" };
  const initial = Search.init("pilot");
  const pending = Search.update(
    {
      ...initial,
      filters: { ...initial.filters, tagIds: [tag.id] },
    },
    Search.Message.Opened(),
  );
  const tagged = {
    ...index,
    items: [
      tagItem(tag),
      ...index.items.map((item) => ({ ...item, tagIds: [tag.id] })),
    ],
  };
  const complete = Search.receiveItemIndex(pending.model, tagged, true);
  expect(complete.commands).toEqual([]);
  expect(Search.resultsFor(complete.model).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  expect(complete.model.request).toBeNull();
  expect(complete.model.tagsRequest).toBeNull();
  const deleted = Search.receiveItemIndex(
    complete.model,
    { ...index, version: 2 },
    true,
  );
  expect(deleted.model.filters.tagIds).toEqual([]);
  expect(Search.resultsFor(deleted.model)).toEqual([]);
  const localOnly = Search.update(
    { ...deleted.model, mailAvailable: false },
    Search.Message.Typed({ query: "reading" }),
  );
  expect(localOnly.commands).toEqual([]);
  expect(Search.resultsFor(localOnly.model).map(({ id }) => id)).toEqual([
    task.id,
  ]);
});

it("runs Mail immediately without tags and restores the tagged All results after opening a message", async () => {
  const tag = { id: crypto.randomUUID(), name: "Planning" };
  const task = { ...taskFixture("Backlog planning"), tagIds: [tag.id] };
  const untagged = taskFixture("Backlog review");
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    { ...index, items: [tagItem(tag), task, untagged] },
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
      expect.objectContaining({ headers: { [itemsAccountHeader]: "owner" } }),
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
    expect(all.commands ?? []).toEqual([]);
    expect(all.model.filters.tagIds).toEqual([tag.id]);
    expect(Search.resultsFor(all.model).map(({ id }) => id)).toEqual([task.id]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ignores a saved tag removed during Mail and keeps an empty query idle", () => {
  const tag = { id: crypto.randomUUID(), name: "Temporary" };
  const task = { ...taskFixture("Backlog"), tagIds: [tag.id] };
  const warm = Search.receiveItemIndex(
    Search.init("owner"),
    { ...index, items: [tagItem(tag), task] },
    false,
  ).model;
  const mail = Search.update(
    { ...warm, filters: { ...warm.filters, tagIds: [tag.id] } },
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(mail.model.request).toBeNull();
  expect(mail.commands).toEqual([]);
  const refreshed = Search.receiveItemIndex(
    mail.model,
    { ...index, version: 2 },
    true,
  );
  const restored = Search.update(
    refreshed.model,
    Search.Message.SelectedType({ type: "tasks" }),
  );
  expect(restored.model.filters.tagIds).toEqual([]);
  expect(Search.resultsFor(restored.model)).toEqual([]);
  expect(restored.commands ?? []).toEqual([]);
});

it("restores saved tags from a newly available index before a late catalog reply", () => {
  const tag = { id: crypto.randomUUID(), name: "Planning" };
  const returning = Search.init("owner", {
    accountId: "owner",
    query: "Backlog",
    tagIds: [tag.id],
  });
  const cold = Search.update(
    returning,
    Search.Message.SelectedType({ type: "all" }),
  ).model;
  expect(cold.tagsRequest).toBeTruthy();
  expect(cold.request).toBeNull();
  const warm = Search.receiveItemIndex(
    cold,
    {
      ...index,
      items: [tagItem(tag), doc, { ...task, tagIds: [tag.id] }],
    },
    true,
  );
  expect(warm.model.filters.tagIds).toEqual([tag.id]);
  expect(warm.model.savedTagIds).toEqual([]);
  expect(warm.commands).toEqual([]);
  expect(Search.resultsFor(warm.model).map(({ id }) => id)).toEqual([task.id]);
  const late = Search.Message.LoadedTags({
    request: cold.tagsRequest!,
    tags: [],
  });
  expect(Search.update(warm.model, late).model).toBe(warm.model);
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

it.each(["tags", "links", "projects", "views"] as const)(
  "suspends tag assignments while browsing %s and retains Related to",
  (type) => {
    const tag = { id: crypto.randomUUID(), name: "Reference" };
    const relatedTo = crypto.randomUUID();
    const initial = Search.receiveItemIndex(
      Search.init("owner"),
      { ...index, items: [...index.items, tagItem(tag)] },
      true,
    ).model;
    const filtered = {
      ...initial,
      filters: { ...initial.filters, relatedTo, tagIds: [tag.id] },
    };
    const browsing = Search.update(
      filtered,
      Search.Message.SelectedType({ type }),
    ).model;
    expect(browsing.filters).toEqual({
      type,
      query: "",
      tagIds: [],
      relatedTo,
    });
    const definition = Search.definition(browsing);
    expect(Search.applyView(initial, definition).model.filters).toEqual(
      browsing.filters,
    );
    expect(
      Search.update(browsing, Search.Message.ChangedTagPicker({ open: true }))
        .model.tagPicker.open,
    ).toBe(false);
    expect(
      Search.update(browsing, Search.Message.SelectedType({ type: "all" }))
        .model.filters,
    ).toEqual(filtered.filters);
  },
);
