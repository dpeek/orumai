import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect } from "effect";
import * as CollectionView from "./collection-view.ts";
import {
  collectionHref,
  collectionLocationFor,
} from "./collection-location.ts";
import { itemHref } from "./item-paths.ts";
import {
  itemsAccountHeader,
  itemReadHeaders,
  itemsFallbackHeader,
  type IndexedItem,
  type ItemIndex,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import * as Search from "./search.ts";
import * as Soup from "./soup.ts";
import { searchLimit, searchResultKey } from "./search-contract.ts";
import { scopeSearchView } from "./saved-views-contract.ts";
import { taskProjectPath } from "./tasks-contract.ts";

vi.mock("@orumai/ui", async () => {
  return {
    filesIconPaths: [],
    peopleIconPaths: [],
    linkIconPaths: [],
    listFilterIconPaths: [],
    mailIconPaths: [],
    outlineIcon: vi.fn(),
    squareChartGanttIconPaths: [],
    taskIconPaths: [],
  };
});

const init = (...args: Parameters<typeof Search.init>) =>
  Search.withSoup(Search.init(...args), Soup.initial);
const receiveWorkspaceSources = (
  model: Search.Context,
  sources: readonly ItemSource[],
  active: boolean,
) => Search.receiveSoup(model, Soup.receive(model.soup, { sources }), active);
const receiveWorkspaceSync = (
  model: Search.Context,
  sync: WorkspaceItemSync,
  active: boolean,
) => Search.receiveSoup(model, Soup.receive(model.soup, sync), active, sync);
const receiveItemIndex = (
  model: Search.Context,
  index: ItemIndex,
  active: boolean,
) =>
  index.source
    ? receiveWorkspaceSync(
        model,
        {
          source: index.source,
          snapshot: index,
          status: "ready",
          progress: index.version,
        },
        active,
      )
    : Search.receiveSoup(model, Soup.receive(model.soup, index), active);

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

it("keeps accepted Search rows during a live mail recheck and a retryable failure", () => {
  const search = init("owner");
  const response = { results: [mailResult], mailIncomplete: false };
  const visible = {
    ...search,
    filters: { ...search.filters, type: "mail" as const, query: "backlog" },
    serverResponse: response,
  };
  const refresh = Search.update(visible, Search.Message.RefreshedResults()).model;
  expect(refresh.backgroundRequest).toBe(true);
  expect(Search.resultsFor(refresh)).toEqual([mailResult]);
  const failed = Search.update(
    refresh,
    Search.Message.Loaded({ request: refresh.request!, response: null }),
  ).model;
  expect(failed.backgroundFailed).toBe(true);
  expect(Search.resultsFor(failed)).toEqual([mailResult]);
  const retry = Search.update(failed, Search.Message.RefreshedResults()).model;
  const done = Search.update(
    retry,
    Search.Message.Loaded({ request: retry.request!, response }),
  ).model;
  expect(done.request).toBeNull();
  expect(done.backgroundFailed).toBe(false);
  expect(Search.resultsFor(done)).toEqual([mailResult]);
  const cancelled = Search.update(retry, Search.Message.Left()).model;
  expect(cancelled.request).toBeNull();
  expect(
    Search.update(
      cancelled,
      Search.Message.Loaded({ request: retry.request!, response }),
    ).model,
  ).toBe(cancelled);
});

it("selects results within their workspace or mailbox, including legacy search rows", () => {
  const personal = crypto.randomUUID();
  const shared = crypto.randomUUID();
  const row = { ...task, timestamp: 1 };
  expect(Search.resultSelection(row, personal)).toEqual({
    workspaceId: personal,
    id: row.id,
  });
  expect(
    Search.resultSelection({ ...row, workspaceId: shared }, personal),
  ).toEqual({
    workspaceId: shared,
    id: row.id,
  });
  expect(Search.resultSelection(row)).toBeNull();
  expect(Search.resultSelection(mailResult, personal)).toEqual({
    mailboxId: mailResult.mailboxId,
    id: mailResult.id,
  });
  const previousMatch = { ...mailResult, threadId: "conversation" };
  const nextMatch = { ...previousMatch, id: mailResult.id.replace(/1$/u, "2") };
  expect(searchResultKey(nextMatch)).toBe(searchResultKey(previousMatch));
  expect(searchResultKey({ ...nextMatch, mailboxId: "work" })).not.toBe(
    searchResultKey(previousMatch),
  );
  expect(Search.resultSelection(nextMatch)).toEqual({
    mailboxId: nextMatch.mailboxId,
    id: nextMatch.id,
  });
});

it("keeps the split preference when switching views or resizing the search list", () => {
  const initial = init("owner", undefined, true);
  const wide = Search.update(
    initial,
    Search.Message.ChangedLayoutWidth({ wide: true }),
  ).model;
  expect(wide.layout.split).toBe(true);
  const toggled = Search.update(wide, Search.Message.ToggledSplitView());
  expect(toggled.commands?.[0]?.name).toBe("SaveWorkspaceSplitView");
  expect(Search.location(toggled.model)).toEqual(Search.location(wide));
  const reopened = Search.openCollection(toggled.model, "files", null).model;
  const saved = Search.applyView(reopened, Search.definition(initial)).model;
  expect(saved.layout).toEqual({ wide: true, split: false });
  const narrow = Search.update(
    saved,
    Search.Message.ChangedLayoutWidth({ wide: false }),
  ).model;
  expect(
    Search.update(narrow, Search.Message.ToggledSplitView()).model.layout.split,
  ).toBe(false);
});

const more = (model: Search.Context, offset: number) =>
  Search.Message.RequestedMore({
    query: Search.queryKey(model),
    offset,
  });

const personal = {
  workspaceId: crypto.randomUUID(),
  initial: true,
  name: "Personal",
  accessRevision: "a".repeat(32),
};
const team = {
  workspaceId: crypto.randomUUID(),
  initial: false,
  name: "Studio",
  accessRevision: "b".repeat(32),
};
const sources = [personal, team];

it("replaces and clears a related item on workspace task collection routes", () => {
  const model = {
    ...init("owner"),
    soup: { ...Soup.initial, sources },
    filters: {
      type: "tasks" as const,
      query: "",
      tagIds: [],
      workspaceIds: [],
    },
  };
  const shared = Search.update(
    model,
    Search.Message.SelectedRelation({
      id: task.id,
      workspaceId: team.workspaceId,
    }),
  ).model;
  expect(shared.filters.workspaceRelated).toEqual({
    workspaceId: team.workspaceId,
    id: task.id,
  });
  const mine = Search.update(
    shared,
    Search.Message.SelectedRelation({ id: task.id }),
  ).model;
  expect(mine.filters.workspaceRelated).toEqual({
    workspaceId: personal.workspaceId,
    id: task.id,
  });
  expect(mine.filters.relatedTo).toBeUndefined();
  expect(
    Search.update(mine, Search.Message.SelectedRelation({ id: null })).model
      .filters,
  ).toEqual(model.filters);
});

it("replaces a scoped relationship with Mail and back without saving private references", () => {
  const start = receiveWorkspaceSources(
    init("owner", undefined, true),
    sources,
    false,
  ).model;
  const pick = Search.Message.SelectedRelation({
    id: task.id,
    workspaceId: team.workspaceId,
  });
  const linked = Search.update(start, pick).model;
  const reference = {
    source: "mail" as const,
    mailboxId: "personal",
    conversationItemId: crypto.randomUUID(),
  };
  const conversation = Search.update(
    linked,
    Search.Message.SelectedPrivateRelation({
      relation: { reference, access: personal },
      replace: true,
    }),
  ).model;
  expect(Search.location(conversation)).toEqual(Search.location(start));
  expect(Search.definition(conversation)).toEqual(Search.definition(start));
  expect(conversation.privateRelation?.reference).toEqual(reference);

  const open = Search.update(
    conversation,
    Search.Message.ChangedChoicePicker({ picker: "related", open: true }),
  );
  expect(open.commands?.[0]?.args).toMatchObject({
    filters: { type: "relation-choices" },
  });
  const row = {
    kind: "view" as const,
    id: task.id,
    title: "Launch",
    timestamp: 1,
    workspaceId: team.workspaceId,
  };
  const ready = Search.update(
    open.model,
    Search.Message.LoadedChoices({
      request: open.model.choiceRequest!,
      choices: [row],
    }),
  ).model;
  expect(
    Search.relationWorkspaces(ready).find(({ id }) => id === team.workspaceId),
  ).toMatchObject({ choices: [row] });
  const replaced = Search.update(ready, pick).model;
  expect(replaced.privateRelation).toBeNull();
  expect(Search.location(replaced)).toEqual(Search.location(linked));
  expect(Search.definition(replaced)).toEqual(Search.definition(linked));
  expect(
    Search.update(conversation, Search.Message.SelectedRelation({ id: null }))
      .model.privateRelation,
  ).toBeNull();
});

it("clears incompatible relationship targets when the Search sidebar switches to or from Mail only", () => {
  const start = receiveWorkspaceSources(
    init("owner", undefined, true),
    sources,
    false,
  ).model;
  const selectMail = Search.Message.ToggledSearchType({
    type: "mail",
    checked: true,
  });
  const linked = Search.update(
    start,
    Search.Message.SelectedRelation({ id: task.id }),
  ).model;
  const mailOnly = Search.update(linked, selectMail).model;
  expect(mailOnly.filters.workspaceRelated).toBeUndefined();
  expect(Search.relationWorkspaces(mailOnly)).toEqual([]);
  const byTask = Search.update(
    mailOnly,
    Search.Message.SelectedPrivateRelation({
      replace: true,
      relation: {
        reference: {
          source: "workspace",
          workspaceId: personal.workspaceId,
          id: task.id,
        },
        access: personal,
      },
    }),
  ).model;
  expect(byTask.request).not.toBeNull();
  expect(Search.definition(byTask)).toEqual(Search.definition(mailOnly));
  const mixed = Search.update(
    byTask,
    Search.Message.ToggledSearchType({ type: "tasks", checked: true }),
  ).model;
  expect(mixed.privateRelation).toBeNull();
  expect(mixed.filters.types).toEqual(
    expect.arrayContaining(["mail", "tasks"]),
  );
  expect(
    Search.update(
      mixed,
      Search.Message.Loaded({
        request: byTask.request!,
        response: { results: [mailResult], mailIncomplete: false },
      }),
    ).model,
  ).toBe(mixed);

  const byConversation = Search.update(
    start,
    Search.Message.SelectedPrivateRelation({
      replace: true,
      relation: {
        reference: {
          source: "mail",
          mailboxId: "personal",
          conversationItemId: task.id,
        },
        access: personal,
      },
    }),
  ).model;
  expect(
    Search.update(byConversation, selectMail).model.privateRelation,
  ).toBeNull();
});

it("keeps private Related selections out of URLs and saved views and never falls back to Soup", () => {
  const model = {
    ...init("owner", undefined, true),
    soup: { ...Soup.initial, sources: [personal] },
    filters: {
      type: "tasks" as const,
      query: "Backlog",
      tagIds: [],
      workspaceIds: [],
    },
  };
  expect(
    Search.resultsFor({
      ...model,
      soup: { ...Soup.initial, legacyIndex: index },
    }),
  ).toHaveLength(1);
  const reference = {
    source: "mail" as const,
    mailboxId: "personal",
    conversationItemId: crypto.randomUUID(),
  };
  const select = (access: typeof personal | null) =>
    Search.Message.SelectedPrivateRelation({ relation: { reference, access } });
  const filtered = Search.update(model, select(personal)).model;
  expect(filtered.request).not.toBeNull();
  expect(Search.location({ ...filtered, offset: 50 })).toEqual(
    Search.location(model),
  );
  expect(Search.definition(filtered)).toEqual(Search.definition(model));
  expect(Search.resultsFor(filtered)).toEqual([]);
  const failed = Search.update(
    filtered,
    Search.Message.Loaded({
      request: filtered.request!,
      response: null,
    }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.mailResultsUnavailable(failed)).toBe(false);
  expect(Search.resultsFor(failed)).toEqual([]);
  const revoked = Search.update(filtered, select(null));
  expect(revoked.commands).toHaveLength(0);
  expect(
    Search.resultsFor({
      ...revoked.model,
      soup: { ...Soup.initial, legacyIndex: index },
    }),
  ).toEqual([]);

  const paged = { ...filtered, offset: 50 };
  const rechecked = Search.update(paged, select(personal)).model;
  expect(rechecked.offset).toBe(paged.offset);
  expect(rechecked.request).not.toBe(paged.request);
  expect(Search.queryKey(rechecked)).toBe(Search.queryKey(paged));
  expect(Search.queryKey(paged)).not.toContain(reference.conversationItemId);
  expect(
    Search.update(
      rechecked,
      Search.Message.Loaded({
        request: paged.request!,
        response: { results: [], mailIncomplete: false, total: 1 },
      }),
    ).model,
  ).toBe(rechecked);
});

it("keeps selected search types across links and saved views", () => {
  const warm = receiveWorkspaceSync(
    receiveWorkspaceSources(init("owner", undefined, true), [personal], false)
      .model,
    {
      source: personal,
      status: "ready",
      progress: 1,
      snapshot: {
        ...index,
        source: personal,
        filesVersion: 1,
        tasksVersion: 1,
        items: [doc, task, project],
      },
    },
    false,
  ).model;
  const toggle = (
    model: Search.Context,
    type: "files" | "tasks",
    checked: boolean,
  ) =>
    Search.update(model, Search.Message.ToggledSearchType({ type, checked }))
      .model;
  const filtered = toggle(toggle(warm, "tasks", true), "files", true);
  expect(Search.resultsFor(filtered).map(({ kind }) => kind)).toEqual([
    "file",
    "task",
  ]);

  const href = new URL(
    collectionHref("/app/search", Search.location(filtered)),
    "https://example.test",
  );
  const restored = Search.openCollection(
    warm,
    null,
    collectionLocationFor(href.search),
  ).model;
  const saved = Search.applyView(warm, Search.definition(filtered)).model;
  for (const model of [restored, saved]) {
    expect(model.filters.types).toEqual(["files", "tasks"]);
    const tasks = toggle(model, "files", false);
    expect(Search.resultsFor(tasks).map(({ kind }) => kind)).toEqual(["task"]);
    expect(toggle(tasks, "tasks", false).filters.types).toBeUndefined();
  }
  const mixed = Search.update(
    filtered,
    Search.Message.ToggledSearchType({ type: "mail", checked: true }),
  ).model;
  expect(
    scopeSearchView(Search.definition(mixed), personal.workspaceId).query.types,
  ).toEqual(["files", "tasks", "mail"]);
});

it("loads tag and project sections independently and toggles scoped selections", () => {
  const opened = receiveWorkspaceSources(
    init("owner", undefined, true),
    sources,
    false,
  ).model;
  const tag = Search.update(
    opened,
    Search.Message.ChangedFacet({ facet: "tag", open: true }),
  ).model;
  const both = Search.update(
    tag,
    Search.Message.ChangedFacet({ facet: "project", open: true }),
  ).model;
  expect(both.facets.tag.request).toBe(tag.facets.tag.request);
  expect(both.facets.project.request).not.toBeNull();
  const choices = [personal, team].map(({ workspaceId }) => ({
    id: crypto.randomUUID(),
    workspaceId,
    kind: "tag" as const,
    title: "Launch",
    timestamp: 0,
  }));
  const refs = choices.map(({ workspaceId, id }) => ({ workspaceId, id }));
  let model = Search.update(
    both,
    Search.Message.LoadedChoices({
      request: both.facets.tag.request!,
      choices,
    }),
  ).model;
  for (const { workspaceId, id } of choices)
    model = Search.update(
      model,
      Search.Message.ToggledFacetChoice({
        facet: "tag",
        value: `${workspaceId}/${id}`,
        checked: true,
      }),
    ).model;
  expect(model.filters.workspaceTags).toEqual(refs);
  expect(model.facets.project.request).toBe(both.facets.project.request);
  const { workspaceId, id } = refs[0]!;
  model = Search.update(
    model,
    Search.Message.ToggledFacetChoice({
      facet: "tag",
      value: `${workspaceId}/${id}`,
      checked: false,
    }),
  ).model;
  expect(model.filters.workspaceTags).toEqual(refs.slice(1));
});

it.each(["tag", "project"] as const)(
  "loads every page of %s choices independently of the search query",
  async (facet) => {
    const initial = receiveWorkspaceSources(
      init("owner", undefined, true),
      [personal],
      false,
    ).model;
    const typed = Search.update(
      initial,
      Search.Message.Typed({ query: "other" }),
    );
    const opened = Search.update(
      typed.model,
      Search.Message.ChangedFacet({ facet, open: true }),
    );
    const workspace = {
      id: personal.workspaceId,
      name: personal.name,
      initial: true,
    };
    const choices = Array.from({ length: searchLimit + 1 }, (_, index) => ({
      id: crypto.randomUUID(),
      kind: facet,
      title: `Choice ${String(index).padStart(2, "0")}`,
      timestamp: 0,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    }));
    const requests: { query: string | null; offset: number }[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const params = new URL(url, "https://example.test").searchParams;
      const offset = Number(params.get("offset"));
      requests.push({ query: params.get("q"), offset });
      return Response.json({
        workspaces: [workspace],
        total: choices.length,
        results: choices.slice(offset, offset + searchLimit),
        nextOffset: offset === 0 ? searchLimit : null,
        mailIncomplete: false,
      });
    });
    try {
      const loaded = await Effect.runPromise(opened.commands![0]!.effect);
      const model = Search.update(opened.model, loaded).model;
      expect(requests).toEqual([
        { query: "", offset: 0 },
        { query: "", offset: searchLimit },
      ]);
      expect(model.facets[facet].choices).toEqual(choices);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("keeps workspace selection out of saved searches and URLs while intersecting their filters", () => {
  const restored = Search.selectWorkspaces(
    init("owner", undefined, true),
    [team.workspaceId],
    false,
  ).model;
  const cold = receiveItemIndex(
    restored,
    { ...index, source: personal },
    true,
  ).model;
  expect(Search.resultsFor(cold)).toEqual([]);
  const inventory = receiveWorkspaceSources(cold, sources, false).model;
  const warm = sources.reduce(
    (model, source) =>
      receiveWorkspaceSync(
        model,
        {
          source,
          status: "ready",
          progress: 1,
          snapshot: {
            ...index,
            source,
            items: [doc, { ...task, kind: "link" }],
          },
        },
        false,
      ).model,
    inventory,
  );
  expect(warm.soup.sources).toHaveLength(2);
  expect(Search.workspaceCatalogFor(warm)).toHaveLength(2);
  expect(Search.resultsFor(warm)).toHaveLength(2);
  const tasks = Search.openCollection(warm, "tasks", null).model;
  expect(Search.relationWorkspaces(tasks)).toMatchObject([
    { id: team.workspaceId, index: { source: team } },
  ]);
  expect(
    Search.relationWorkspaces({
      ...tasks,
      filters: { ...tasks.filters, workspaceIds: [personal.workspaceId] },
    }),
  ).toEqual([]);
  for (const type of ["files", "links"] as const) {
    const browse = Search.openCollection(warm, type, null).model;
    expect(Search.resultsFor(browse)).toMatchObject([
      { workspaceId: team.workspaceId },
    ]);
    const location = Search.location(browse);
    const definition = Search.definition(browse);
    expect(location.filters.workspaceIds).toEqual([]);
    expect(definition.query.workspaceIds).toEqual([]);
    const filters = {
      ...location.filters,
      workspaceIds: [personal.workspaceId],
    };
    const pinned = Search.openCollection(browse, type, {
      ...location,
      filters,
    }).model;
    expect(Search.resultsFor(pinned)).toEqual([]);
    const saved = Search.applyView(browse, {
      ...definition,
      query: { ...definition.query, workspaceIds: [personal.workspaceId] },
    }).model;
    expect(Search.resultsFor(saved)).toEqual([]);
    const both = Search.selectWorkspaces(saved, null, true).model;
    expect(Search.resultsFor(both)).toMatchObject([
      { workspaceId: personal.workspaceId },
    ]);
    expect(Search.definition(both)).toEqual(Search.definition(saved));
    expect(
      Search.resultsFor(Search.applyView(both, definition).model),
    ).toHaveLength(2);
    expect(
      Search.resultsFor(Search.selectWorkspaces(browse, [], true).model),
    ).toEqual([]);
  }
});

it("limits fallback requests and picker choices to the new selection, keeping mail independent", () => {
  const start = receiveWorkspaceSources(
    init("owner", undefined, true),
    sources,
    false,
  ).model;
  const typed = Search.update(
    start,
    Search.Message.Typed({ query: "backlog" }),
  ).model;
  const pending = Search.update(
    typed,
    Search.Message.ChangedChoicePicker({ picker: "tag", open: true }),
  ).model;
  const selected = Search.selectWorkspaces(pending, [team.workspaceId], true);
  expect(selected.commands?.[0]?.args).toMatchObject({
    fallbacks: [
      {
        workspaceId: team.workspaceId,
        filters: { workspaceIds: [team.workspaceId] },
      },
      { workspaceId: null, filters: { type: "mail" } },
    ],
  });
  for (const late of [
    Search.Message.Loaded({
      request: pending.request!,
      response: { results: [mailResult], mailIncomplete: false },
    }),
    Search.Message.LoadedChoices({
      request: pending.choiceRequest!,
      choices: [],
    }),
    Search.Message.Debounced({ request: pending.request! }),
  ])
    expect(Search.update(selected.model, late)).toEqual({
      model: selected.model,
    });
  const current = Search.update(
    selected.model,
    Search.Message.Loaded({
      request: selected.model.request!,
      response: {
        results: [
          mailResult,
          { ...doc, timestamp: 1, workspaceId: personal.workspaceId },
        ],
        mailIncomplete: false,
      },
    }),
  ).model;
  expect(Search.resultsFor(current)).toEqual([mailResult]);
  for (const picker of ["project", "related", "tag"] as const) {
    const open = Search.update(
      current,
      Search.Message.ChangedChoicePicker({ picker, open: true }),
    );
    expect(open.commands?.[0]?.args).toMatchObject({
      fallbacks: [{ workspaceId: team.workspaceId }],
    });
  }
  expect(
    Search.workspaceChoiceOptions(
      "tag",
      [
        {
          kind: "tag",
          id: doc.id,
          title: "News",
          timestamp: 0,
          workspaceId: team.workspaceId,
        },
      ],
      [{ id: team.workspaceId, name: team.name, initial: false }],
    ).items,
  ).toEqual([{ value: team.workspaceId + "/" + doc.id, label: "News" }]);
});

it("does not show personal items or tags in an older personal view while only a shared workspace is active", () => {
  const initial = Search.selectWorkspaces(
    init("owner"),
    [team.workspaceId],
    false,
  ).model;
  const view = Search.applyView(initial, {
    ...Search.definition(initial),
    query: { type: "files", query: "backlog", tagIds: [] },
  });
  expect(view.commands ?? []).toEqual([]);
  const indexed = receiveItemIndex(
    view.model,
    { ...index, source: personal },
    true,
  ).model;
  expect(Search.resultsFor(indexed)).toEqual([]);
  expect(
    Search.update(indexed, Search.Message.RequestedTags()).commands,
  ).toBeUndefined();
  expect(
    Search.resultsFor(
      Search.selectWorkspaces(indexed, [personal.workspaceId], true).model,
    ),
  ).toHaveLength(1);
});

it.each(["project", "related"] as const)(
  "groups %s choices only when the matches span workspaces",
  (picker) => {
    const personal = { id: crypto.randomUUID(), name: "Studio", initial: true };
    const shared = { id: crypto.randomUUID(), name: "Studio", initial: false };
    const catalog = [personal, shared];
    const first = {
      kind: "project" as const,
      id: crypto.randomUUID(),
      title: "Design",
      timestamp: 1,
      workspaceId: personal.id,
    };
    const second = { ...first, workspaceId: shared.id };
    const third = { ...first, id: crypto.randomUUID(), title: "Launch" };
    const choices = Search.workspaceChoiceOptions(
      picker,
      [first, second, third],
      catalog,
    );
    expect(choices.groups).toEqual([
      { id: personal.id, label: "Studio (personal)" },
      { id: shared.id, label: `Studio (${shared.id.slice(-8)})` },
    ]);
    const option = (row: typeof first) => ({
      label: row.title,
      value: `${row.workspaceId}/${row.id}`,
    });
    expect(choices.items).toEqual([
      { ...option(first), group: personal.id },
      { ...option(third), group: personal.id },
      { ...option(second), group: shared.id },
    ]);
    expect(
      Search.workspaceChoiceOptions(picker, [first, third], catalog),
    ).toEqual({
      groups: [],
      items: [option(first), option(third)],
    });
    expect(Search.workspaceChoiceOptions(picker, [], catalog)).toEqual({
      groups: [],
      items: [],
    });
  },
);

it("browses Mail alongside local items and only fetches another page on demand", async () => {
  const messages = Array.from({ length: searchLimit + 2 }, (_, i) => ({
    ...mailResult,
    id: mailResult.id.slice(0, -12) + String(i + 1).padStart(12, "0"),
    timestamp: searchLimit + 2 - i,
  }));
  const offsets: number[] = [];
  let mailFailed = false;
  vi.stubGlobal("fetch", async (url: string) => {
    const params = new URL(url, "https://example.test").searchParams;
    expect(params.get("type")).toBe("mail");
    expect(params.get("workspace")).toBe("all");
    expect(params.get("q")).toBe("");
    const offset = Number(params.get("offset"));
    offsets.push(offset);
    if (mailFailed) return new Response(null, { status: 503 });
    return Response.json({
      workspaces: [],
      total: messages.length,
      groups: [{ workspaceId: null, count: messages.length }],
      results: messages.slice(offset, offset + searchLimit),
      nextOffset: offset === 0 ? searchLimit : null,
      mailIncomplete: false,
    });
  });
  try {
    const initial = receiveWorkspaceSources(
      init("owner", undefined, true),
      [personal],
      false,
    ).model;
    const opened = receiveWorkspaceSync(
      initial,
      {
        status: "ready",
        source: personal,
        progress: 1,
        snapshot: {
          ...index,
          source: personal,
          items: [taskFixture("Recent", 100)],
        },
      },
      true,
    );
    const first = Search.update(
      opened.model,
      await Effect.runPromise(opened.commands![0]!.effect),
    ).model;
    expect(offsets).toEqual([0]);
    expect(Search.resultsFor(first)).toEqual([
      expect.objectContaining({ kind: "task" }),
      ...messages.slice(0, searchLimit - 1),
    ]);
    const moreResults = Search.update(first, more(first, searchLimit));
    const last = Search.update(
      moreResults.model,
      await Effect.runPromise(moreResults.commands![0]!.effect),
    ).model;
    expect(offsets).toEqual([0, searchLimit]);
    expect(Search.resultsFor(last).slice(1)).toEqual(messages);
    expect(Search.update(last, more(last, searchLimit * 2)).model).toBe(last);
    for (const select of [
      Search.Message.ToggledSearchType({ type: "mail", checked: true }),
      Search.Message.SelectedType({ type: "mail" }),
    ]) {
      const selected = Search.update(last, select);
      const mail = Search.update(
        selected.model,
        await Effect.runPromise(selected.commands![0]!.effect),
      ).model;
      expect(Search.resultsFor(mail)).toEqual(messages.slice(0, searchLimit));
    }
    expect(offsets).toEqual([0, searchLimit, 0, 0]);
    mailFailed = true;
    const refresh = Search.update(first, Search.Message.Opened());
    const offline = Search.update(
      refresh.model,
      await Effect.runPromise(refresh.commands![0]!.effect),
    ).model;
    expect(offline.serverResponse).toMatchObject({
      mailUnavailable: true,
      indexIncomplete: false,
    });
    expect(Search.mailResultsUnavailable(offline)).toBe(true);
    const tasksOnly = Search.update(
      offline,
      Search.Message.SelectedType({ type: "tasks" }),
    );
    expect(Search.mailResultsUnavailable(tasksOnly.model)).toBe(false);
    expect(Search.resultsFor(offline)).toMatchObject([{ kind: "task" }]);
    mailFailed = false;
    const retry = Search.update(offline, Search.Message.RetriedSearch());
    expect(Search.mailResultsUnavailable(retry.model)).toBe(false);
    expect(Search.resultsFor(retry.model)).toEqual(Search.resultsFor(offline));
    const recovered = Search.update(
      retry.model,
      await Effect.runPromise(retry.commands![0]!.effect),
    ).model;
    expect(recovered.serverResponse?.mailUnavailable).toBe(false);
    expect(Search.mailResultsUnavailable(recovered)).toBe(false);
    expect(Search.resultsFor(recovered)).toEqual(Search.resultsFor(first));
    expect(offsets).toEqual([0, searchLimit, 0, 0, 0, 0]);
    const noMail = Search.update(
      { ...first, mailAvailable: false },
      Search.Message.Opened(),
    );
    expect(noMail.commands ?? []).toEqual([]);
    expect(Search.resultsFor(noMail.model)).toMatchObject([{ kind: "task" }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("expands local results in order and resets the window for a different query or sort", () => {
  const source = {
    workspaceId: crypto.randomUUID(),
    initial: true,
    accessRevision: "a".repeat(32),
  };
  const items = Array.from({ length: 2 * searchLimit + 7 }, (_, i) =>
    taskFixture(`Task ${i}`, i),
  );
  const initial = receiveWorkspaceSources(
    { ...init("owner", undefined, true), mailAvailable: false },
    [source],
    false,
  ).model;
  const start = receiveWorkspaceSync(
    initial,
    {
      status: "ready",
      source,
      progress: 1,
      snapshot: { ...index, source, items },
    },
    true,
  ).model;
  const second = more(start, searchLimit);
  const next = Search.update(start, second);
  expect(next.commands ?? []).toEqual([]);
  expect(Search.update(next.model, second).model).toBe(next.model);
  const end = Search.update(
    next.model,
    more(next.model, searchLimit * 2),
  ).model;
  const expected = items.toReversed().map(({ id }) => id);
  for (const [model, limit] of [
    [start, searchLimit],
    [next.model, searchLimit * 2],
    [end, items.length],
  ] as const) {
    expect(Search.resultsFor(model).map(({ id }) => id)).toEqual(
      expected.slice(0, limit),
    );
  }
  expect(Search.update(end, more(end, searchLimit * 3)).model).toBe(end);
  const changed = Search.update(
    end,
    Search.Message.Typed({ query: "Task" }),
  ).model;
  expect(Search.resultsFor(changed)).toHaveLength(searchLimit);
  expect(Search.update(changed, second).model).toBe(changed);
  const scoped = Search.selectWorkspaces(end, [source.workspaceId], true).model;
  expect(scoped.offset).toBe(0);
  expect(Search.update(scoped, second).model).toBe(scoped);
  expect(Search.update(scoped, more(scoped, searchLimit)).model.offset).toBe(
    searchLimit,
  );
  const sorted = Search.update(
    end,
    Search.Message.GotCollectionView({
      message: CollectionView.Message.SelectedSort({ sort: "title" }),
    }),
  ).model;
  expect(Search.resultsFor(sorted)).toHaveLength(searchLimit);
  expect(Search.update(sorted, second).model).toBe(sorted);
});

it("retries only the missing page, keeping mixed results until access or the query changes", async () => {
  const local = {
    workspaceId: crypto.randomUUID(),
    initial: true,
    accessRevision: "a".repeat(32),
  };
  const shared = {
    workspaceId: crypto.randomUUID(),
    initial: false,
    accessRevision: "b".repeat(32),
  };
  const items = Array.from({ length: searchLimit + 3 }, (_, i) =>
    taskFixture(`Task ${i}`, i * 2),
  );
  const remote = items.map(({ id, title, kind, updatedAt }) => ({
    id,
    title,
    kind,
    timestamp: updatedAt + 1,
    workspaceId: shared.workspaceId,
    workspaceName: "Shared",
  }));
  const offsets: number[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const offset = Number(
      new URL(url, "https://example.test").searchParams.get("offset"),
    );
    offsets.push(offset);
    if (offsets.length === 2) return new Response(null, { status: 503 });
    return Response.json({
      workspaces: [{ id: shared.workspaceId, name: "Shared", initial: false }],
      total: remote.length,
      groups: [{ workspaceId: shared.workspaceId, count: remote.length }],
      results: remote.slice(offset, offset + searchLimit),
      nextOffset: offset === 0 ? searchLimit : null,
      mailIncomplete: false,
    });
  });
  try {
    const initial = receiveWorkspaceSources(
      { ...init("owner", undefined, true), mailAvailable: false },
      [local, shared],
      false,
    ).model;
    const opened = receiveWorkspaceSync(
      initial,
      {
        status: "ready",
        source: local,
        progress: 1,
        snapshot: { ...index, source: local, items },
      },
      true,
    );
    const first = Search.update(
      opened.model,
      await Effect.runPromise(opened.commands![0]!.effect),
    ).model;
    const second = more(first, searchLimit);
    const pending = Search.update(first, second);
    expect(Search.update(pending.model, second).model).toBe(pending.model);
    const failed = Search.update(
      pending.model,
      await Effect.runPromise(pending.commands![0]!.effect),
    ).model;
    expect(failed.failed).toBe(true);
    expect(Search.mailResultsUnavailable(failed)).toBe(false);
    expect(Search.resultsFor(failed)).toEqual(Search.resultsFor(first));
    const retry = Search.update(failed, second);
    const loaded = await Effect.runPromise(retry.commands![0]!.effect);
    const changed = Search.update(
      retry.model,
      Search.Message.Typed({ query: "other" }),
    ).model;
    expect(Search.update(changed, loaded).model).toBe(changed);
    const next = Search.update(retry.model, loaded).model;
    const end = Search.update(next, more(next, 2 * searchLimit));
    expect(end.commands ?? []).toEqual([]);
    expect(offsets).toEqual([0, searchLimit, searchLimit]);
    expect(
      Search.resultsFor(end.model).map(({ timestamp }) => timestamp),
    ).toEqual(
      Array.from(
        { length: items.length * 2 },
        (_, i) => items.length * 2 - i - 1,
      ),
    );
    const lost = receiveWorkspaceSync(
      end.model,
      {
        status: "access-lost",
        source: shared,
        snapshot: null,
        progress: 0,
      },
      true,
    );
    expect(Search.resultsFor(lost.model)).toHaveLength(items.length);
    expect(lost.model.serverResponse?.results).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reopens all files related to a project against the current account's links", () => {
  const owner = init("owner");
  const linked = {
    ...index,
    items: [doc, project, task, { ...doc, id: crypto.randomUUID() }],
    relations: [
      { firstId: project.id, secondId: doc.id },
      { firstId: task.id, secondId: project.id },
    ],
  };
  const warm = receiveItemIndex(owner, linked, true).model;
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
  const unlinked = receiveItemIndex(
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
  const owner = receiveItemIndex(init("owner"), linked, true).model;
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
  const deleted = receiveItemIndex(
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
    init("owner"),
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
      ...itemReadHeaders,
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
    ...init("owner"),
    soup: {
      ...Soup.initial,
      legacyIndex: {
        ...index,
        items: [tagItem(tag), doc, { ...task, tagIds: [tag.id] }],
      },
    },
    request: "old",
    tagsRequest: "old-tags",
    savedTagIds: [crypto.randomUUID()],
    serverResponse: { results: [mailResult], mailIncomplete: false },
  };
  const opened = Search.applyView(current, saved);
  expect(opened.commands ?? []).toEqual([]);
  expect(Search.definition(opened.model)).toEqual(saved);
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
    ...init("owner"),
    soup: { ...Soup.initial, legacyIndex: index },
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
  expect(itemHref(project)).toBe(taskProjectPath(project.id));
});

it("keeps the type picker separate from the query and closes it on selection or navigation", () => {
  const search = init("owner", undefined, true);
  const current = {
    ...search,
    filters: {
      ...search.filters,
      query: "backlog",
      workspaceIds: [crypto.randomUUID()],
    },
  };
  const open = Search.Message.ChangedTypePicker({ open: true });
  const opened = Search.update(current, open);
  expect(opened.model.typePickerOpen).toBe(true);
  expect(opened.commands ?? []).toEqual([]);
  expect(Search.location(opened.model)).toEqual(Search.location(current));

  const picked = Search.update(
    opened.model,
    Search.Message.SelectedType({ type: "tasks" }),
  ).model;
  expect(picked.typePickerOpen).toBe(false);
  expect(picked.filters).toEqual({ ...current.filters, type: "tasks" });
  const reopened = Search.update(picked, open).model;
  expect(
    Search.update(reopened, Search.Message.Left()).model.typePickerOpen,
  ).toBe(false);
});

it.each([
  ["links", "link"],
  ["projects", "project"],
] as const)(
  "loads a blank %s search remotely and then uses the item index",
  (type, kind) => {
    const owner = init("owner");
    const cold = Search.update(owner, Search.Message.SelectedType({ type }));
    expect(cold.commands?.[0]?.args).toMatchObject({
      filters: { type, query: "" },
    });
    const saved = { ...taskFixture(`Backlog ${kind}`), kind };
    expect(Search.definition(cold.model).query.type).toBe(type);
    if (kind === "link")
      expect(itemHref(saved)).toBe(`/app/${type}/${saved.id}`);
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
    const warm = receiveItemIndex(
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
  const initial = receiveItemIndex(init("owner"), data, true).model;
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
  expect(init("other").collectionView).toEqual(CollectionView.initial);
});

it("lets the index supply tags unless a cold search needs the filter first", async () => {
  const opened = Search.update(init("owner"), Search.Message.Opened());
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
  const warm = receiveItemIndex(opened.model, index, true);
  expect(Search.update(warm.model, openTags).model.tagsRequest).toBeNull();
});

it("uses renamed tag items in the open picker, then removes a confirmed deletion", () => {
  const tag = tagItem({ id: crypto.randomUUID(), name: "Draft" });
  const assigned = { ...task, tagIds: [tag.id] };
  const warm = receiveItemIndex(
    init("owner"),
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
  const renamed = receiveItemIndex(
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
  const deleted = receiveItemIndex(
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
  const warm = receiveItemIndex(
    init("owner"),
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
  const recovered = receiveItemIndex(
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
  const warm = receiveItemIndex(init("owner"), snapshot, true).model;
  const filtered = { ...warm, filters: { ...warm.filters, tagIds: [tag.id] } };
  const partial = receiveItemIndex(
    filtered,
    { ...snapshot, tagsComplete: false, linksComplete: false },
    true,
  );
  expect(Soup.snapshot(partial.model.soup)).toMatchObject({
    tagsComplete: false,
    linksComplete: false,
  });
  expect(partial.commands?.map(({ name }) => name)).toEqual(["LoadSearchTags"]);
  expect(receiveItemIndex(partial.model, snapshot, true).model).toBe(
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
  const complete = receiveItemIndex(
    stale,
    { ...index, version: 2 },
    true,
  ).model;
  expect(complete.filters.tagIds).toEqual([]);
});

it("restores the tagged search after leaving Mail even if the cold catalog request fails", () => {
  const tagIds = [crypto.randomUUID()];
  const mail = init("owner", {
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
      Search.update(init("owner"), Search.Message.SelectedType({ type })).model,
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
    expect(Search.mailResultsUnavailable(failed)).toBe(false);
    expect(
      Search.update(failed, Search.Message.RetriedSearch()).commands,
    ).toHaveLength(1);
    const warm = receiveItemIndex(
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

    const deleted = receiveItemIndex(
      warm,
      { ...index, items: [], version: 2 },
      true,
    ).model;
    expect(Search.resultsFor(deleted)).toEqual([]);
    expect(receiveItemIndex(deleted, index, true).model).toBe(deleted);
    const switched = init("another-account");
    expect(Search.update(switched, unavailable).model).toBe(switched);
    expect(Soup.snapshot(switched.soup)).toBeNull();
  },
);

it.each([false, true])(
  "orders tied All results after excluding tags and views (warm %s)",
  (warm) => {
    const owner = init("owner");
    const tag = { ...taskFixture("Backlog"), kind: "tag" } as const;
    const link = {
      ...taskFixture("https://example.org/backlog"),
      kind: "link",
    } as const;
    const view = { ...taskFixture("Backlog view"), kind: "view" } as const;
    const initial = warm
      ? receiveItemIndex(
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
    const resultRows = [doc, link, project, tag, task, view].map(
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
        results: [...(warm ? [] : resultRows), mailResult],
        mailIncomplete: true,
      },
    });
    const complete = Search.update(http.model, loaded).model;
    expect(Search.resultsFor(complete)).toEqual([
      ...resultRows.filter(({ kind }) => kind !== "tag" && kind !== "view"),
      mailResult,
    ]);
    expect(complete.serverResponse?.mailIncomplete).toBe(true);
    for (const switched of [
      init(),
      init("pilot"),
      Search.update(pending, Search.Message.Left()).model,
    ]) {
      expect(Search.update(switched, loaded).model).toBe(switched);
    }
  },
);

it("keeps local results through failed mail requests, retries and renames", () => {
  const warm = receiveItemIndex(init("owner"), index, false).model;
  const pending = Search.update(
    warm,
    Search.Message.Typed({ query: "Backlog" }),
  ).model;
  const failed = Search.update(
    pending,
    Search.Message.Loaded({ request: pending.request!, response: null }),
  ).model;
  expect(failed.failed).toBe(true);
  expect(Search.mailResultsUnavailable(failed)).toBe(true);
  expect(Search.resultsFor(failed).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  const retried = Search.update(failed, Search.Message.RetriedSearch());
  expect(retried.commands?.[0]?.args).toMatchObject({
    filters: { type: "mail" },
  });
  const renamed = receiveItemIndex(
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
    init("owner"),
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
    receiveItemIndex(Search.update(cold, loaded).model, index, true),
    Search.update(receiveItemIndex(cold, index, true).model, loaded),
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
  const initial = init("pilot");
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
  const complete = receiveItemIndex(pending.model, tagged, true);
  expect(complete.commands).toEqual([]);
  expect(Search.resultsFor(complete.model).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  expect(complete.model.request).toBeNull();
  expect(complete.model.tagsRequest).toBeNull();
  const deleted = receiveItemIndex(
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
  const warm = receiveItemIndex(
    init("owner"),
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
      expect.objectContaining({
        headers: { ...itemReadHeaders, [itemsAccountHeader]: "owner" },
      }),
    );
    const result = Search.update(mail.model, loaded).model;
    expect(Search.resultsFor(result)).toEqual([message]);
    const historyEntry = Search.mailReturn(result);
    expect(init("owner", historyEntry)).toMatchObject({
      filters: { type: "mail", query: "Backlog", tagIds: [] },
      savedTagIds: [tag.id],
    });
    expect(init("pilot", historyEntry)).toEqual(init("pilot"));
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
  const warm = receiveItemIndex(
    init("owner"),
    { ...index, items: [tagItem(tag), task] },
    false,
  ).model;
  const mail = Search.update(
    { ...warm, filters: { ...warm.filters, tagIds: [tag.id] } },
    Search.Message.SelectedType({ type: "mail" }),
  );
  expect(mail.model.request).toBeNull();
  expect(mail.commands).toEqual([]);
  const refreshed = receiveItemIndex(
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
  const returning = init("owner", {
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
  const warm = receiveItemIndex(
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
  const owner = init("owner");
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

  const pilot = init("pilot");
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
    const initial = receiveItemIndex(
      init("owner"),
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
