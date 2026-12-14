import {
  alert,
  button,
  collection,
  collectionLink,
  combobox,
  input,
  mailIconPaths,
  nativeSelect,
  outlineIcon,
  spinnerIcon,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Mount, Update } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { mapMessage } from "foldkit/mount";
import {
  ItemIndex,
  itemsAccountHeader,
  itemsFallbackHeader,
  mergeItemCoverage,
} from "./item-sync-contract.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { searchItemIndex } from "./item-query.ts";
import { mailMessageLink } from "./inbox-contract.ts";
import * as CollectionView from "./collection-view.ts";
import { itemKey, itemLabels, itemLink } from "./item-detail.ts";
import {
  itemCatalog,
  itemKinds,
  ItemId,
  Tag,
  tagNameKey,
  tagsApi,
} from "./items-contract.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import {
  searchColumns,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import {
  rankSearchResults,
  requested,
  searchApi,
  searchKinds,
  SearchFilters,
  searchLimit,
  searchQueryLimit,
  SearchResponse,
  SearchType,
  type SearchResult,
} from "./search-contract.ts";
import { clearTagChoice } from "./tag-picker.ts";
import { toggleFilter } from "./tasks-filters.ts";
import { screenHeader, workspace } from "./workspace.ts";

const tagPicker = { open: false, query: "" };
const retryTagChoice = "retry";
const TagCatalog = Schema.Array(Tag);
const RequestId = Schema.NullOr(Schema.String);

export const MailReturn = Schema.Struct({
  accountId: Schema.String,
  query: SearchFilters.fields.query,
  tagIds: SearchFilters.fields.tagIds,
});
const SearchHistory = Schema.Struct({ searchReturn: MailReturn });

export const takeMailReturn = () => {
  const entry = Schema.decodeUnknownOption(SearchHistory)(history.state);
  if (Option.isNone(entry)) return undefined;
  const state = { ...history.state };
  delete state.searchReturn;
  history.replaceState(state, "");
  return entry.value.searchReturn;
};

export const Model = Schema.Struct({
  accountId: Schema.String,
  mailAvailable: Schema.Boolean,
  itemIndex: Schema.NullOr(ItemIndex),
  collectionView: CollectionView.Model,
  filters: SearchFilters,
  savedTagIds: SearchFilters.fields.tagIds,
  serverResponse: Schema.NullOr(SearchResponse),
  request: RequestId,
  failed: Schema.Boolean,
  tags: Schema.NullOr(TagCatalog),
  tagsRequest: RequestId,
  tagPicker: Schema.Struct({ open: Schema.Boolean, query: Schema.String }),
});
type Model = typeof Model.Type;

export const init = (accountId = "", saved?: typeof MailReturn.Type): Model => {
  const resume = accountId && saved?.accountId === accountId ? saved : null;
  return {
    accountId,
    // Until mailbox access is known, HTTP can check it for a cold search.
    mailAvailable: true,
    itemIndex: null,
    collectionView: CollectionView.initial,
    filters: {
      query: resume?.query ?? "",
      type: resume ? "mail" : "all",
      tagIds: [],
    },
    savedTagIds: resume?.tagIds ?? [],
    serverResponse: null,
    request: null,
    failed: false,
    tags: null,
    tagsRequest: null,
    tagPicker,
  };
};

export const mailReturn = (model: Model): typeof MailReturn.Type | undefined =>
  model.filters.type === "mail" && model.savedTagIds.length
    ? {
        accountId: model.accountId,
        query: model.filters.query,
        tagIds: model.savedTagIds,
      }
    : undefined;

export const Message = defineMessageUnion({
  Opened: {},
  Left: {},
  FocusedInput: {},
  Typed: { query: Schema.String },
  SelectedType: { type: SearchType },
  SelectedRelation: { id: Schema.NullOr(ItemId) },
  GotCollectionView: { message: CollectionView.Message },
  RetriedSearch: {},
  RequestedTags: {},
  Debounced: { request: Schema.String },
  Loaded: {
    request: Schema.String,
    response: Schema.NullOr(SearchResponse),
  },
  LoadedTags: { request: Schema.String, tags: Schema.NullOr(TagCatalog) },
  SessionExpired: { request: Schema.String },
  ChangedTagPicker: { open: Schema.Boolean },
  QueriedTagPicker: { query: Schema.String },
  PickedTagOption: { value: Schema.String },
});
type Message = typeof Message.Type;

export const matchesRequest = (model: Model, request: string) =>
  request === model.request || request === model.tagsRequest;

const FocusInput = Mount.define("FocusSearchInput", {
  messages: [Message.FocusedInput],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.FocusedInput();
    }),
});

const Debounce = Command.define("DebounceSearch", {
  args: { request: Schema.String },
  messages: [Message.Debounced],
  execute: (args) => Effect.sleep(250).pipe(Effect.as(Message.Debounced(args))),
});

const Load = Command.define("LoadSearchResults", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    filters: SearchFilters,
  },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, accountId, filters }) =>
    Effect.tryPromise(async (signal) => {
      const params = new URLSearchParams({
        q: filters.query,
        type: filters.type,
      });
      if (filters.sort) params.set("sort", filters.sort);
      if (filters.type !== "mail") {
        for (const id of filters.tagIds) params.append("tag", id);
        if (filters.relatedTo) params.set("relatedTo", filters.relatedTo);
      }
      const response = await fetch(`${searchApi}?${params}`, {
        signal,
        cache: "no-store",
        headers: { [itemsAccountHeader]: accountId },
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Search failed");
      return Message.Loaded({
        request,
        response: Schema.decodeUnknownSync(SearchResponse)(
          await response.json(),
        ),
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.Loaded({ request, response: null })),
    ),
});

const LoadTags = Command.define("LoadSearchTags", {
  args: { request: Schema.String, accountId: Schema.String },
  messages: [Message.LoadedTags, Message.SessionExpired],
  execute: ({ request, accountId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(tagsApi, {
        signal,
        cache: "no-store",
        headers: {
          [itemsAccountHeader]: accountId,
          [itemsFallbackHeader]: "1",
        },
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Could not load tags");
      return Message.LoadedTags({
        request,
        tags: Schema.decodeUnknownSync(TagCatalog)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.LoadedTags({ request, tags: null })),
    ),
});

const supportsTags = (type: SearchFilters["type"]) =>
  searchKinds(type).some((kind) => itemCatalog[kind].taggable);

// Keep the control available to clear a filter in an older saved view.
const showTags = ({ filters }: Model) =>
  supportsTags(filters.type) || filters.tagIds.length > 0;

const restoringTags = (model: Model) =>
  supportsTags(model.filters.type) && model.savedTagIds.length > 0;

const localTags = ({ filters, itemIndex }: Model) =>
  filters.type !== "mail" && itemIndex && itemTagCatalogComplete(itemIndex)
    ? itemTagCatalog(itemIndex)
    : null;

const remoteKinds = (model: Model): SearchResult["kind"][] => {
  const { type, tagIds, relatedTo } = model.filters;
  const kinds: SearchResult["kind"][] = model.itemIndex
    ? []
    : searchKinds(type);
  if (
    model.mailAvailable &&
    !relatedTo &&
    (type === "mail" || (type === "all" && !tagIds.length))
  )
    kinds.push("mail");
  return kinds;
};

const queryFilters = (model: Model): SearchFilters =>
  model.collectionView.sort === "title"
    ? { ...model.filters, sort: "title" }
    : model.filters;

export const resultsFor = (model: Model) => {
  if (restoringTags(model)) return [];
  const kinds = remoteKinds(model);
  const remote =
    model.serverResponse?.results.filter(({ kind }) => kinds.includes(kind)) ??
    [];
  if (!model.itemIndex) return remote;
  const filters = queryFilters(model);
  return rankSearchResults(
    [...searchItemIndex(model.itemIndex, filters), ...remote],
    filters.sort,
  );
};

const availableTags = (filters: SearchFilters, tags: readonly Tag[]) => {
  if (!filters.tagIds.length) return filters;
  const available = new Set(tags.map(({ id }) => id));
  const tagIds = filters.tagIds.filter((id) => available.has(id));
  return tagIds.length === filters.tagIds.length
    ? filters
    : { ...filters, tagIds };
};

const loadResults = (model: Model, request: string) => {
  const { filters, itemIndex, mailAvailable } = model;
  const type =
    filters.type !== "all"
      ? filters.type
      : !mailAvailable || filters.relatedTo
        ? "items"
        : itemIndex
          ? "mail"
          : "all";
  return Load({
    request,
    filters: { ...queryFilters(model), type },
    accountId: model.accountId,
  });
};

const requestResults = (
  model: Model,
  debounce = false,
): Update.Return<Model, Message> => {
  const request =
    !restoringTags(model) &&
    requested(model.filters) &&
    remoteKinds(model).length
      ? crypto.randomUUID()
      : null;
  return {
    model: { ...model, request, failed: false },
    commands: request
      ? [debounce ? Debounce({ request }) : loadResults(model, request)]
      : [],
  };
};

const reconcileTags = (model: Model, tags: readonly Tag[] | null): Model => {
  const restore = restoringTags(model);
  const filters = restore
    ? { ...model.filters, tagIds: model.savedTagIds }
    : model.filters;
  return {
    ...model,
    filters: tags ? availableTags(filters, tags) : filters,
    savedTagIds: restore ? [] : model.savedTagIds,
    tagsRequest: null,
  };
};

const runSearch = (model: Model, debounce = false) => {
  const tags = localTags(model);
  const next = tags ? reconcileTags(model, tags) : model;
  return requestResults({ ...next, serverResponse: null }, debounce);
};

const refillRemoteResults = (model: Model): Update.Return<Model, Message> => {
  const response = model.serverResponse;
  if (response?.results.length !== searchLimit) return { model };
  const kinds = remoteKinds(model);
  // Replaced rows may have occupied slots needed by the remaining sources.
  const results = response.results.filter(({ kind }) => kinds.includes(kind));
  return results.length < searchLimit
    ? requestResults({ ...model, serverResponse: { ...response, results } })
    : { model };
};

const requestTags = (model: Model) => {
  if (model.filters.type === "mail" || localTags(model) || model.tagsRequest)
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, tagsRequest: request },
    commands: [LoadTags({ request, accountId: model.accountId })],
  };
};

const restoreFilters = (model: Model) =>
  restoringTags(model) || model.filters.tagIds.length
    ? requestTags(model)
    : { model };

const mailFilters = (query: string): SearchFilters => ({
  type: "mail",
  query,
  tagIds: [],
});

const selectType = (
  model: Model,
  type: SearchFilters["type"],
): Update.Return<Model, Message> => {
  if (type === model.filters.type) return { model };
  if (!supportsTags(type))
    return runSearch({
      ...model,
      filters:
        type === "mail"
          ? mailFilters(model.filters.query)
          : { ...model.filters, type, tagIds: [] },
      savedTagIds: model.savedTagIds.length
        ? model.savedTagIds
        : model.filters.tagIds,
      tagsRequest: null,
      tagPicker,
    });
  const next: Model = { ...model, filters: { ...model.filters, type } };
  return Update.combine(next, [
    (next) => runSearch(next, type === "files"),
    restoreFilters,
  ]);
};

export const receiveItemIndex = (
  model: Model,
  index: ItemIndex,
  searchActive: boolean,
): Update.Return<Model, Message> => {
  const previous = model.itemIndex;
  if (previous && previous.version > index.version) return { model };
  if (previous?.version === index.version) {
    index = mergeItemCoverage(previous, index);
    if (previous === index) return { model };
    const tags = previous.tagsComplete !== index.tagsComplete;
    if (!tags) return { model: { ...model, itemIndex: index } };
  }
  const next = { ...model, itemIndex: index, tags: null, tagsRequest: null };
  if (!searchActive || model.filters.type === "mail") return { model: next };
  const tags = localTags(next);
  const reconciled = tags ? reconcileTags(next, tags) : next;
  const results =
    reconciled.filters !== model.filters || !remoteKinds(reconciled).length
      ? requestResults({ ...reconciled, serverResponse: null })
      : refillRemoteResults(reconciled);
  return tags
    ? results
    : Update.combine(next, [
        () => results,
        next.tagPicker.open ? requestTags : restoreFilters,
      ]);
};

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    Opened: () =>
      Update.combine(model, [(next) => runSearch(next), restoreFilters]),
    Left: () => ({
      model: {
        ...model,
        collectionView: { ...model.collectionView, open: false },
        request: null,
        tagsRequest: null,
        tagPicker,
      },
    }),
    FocusedInput: () => ({ model }),
    Typed: ({ query }) =>
      runSearch({ ...model, filters: { ...model.filters, query } }, true),
    SelectedType: ({ type }) => selectType(model, type),
    SelectedRelation: ({ id }) => {
      const { relatedTo, ...filters } = model.filters;
      if (filters.type === "mail" || (relatedTo ?? null) === id)
        return { model };
      return runSearch({
        ...model,
        filters: id === null ? filters : { ...filters, relatedTo: id },
      });
    },
    GotCollectionView: ({ message }) => {
      const collectionView = CollectionView.update(
        model.collectionView,
        message,
      );
      const next = { ...model, collectionView };
      return collectionView.sort === model.collectionView.sort
        ? { model: next }
        : runSearch(next);
    },
    RetriedSearch: () => requestResults(model),
    RequestedTags: () => requestTags(model),
    Debounced: ({ request }) =>
      request === model.request
        ? {
            model,
            commands: [loadResults(model, request)],
          }
        : { model },
    Loaded: ({ request, response }) => {
      if (request !== model.request) return { model };
      const next = {
        ...model,
        request: null,
        serverResponse:
          model.filters.relatedTo && response
            ? {
                results: response.results.filter((row) => row.kind !== "mail"),
                mailIncomplete: false,
              }
            : (response ?? model.serverResponse),
        failed: response === null,
      };
      return refillRemoteResults(next);
    },
    LoadedTags: ({ request, tags }) => {
      if (request !== model.tagsRequest) return { model };
      const next = { ...model, tagsRequest: null, tags };
      // Failed loads and incomplete snapshots cannot confirm tag deletions.
      const reconciled = reconcileTags(next, model.itemIndex ? null : tags);
      return reconciled.filters === model.filters
        ? { model: reconciled }
        : runSearch(
            reconciled,
            restoringTags(model) && next.filters.type === "files",
          );
    },
    SessionExpired: () => ({ model }),
    ChangedTagPicker: ({ open }) => {
      if (!showTags(model)) return { model };
      const next = { ...model, tagPicker: { open, query: "" } };
      return open ? requestTags(next) : { model: next };
    },
    QueriedTagPicker: ({ query }) => ({
      model: model.tagPicker.open
        ? { ...model, tagPicker: { ...model.tagPicker, query } }
        : model,
    }),
    PickedTagOption: ({ value }) => {
      if (!model.tagPicker.open || restoringTags(model)) return { model };
      if (value === retryTagChoice) return requestTags(model);
      if (value === clearTagChoice)
        return runSearch({
          ...model,
          filters: { ...model.filters, tagIds: [] },
        });
      const tags = localTags(model) ?? model.tags;
      if (
        !tags?.some(
          ({ id, name }) =>
            id === value &&
            tagNameKey(name).includes(tagNameKey(model.tagPicker.query)),
        )
      )
        return { model };
      return runSearch({
        ...model,
        filters: {
          ...model.filters,
          tagIds: toggleFilter(model.filters.tagIds, value),
        },
      });
    },
  });

type SearchView = Extract<SavedViewDefinition, { source: "search" }>;
export const definition = ({ filters, collectionView }: Model): SearchView => ({
  source: "search",
  query: {
    type: filters.type === "items" ? "all" : filters.type,
    query: filters.query,
    tagIds: filters.tagIds,
    ...(filters.relatedTo ? { relatedTo: filters.relatedTo } : {}),
  },
  layout: collectionView.layout,
  grouped: collectionView.grouped,
  sort: collectionView.sort === "title" ? "title" : "default",
  columns: CollectionView.visibleColumns(collectionView, searchColumns),
});

export const applyView = (
  model: Model,
  saved: SearchView,
): Update.Return<Model, Message> =>
  update(
    {
      ...init(model.accountId),
      mailAvailable: model.mailAvailable,
      itemIndex: model.itemIndex,
      filters:
        saved.query.type === "mail"
          ? mailFilters(saved.query.query)
          : saved.query,
      collectionView: CollectionView.fromDefinition(saved, searchColumns),
    },
    Message.Opened(),
  );

const types = [
  { value: "all", label: "All" },
  ...itemKinds.map((kind) => ({
    value: itemCatalog[kind].search,
    label: `${itemCatalog[kind].label}s`,
  })),
  { value: "mail", label: "Mail" },
] as const;

const labels = { ...itemLabels, mail: "Mail" };
const resultKinds = new Intl.ListFormat("en");
const resultLink = <ParentMessage>(
  result: SearchResult,
  h: HtmlBuilder<ParentMessage>,
) =>
  result.kind === "mail"
    ? {
        href: mailboxUrl(mailMessageLink(result.id), result.mailboxId),
        title: result.title,
        media: outlineIcon(h, mailIconPaths),
      }
    : itemLink(result, h);

const resultDate = <Message>(
  row: SearchResult,
  now: number,
  h: HtmlBuilder<Message>,
) =>
  row.kind === "tag" && row.timestamp === 0
    ? h.empty
    : timestamp(row.timestamp, now, h);

const optionalColumns = (grouped: boolean) => [
  ...(grouped ? [] : [{ key: "kind", label: "Type" }]),
  { key: "date", label: "Date" },
];
const resultCollection = <ParentMessage>(
  rows: readonly SearchResult[],
  view: CollectionView.Model,
  h: HtmlBuilder<ParentMessage>,
) => {
  const common = {
    rows,
    key: (row: SearchResult) =>
      row.kind === "mail" ? `mail-${row.mailboxId}-${row.id}` : itemKey(row),
    groupBy: view.grouped
      ? ({ kind }: SearchResult) => ({
          key: kind,
          label: kind === "mail" ? "Mail" : `${itemLabels[kind]}s`,
        })
      : undefined,
  };
  const now = Date.now();
  if (view.layout === "list")
    return collection(
      {
        ...common,
        layout: "list",
        row: (row) => ({
          ...resultLink(row, h),
          description: view.grouped
            ? resultDate(row, now, h)
            : h.span([], [labels[row.kind]]),
        }),
      },
      h,
    );
  return collection(
    {
      ...common,
      layout: "table",
      label: "Search results",
      columns: [
        {
          key: "title",
          label: "Title",
          cell: (row) => collectionLink(resultLink(row, h), h),
        },
        ...optionalColumns(view.grouped)
          .filter(({ key }) => !view.hiddenColumns.includes(key))
          .map(({ key, label }) => ({
            key,
            label,
            cell: (row: SearchResult) =>
              key === "kind"
                ? h.span([], [labels[row.kind]])
                : resultDate(row, now, h),
          })),
      ],
    },
    h,
  );
};

const retryButton = <ParentMessage>(
  onClick: ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) =>
  button(
    { variant: "outline", size: "sm", onClick, children: ["Try again"] },
    h,
  );

const tagsFilter = <ParentMessage>(
  model: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const { tagIds } = model.filters;
  const tags = restoringTags(model) ? null : (localTags(model) ?? model.tags);
  const tagQuery = tagNameKey(model.tagPicker.query);
  const label = tagIds.length ? `Tags: ${tagIds.length} selected` : "Tags: Any";
  const failed = tags === null && model.tagsRequest === null;
  return combobox(
    {
      id: "search-tags",
      label: "Tags",
      triggerLabel: label,
      triggerText: label,
      triggerIconPaths: [],
      searchLabel: "Search tags",
      open: model.tagPicker.open,
      disabled: false,
      selected: tagIds,
      emptyMessage:
        tags === null
          ? "Loading tags…"
          : tagQuery
            ? "No matching tags."
            : "No tags yet.",
      feedback: failed ? "Could not load tags." : null,
      items: [
        ...(tags ?? [])
          .filter(({ name }) => tagNameKey(name).includes(tagQuery))
          .map(({ id, name }) => ({ value: id, label: name })),
        ...(failed ? [{ value: retryTagChoice, label: "Try again" }] : []),
        ...(!tagQuery && tagIds.length
          ? [
              {
                value: clearTagChoice,
                label: "Clear tags",
                action: "clear" as const,
              },
            ]
          : []),
      ],
      onOpenChange: (open) => toParent(Message.ChangedTagPicker({ open })),
      onQuery: (query) => toParent(Message.QueriedTagPicker({ query })),
      onPick: (value) => toParent(Message.PickedTagOption({ value })),
    },
    h,
  );
};

const searchResults = <ParentMessage>(
  model: Model,
  retry: ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const results = resultsFor(model);
  const remaining = remoteKinds(model);
  const failure = model.failed
    ? `${resultKinds.format(remaining.map((kind) => labels[kind]))} results are unavailable.`
    : null;
  const status = restoringTags(model)
    ? "Loading tags…"
    : !requested(model.filters)
      ? model.filters.type === "mail"
        ? "Enter a search term."
        : "Enter a search term, select tags, or choose a related item."
      : model.request
        ? "Searching…"
        : !results.length &&
            !model.failed &&
            (model.serverResponse || !remaining.length)
          ? model.filters.relatedTo
            ? "No matching related items."
            : "No results found."
          : null;
  return h.div(
    [h.Class("workspace-results")],
    [
      h.div(
        [h.Class("search-feedback")],
        [
          model.serverResponse?.mailIncomplete
            ? h.p(
                [h.Role("status")],
                [
                  "Mail results may be incomplete while indexing is in progress.",
                ],
              )
            : h.empty,
          status
            ? h.p(
                [h.Role("status")],
                [model.request ? spinnerIcon(h, 16) : h.empty, status],
              )
            : h.empty,
          alert(
            {
              message: failure,
              severity: "error",
              announcement: "alert",
              action: failure ? retryButton(retry, h) : undefined,
            },
            h,
          ),
        ],
      ),
      visuallyHiddenStatus(
        results.length
          ? `${results.length} ${results.length === 1 ? "result" : "results"}`
          : null,
        h,
      ),
      resultCollection(results, model.collectionView, h),
    ],
  );
};

export const view = <ParentMessage>(
  model: Model,
  canReadMail: boolean,
  savedViews: Html,
  viewRelated: Html,
  relationFilter: Html,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) =>
  workspace(
    {
      className: "search-workspace",
      layout: "stacked",
      hasSelection: false,
      header: screenHeader(
        {
          title: "Search",
          className: "search-header",
          controls: [
            input(
              [
                h.Id("workspace-search-input"),
                h.Type("search"),
                h.AriaLabel("Search workspace"),
                h.Placeholder(
                  model.filters.type !== "all"
                    ? `Search ${model.filters.type}`
                    : model.filters.relatedTo
                      ? "Search related items"
                      : "Search workspace",
                ),
                h.Autocomplete("off"),
                h.Maxlength(searchQueryLimit),
                h.Value(model.filters.query),
                h.OnInput((query) => toParent(Message.Typed({ query }))),
                h.OnMount(mapMessage(FocusInput(), toParent)),
              ],
              h,
            ),
          ],
          viewControls: [
            nativeSelect(
              {
                label: "Type",
                variant: "ghost",
                showLabel: false,
                options: canReadMail
                  ? types
                  : types.filter(({ value }) => value !== "mail"),
                value: model.filters.type,
                onChange: (value) =>
                  toParent(
                    Message.SelectedType({
                      type: Schema.decodeUnknownSync(SearchType)(value),
                    }),
                  ),
              },
              h,
            ),
            ...(showTags(model) ? [tagsFilter(model, toParent, h)] : []),
            ...(model.filters.type === "mail" ? [] : [relationFilter]),
            CollectionView.control(
              {
                id: "search-view",
                model: model.collectionView,
                toParent: (message) =>
                  toParent(Message.GotCollectionView({ message })),
                groupLabel: "Group by type",
                columns: optionalColumns(model.collectionView.grouped),
                sorts: [
                  { value: "default", label: "Newest first" },
                  { value: "title", label: "Title" },
                ],
              },
              h,
            ),
            savedViews,
          ],
        },
        h,
      ),
      list: h.div(
        [h.Class("workspace-list")],
        [
          viewRelated,
          searchResults(model, toParent(Message.RetriedSearch()), h),
        ],
      ),
    },
    h,
  );
