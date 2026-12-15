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
  ItemSources,
  WorkspaceItemSync,
  sameItemSource,
  type ItemSource,
  itemsAccountHeader,
  itemsFallbackHeader,
  mergeItemCoverage,
} from "./item-sync-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { searchItemIndex } from "./item-query.ts";
import { mailMessageLink } from "./inbox-contract.ts";
import type { CollectionLocation } from "./collection-location.ts";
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
  workspaceViewPath,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import {
  decodeWorkspaceSearchPage,
  rankSearchResults,
  requested,
  searchApi,
  searchKinds,
  SearchFilters,
  searchLimit,
  searchQueryLimit,
  SearchResponse,
  SearchType,
  SearchWorkspace,
  WorkspaceItemRef,
  workspaceItemPath,
  workspaceSearchParams,
  ItemSearchResult,
  type SearchResult,
} from "./search-contract.ts";
import {
  loadSearchFallbacks,
  mergeWorkspaceResults,
  readableSource,
  SearchFallback,
  workspaceQuery,
} from "./workspace-search-sources.ts";
import { clearTagChoice } from "./tag-picker.ts";
import { toggleFilter } from "./tasks-filters.ts";
import { screenHeader, workspace, workspaceSourceLabel } from "./workspace.ts";

const tagPicker = { open: false, query: "" };
const retryTagChoice = "retry";
const choiceKey = ({ workspaceId, id }: { workspaceId?: string; id: string }) =>
  `${workspaceId ?? ""}/${id}`;
const TagCatalog = Schema.Array(Tag);
const RequestId = Schema.NullOr(Schema.String);
const WorkspacePicker = Schema.Literals(["tag", "project", "related"]);
const WorkspaceChoices = Schema.Array(ItemSearchResult);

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
  initialIndex: Schema.NullOr(ItemIndex),
  sources: Schema.NullOr(ItemSources),
  workspaceSync: Schema.Record(Schema.String, WorkspaceItemSync),
  collectionView: CollectionView.Model,
  filters: SearchFilters,
  savedTagIds: SearchFilters.fields.tagIds,
  serverResponse: Schema.NullOr(SearchResponse),
  request: RequestId,
  failed: Schema.Boolean,
  tags: Schema.NullOr(TagCatalog),
  tagsRequest: RequestId,
  tagPicker: Schema.Struct({ open: Schema.Boolean, query: Schema.String }),
  workspaceCatalog: Schema.Array(SearchWorkspace),
  workspacePickerOpen: Schema.Boolean,
  workspaceQuery: Schema.String,
  choicePicker: Schema.NullOr(WorkspacePicker),
  choiceQuery: Schema.String,
  choices: Schema.NullOr(WorkspaceChoices),
  choiceRequest: RequestId,
  offset: Schema.Natural,
});
type Model = typeof Model.Type;

export const init = (
  accountId = "",
  saved?: typeof MailReturn.Type,
  aggregate = false,
): Model => {
  const resume = accountId && saved?.accountId === accountId ? saved : null;
  return {
    accountId,
    // Until mailbox access is known, HTTP can check it for a cold search.
    mailAvailable: true,
    initialIndex: null,
    sources: null,
    workspaceSync: {},
    collectionView: CollectionView.initial,
    filters: {
      query: resume?.query ?? "",
      type: resume ? "mail" : "all",
      tagIds: [],
      ...(aggregate ? { workspaceIds: [] } : {}),
    },
    savedTagIds: resume?.tagIds ?? [],
    serverResponse: null,
    request: null,
    failed: false,
    tags: null,
    tagsRequest: null,
    tagPicker,
    workspaceCatalog: [],
    workspacePickerOpen: false,
    workspaceQuery: "",
    choicePicker: null,
    choiceQuery: "",
    choices: null,
    choiceRequest: null,
    offset: 0,
  };
};

const collectionPresentation = ({
  layout,
  grouped,
  groupByWorkspace,
  sort,
  hiddenColumns,
}: CollectionView.Model): CollectionLocation["view"] => ({
  layout,
  grouped,
  sort,
  hiddenColumns,
  ...(groupByWorkspace ? { groupByWorkspace } : {}),
});

export const location = (model: Model): CollectionLocation => ({
  filters: model.filters,
  view: collectionPresentation(model.collectionView),
  offset: model.offset,
});

type CollectionType = "tasks" | "files" | "links";

export const openCollection = (
  model: Model,
  type: CollectionType | null,
  state: CollectionLocation | null,
  resumeMail = false,
) => {
  const base = init(
    model.accountId,
    resumeMail ? mailReturn(model) : undefined,
    true,
  );
  const filters = state?.filters ?? {
    ...base.filters,
    type: type ?? base.filters.type,
  };
  const safeFilters =
    type &&
    filters.type !== type &&
    !(type === "tasks" && filters.type === "projects")
      ? { ...base.filters, type }
      : filters;
  return update(
    {
      ...base,
      sources: model.sources,
      workspaceCatalog: model.workspaceCatalog,
      workspaceSync: model.workspaceSync,
      initialIndex: model.initialIndex,
      mailAvailable: model.mailAvailable,
      filters: type
        ? { ...safeFilters, workspaceIds: safeFilters.workspaceIds ?? [] }
        : safeFilters,
      collectionView: state
        ? { ...state.view, open: false }
        : base.collectionView,
      offset: state?.offset ?? 0,
    },
    Message.Opened(),
  );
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
  ChangedWorkspacePicker: { open: Schema.Boolean },
  PickedWorkspace: { id: Schema.String },
  QueriedWorkspace: { query: Schema.String },
  PickedPage: { offset: Schema.Natural },
  ChangedReady: {},
  ChangedChoicePicker: { picker: WorkspacePicker, open: Schema.Boolean },
  QueriedChoicePicker: { query: Schema.String },
  PickedChoice: { picker: WorkspacePicker, value: Schema.String },
  LoadedChoices: {
    request: Schema.String,
    choices: Schema.NullOr(WorkspaceChoices),
  },
});
type Message = typeof Message.Type;

export const matchesRequest = (model: Model, request: string) =>
  request === model.request ||
  request === model.tagsRequest ||
  request === model.choiceRequest;

const FocusInput = Mount.define("FocusSearchInput", {
  messages: [Message.FocusedInput],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.FocusedInput();
    }),
});

const RefreshReplicas = Command.define("RefreshSearchReplicas", {
  args: { accountId: Schema.String },
  messages: [Message.FocusedInput],
  execute: ({ accountId }) =>
    Effect.sync(() => {
      refreshItems(accountId);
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
    offset: Schema.Natural,
    fallbacks: Schema.optionalKey(Schema.Array(SearchFallback)),
  },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, accountId, filters, offset, fallbacks }) =>
    fallbacks
      ? loadSearchFallbacks(accountId, fallbacks, offset).pipe(
          Effect.match({
            onFailure: () => Message.SessionExpired({ request }),
            onSuccess: (response) => Message.Loaded({ request, response }),
          }),
        )
      : Effect.tryPromise(async (signal) => {
          const params = workspaceSearchParams(filters, offset);
          const response = await fetch(`${searchApi}?${params}`, {
            signal,
            cache: "no-store",
            headers: { [itemsAccountHeader]: accountId },
          });
          if (response.status === 401 || response.status === 403)
            return Message.SessionExpired({ request });
          if (!response.ok) throw new Error("Search failed");
          const payload: unknown = await response.json();
          return Message.Loaded({
            request,
            response:
              filters.workspaceIds === undefined
                ? Schema.decodeUnknownSync(SearchResponse)(payload)
                : decodeWorkspaceSearchPage(payload),
          });
        }).pipe(
          Effect.orElseSucceed(() =>
            Message.Loaded({ request, response: null }),
          ),
        ),
});

const LoadChoices = Command.define("LoadWorkspaceFilterChoices", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    filters: SearchFilters,
    fallbacks: Schema.optionalKey(Schema.Array(SearchFallback)),
    local: Schema.optionalKey(WorkspaceChoices),
  },
  messages: [Message.LoadedChoices, Message.SessionExpired],
  execute: ({ request, accountId, filters, fallbacks, local }) =>
    fallbacks
      ? loadSearchFallbacks(accountId, fallbacks, 0).pipe(
          Effect.match({
            onFailure: () => Message.SessionExpired({ request }),
            onSuccess: (response) =>
              Message.LoadedChoices({
                request,
                choices: mergeWorkspaceResults(
                  {
                    local: [{ workspaceId: "", rows: [...(local ?? [])] }],
                    fallbacks: [...fallbacks],
                    unavailable: false,
                  },
                  response,
                  0,
                  "title",
                ).results.filter(Schema.is(ItemSearchResult)),
              }),
          }),
        )
      : Effect.tryPromise(async (signal) => {
          const response = await fetch(
            `${searchApi}?${workspaceSearchParams(filters)}`,
            {
              signal,
              cache: "no-store",
              headers: { [itemsAccountHeader]: accountId },
            },
          );
          if (response.status === 401 || response.status === 403)
            return Message.SessionExpired({ request });
          if (!response.ok) throw new Error("Could not load filter choices");
          const page = decodeWorkspaceSearchPage(await response.json());
          return Message.LoadedChoices({
            request,
            choices:
              page.unavailable || page.indexIncomplete
                ? null
                : page.results.filter(Schema.is(ItemSearchResult)),
          });
        }).pipe(
          Effect.orElseSucceed(() =>
            Message.LoadedChoices({ request, choices: null }),
          ),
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

const localTags = ({ filters, initialIndex }: Model) =>
  filters.type !== "mail" &&
  initialIndex &&
  itemTagCatalogComplete(initialIndex)
    ? itemTagCatalog(initialIndex)
    : null;

const remoteKinds = (model: Model): SearchResult["kind"][] => {
  const { type, tagIds, relatedTo } = model.filters;
  const kinds: SearchResult["kind"][] =
    model.initialIndex && model.filters.workspaceIds === undefined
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

export const queryFilters = (model: Model): SearchFilters =>
  model.collectionView.sort === "title" ||
  model.collectionView.sort === "workspace"
    ? { ...model.filters, sort: model.collectionView.sort }
    : model.filters;

const queryFor = (
  model: Model,
  filters = queryFilters(model),
  mailAvailable = model.mailAvailable,
) => {
  if (filters.workspaceIds === undefined || !model.sources) return null;
  return workspaceQuery(
    model.workspaceCatalog,
    model.sources,
    model.workspaceSync,
    filters,
    mailAvailable,
  );
};

const responseFor = (model: Model) => {
  const query = queryFor(model);
  return query
    ? mergeWorkspaceResults(
        query,
        model.serverResponse,
        model.offset,
        queryFilters(model).sort,
      )
    : model.serverResponse;
};

export const resultsFor = (model: Model) => {
  if (model.filters.workspaceIds !== undefined) {
    const response = responseFor(model);
    if (response) return response.results;
    const { workspaceIds, workspaceTags, workspaceProjects, workspaceRelated } =
      model.filters;
    return !model.sources &&
      model.initialIndex &&
      !workspaceIds.length &&
      !workspaceTags?.length &&
      !workspaceProjects?.length &&
      !workspaceRelated &&
      !model.filters.ready
      ? searchItemIndex(model.initialIndex, queryFilters(model))
      : [];
  }
  if (restoringTags(model)) return [];
  const kinds = remoteKinds(model);
  const remote =
    model.serverResponse?.results.filter(({ kind }) => kinds.includes(kind)) ??
    [];
  if (!model.initialIndex) return remote;
  const filters = queryFilters(model);
  return rankSearchResults(
    [...searchItemIndex(model.initialIndex, filters), ...remote],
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
  const { filters, initialIndex, mailAvailable } = model;
  const query = queryFor(model);
  const type =
    filters.type !== "all"
      ? filters.type
      : !mailAvailable || filters.relatedTo
        ? "items"
        : initialIndex && filters.workspaceIds === undefined
          ? "mail"
          : "all";
  return Load({
    request,
    filters: { ...queryFilters(model), type },
    accountId: model.accountId,
    offset: model.offset,
    ...(query ? { fallbacks: query.fallbacks } : {}),
  });
};

const requestResults = (
  model: Model,
  debounce = false,
): Update.Return<Model, Message> => {
  const query = queryFor(model);
  const request = (
    query
      ? query.fallbacks.length
      : model.filters.workspaceIds === undefined &&
        !restoringTags(model) &&
        requested(model.filters) &&
        remoteKinds(model).length
  )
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
  if (model.filters.workspaceIds !== undefined)
    return requestResults(
      { ...model, offset: 0, serverResponse: null },
      debounce,
    );
  const tags = localTags(model);
  const next = tags ? reconcileTags(model, tags) : model;
  return requestResults({ ...next, serverResponse: null }, debounce);
};

const refillRemoteResults = (model: Model): Update.Return<Model, Message> => {
  if (model.filters.workspaceIds !== undefined) return { model };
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
  model.filters.workspaceIds === undefined &&
  (restoringTags(model) || model.filters.tagIds.length)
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
  if (model.filters.workspaceIds !== undefined) {
    const {
      query,
      workspaceIds,
      workspaceProjects,
      ready,
      workspaceTags,
      tagIds,
      ...filters
    } = model.filters;
    return runSearch({
      ...model,
      filters:
        type === "mail"
          ? { ...mailFilters(query), workspaceIds: [] }
          : {
              ...filters,
              query,
              workspaceIds,
              type,
              tagIds: supportsTags(type) ? tagIds : [],
              ...(supportsTags(type) && workspaceTags ? { workspaceTags } : {}),
              ...(type === "all" || type === "tasks"
                ? {
                    ...(workspaceProjects ? { workspaceProjects } : {}),
                    ...(ready ? { ready } : {}),
                  }
                : {}),
            },
      choicePicker: null,
      choiceRequest: null,
    });
  }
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

const requestChoices = (
  model: Model,
  picker: typeof WorkspacePicker.Type,
  query: string,
) => {
  const filters: SearchFilters = {
    type:
      picker === "tag" ? "tags" : picker === "project" ? "projects" : "items",
    workspaceIds: model.filters.workspaceIds ?? [],
    query,
    tagIds: [],
    sort: "title",
  };
  const local = queryFor(model, filters, false);
  if (!local)
    return {
      model: {
        ...model,
        choicePicker: picker,
        choiceQuery: query,
        choiceRequest: null,
        choices: [],
      },
    };
  if (!local.fallbacks.length)
    return {
      model: {
        ...model,
        choicePicker: picker,
        choiceQuery: query,
        choiceRequest: null,
        choices: mergeWorkspaceResults(local, null, 0, "title").results.filter(
          Schema.is(ItemSearchResult),
        ),
      },
    };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      choicePicker: picker,
      choiceQuery: query,
      choices: null,
      choiceRequest: request,
    },
    commands: [
      LoadChoices({
        request,
        accountId: model.accountId,
        filters,
        fallbacks: local.fallbacks,
        local: local.local.flatMap(({ rows }) => rows),
      }),
    ],
  };
};

const pickChoice = (
  model: Model,
  picker: typeof WorkspacePicker.Type,
  value: string,
) => {
  if (picker !== model.choicePicker) return { model };
  if (value === retryTagChoice)
    return requestChoices(model, picker, model.choiceQuery);
  const row = model.choices?.find((row) => choiceKey(row) === value);
  const ref = row?.workspaceId
    ? { workspaceId: row.workspaceId, id: row.id }
    : null;
  if (!ref && value !== clearTagChoice) return { model };
  const filters = { ...model.filters };
  if (picker === "related") {
    delete filters.relatedTo;
    if (ref) filters.workspaceRelated = ref;
    else delete filters.workspaceRelated;
  } else {
    const field = picker === "tag" ? "workspaceTags" : "workspaceProjects";
    if (picker === "tag") filters.tagIds = [];
    const previous = filters[field] ?? [];
    if (!ref) delete filters[field];
    else
      filters[field] = previous.some((entry) => choiceKey(entry) === value)
        ? previous.filter((entry) => choiceKey(entry) !== value)
        : [...previous, ref];
  }
  return runSearch({
    ...model,
    filters,
    ...(picker === "related" ? { choicePicker: null } : {}),
  });
};

const refreshWorkspaceQuery = (
  previous: Model,
  next: Model,
  active: boolean,
  force = false,
) => {
  if (!active || next.filters.workspaceIds === undefined)
    return { model: next };
  return Update.combine(next, [
    (model) => {
      const old = queryFor(previous)?.fallbacks;
      const current = queryFor(model)?.fallbacks;
      return !force && JSON.stringify(old) === JSON.stringify(current)
        ? { model }
        : requestResults(model);
    },
    (model) =>
      model.choicePicker
        ? requestChoices(model, model.choicePicker, model.choiceQuery)
        : { model },
  ]);
};

export const receiveWorkspaceSources = (
  model: Model,
  sources: readonly ItemSource[],
  active: boolean,
) => {
  const workspaceCatalog = sources.map((source) => ({
    id: source.workspaceId,
    initial: source.initial,
    name:
      source.name ??
      model.workspaceCatalog.find(({ id }) => id === source.workspaceId)
        ?.name ??
      (source.initial ? "Personal" : source.workspaceId),
  }));
  const changed = new Set(
    (model.sources ?? [])
      .filter(
        (previous) =>
          !sources.some((source) => sameItemSource(previous, source)),
      )
      .map(({ workspaceId }) => workspaceId),
  );
  return refreshWorkspaceQuery(
    model,
    {
      ...model,
      sources,
      workspaceCatalog,
      serverResponse: model.sources
        ? withoutWorkspaceResults(model, changed)
        : null,
      request: null,
      choiceRequest: null,
      choices:
        model.choices?.filter(
          (row) => !row.workspaceId || !changed.has(row.workspaceId),
        ) ?? null,
    },
    active,
    true,
  );
};

const withoutWorkspaceResults = (model: Model, ids: ReadonlySet<string>) => {
  const response = model.serverResponse;
  return (
    response && {
      ...response,
      results: response.results.filter(
        (row) => row.kind === "mail" || !ids.has(row.workspaceId ?? ""),
      ),
      ...(response.groups && {
        groups: response.groups.filter(
          ({ workspaceId }) => workspaceId === null || !ids.has(workspaceId),
        ),
      }),
    }
  );
};

export const receiveWorkspaceSync = (
  model: Model,
  sync: WorkspaceItemSync,
  active: boolean,
) => {
  const { workspaceId } = sync.source;
  const previous = model.workspaceSync[workspaceId];
  const next = {
    ...model,
    workspaceSync: { ...model.workspaceSync, [workspaceId]: sync },
  };
  if (sync.status === "access-lost" || sync.status === "checking-access") {
    const pruned = {
      ...next,
      serverResponse: withoutWorkspaceResults(model, new Set([workspaceId])),
      request: null,
      choiceRequest: null,
      choices:
        model.choices?.filter((row) => row.workspaceId !== workspaceId) ?? null,
    };
    const response = responseFor(pruned);
    return refreshWorkspaceQuery(
      model,
      response?.total !== undefined && model.offset >= response.total
        ? {
            ...pruned,
            offset:
              Math.max(0, Math.ceil(response.total / searchLimit) - 1) *
              searchLimit,
          }
        : pruned,
      active,
      true,
    );
  }
  return previous?.snapshot === sync.snapshot &&
    previous.status !== "checking-access"
    ? { model: next }
    : refreshWorkspaceQuery(model, next, active);
};

export const receiveItemIndex = (
  model: Model,
  index: ItemIndex,
  searchActive: boolean,
): Update.Return<Model, Message> => {
  const previous = model.initialIndex;
  const sameSource = index.source
    ? sameItemSource(previous?.source, index.source)
    : !previous?.source;
  if (sameSource && previous && previous.version > index.version)
    return { model };
  if (sameSource && previous?.version === index.version) {
    index = mergeItemCoverage(previous, index);
    if (previous === index) return { model };
    const tags = previous.tagsComplete !== index.tagsComplete;
    if (!tags) return { model: { ...model, initialIndex: index } };
  }
  const next = { ...model, initialIndex: index, tags: null, tagsRequest: null };
  if (model.filters.workspaceIds !== undefined) return { model: next };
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
      Update.combine(model, [
        (next) => (next.offset ? requestResults(next) : runSearch(next)),
        restoreFilters,
      ]),
    Left: () => ({
      model: {
        ...model,
        collectionView: { ...model.collectionView, open: false },
        request: null,
        tagsRequest: null,
        choiceRequest: null,
        choicePicker: null,
        workspacePickerOpen: false,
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
    ChangedWorkspacePicker: ({ open }) => ({
      model: { ...model, workspacePickerOpen: open, workspaceQuery: "" },
    }),
    QueriedWorkspace: ({ query }) => ({
      model: { ...model, workspaceQuery: query },
    }),
    PickedWorkspace: ({ id }) => {
      const { workspaceIds } = model.filters;
      if (
        id !== clearTagChoice &&
        !model.workspaceCatalog.some((workspace) => workspace.id === id)
      )
        return { model };
      const next =
        id === clearTagChoice ? [] : toggleFilter(workspaceIds ?? [], id);
      return runSearch({
        ...model,
        filters: { ...model.filters, workspaceIds: next },
        choicePicker: null,
        choiceRequest: null,
      });
    },
    PickedPage: ({ offset }) =>
      requestResults({ ...model, offset, serverResponse: null }),
    ChangedReady: () => {
      const { ready, ...filters } = model.filters;
      return runSearch({
        ...model,
        filters: ready ? filters : { ...filters, ready: true },
      });
    },
    ChangedChoicePicker: ({ picker, open }) =>
      open
        ? requestChoices(model, picker, "")
        : model.choicePicker === picker
          ? { model: { ...model, choicePicker: null, choiceRequest: null } }
          : { model },
    QueriedChoicePicker: ({ query }) =>
      model.choicePicker
        ? requestChoices(model, model.choicePicker, query)
        : { model },
    PickedChoice: ({ picker, value }) => pickChoice(model, picker, value),
    LoadedChoices: ({ request, choices }) =>
      request === model.choiceRequest
        ? { model: { ...model, choices, choiceRequest: null } }
        : { model },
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
    RetriedSearch: () => {
      const result = requestResults(model);
      return {
        ...result,
        commands: [
          ...(result.commands ?? []),
          ...(model.sources
            ? [RefreshReplicas({ accountId: model.accountId })]
            : []),
        ],
      };
    },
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
      if (
        !model.sources &&
        response?.total !== undefined &&
        model.offset > 0 &&
        model.offset >= response.total
      )
        return requestResults({
          ...model,
          offset:
            Math.max(0, Math.ceil(response.total / searchLimit) - 1) *
            searchLimit,
          serverResponse: null,
        });
      const next = {
        ...model,
        workspaceCatalog: model.sources
          ? model.workspaceCatalog
          : (response?.workspaces ?? model.workspaceCatalog),
        request: null,
        serverResponse:
          model.filters.workspaceIds === undefined &&
          model.filters.relatedTo &&
          response
            ? {
                results: response.results.filter((row) => row.kind !== "mail"),
                mailIncomplete: false,
              }
            : (response ?? model.serverResponse),
        failed: response === null,
      };
      const total = responseFor(next)?.total;
      if (
        model.sources &&
        response &&
        total !== undefined &&
        model.offset > 0 &&
        model.offset >= total
      )
        return requestResults({
          ...next,
          serverResponse: null,
          offset: Math.max(0, Math.ceil(total / searchLimit) - 1) * searchLimit,
        });
      return refillRemoteResults(next);
    },
    LoadedTags: ({ request, tags }) => {
      if (request !== model.tagsRequest) return { model };
      const next = { ...model, tagsRequest: null, tags };
      // Failed loads and incomplete snapshots cannot confirm tag deletions.
      const reconciled = reconcileTags(next, model.initialIndex ? null : tags);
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
    ...(filters.workspaceIds === undefined
      ? {}
      : {
          workspaceIds: filters.workspaceIds,
          ...(filters.workspaceTags?.length
            ? { workspaceTags: filters.workspaceTags }
            : {}),
          ...(filters.workspaceProjects?.length
            ? { workspaceProjects: filters.workspaceProjects }
            : {}),
          ...(filters.workspaceRelated
            ? { workspaceRelated: filters.workspaceRelated }
            : {}),
          ...(filters.ready ? { ready: true } : {}),
        }),
  },
  layout: collectionView.layout,
  grouped: collectionView.grouped,
  ...(collectionView.groupByWorkspace ? { groupByWorkspace: true } : {}),
  sort:
    collectionView.sort === "title" || collectionView.sort === "workspace"
      ? collectionView.sort
      : "default",
  columns: CollectionView.visibleColumns(
    collectionView,
    filters.workspaceIds === undefined
      ? searchColumns.slice(0, 3)
      : searchColumns,
  ),
});

export const applyView = (
  model: Model,
  saved: SearchView,
): Update.Return<Model, Message> =>
  update(
    {
      ...init(model.accountId),
      mailAvailable: model.mailAvailable,
      initialIndex: model.initialIndex,
      sources: model.sources,
      workspaceSync: model.workspaceSync,
      workspaceCatalog: model.workspaceCatalog,
      filters:
        saved.query.type === "mail"
          ? { ...saved.query, ...mailFilters(saved.query.query) }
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
    : {
        ...itemLink(result, h),
        ...(result.workspaceId
          ? {
              href:
                result.kind === "view"
                  ? workspaceViewPath(result.workspaceId, result.id)
                  : workspaceItemPath(result.workspaceId, result.id),
            }
          : {}),
      };

const resultDate = <Message>(
  row: SearchResult,
  now: number,
  h: HtmlBuilder<Message>,
) =>
  row.kind === "tag" && row.timestamp === 0
    ? h.empty
    : timestamp(row.timestamp, now, h);

const optionalColumns = (grouped: boolean, aggregate: boolean) => [
  ...(grouped ? [] : [{ key: "kind", label: "Type" }]),
  { key: "date", label: "Date" },
  ...(aggregate ? [{ key: "workspace", label: "Workspace" }] : []),
];
const workspaceLabel = (
  row: SearchResult,
  catalog: readonly SearchWorkspace[],
) => {
  if (row.kind === "mail") return "Mail";
  const source = catalog.find(({ id }) => id === row.workspaceId);
  return source
    ? workspaceSourceLabel(source, catalog)
    : (row.workspaceName ?? "");
};
const resultCollection = <ParentMessage>(
  rows: readonly SearchResult[],
  model: Model,
  title: string,
  h: HtmlBuilder<ParentMessage>,
) => {
  const view = model.collectionView;
  const aggregate = showsWorkspace(model);
  const groupCounts = new Map(
    responseFor(model)?.groups?.map(({ workspaceId, count }) => [
      workspaceId,
      count,
    ]),
  );
  const common = {
    rows,
    key: (row: SearchResult) =>
      row.kind === "mail"
        ? `mail-${row.mailboxId}-${row.id}`
        : `${row.workspaceId ?? ""}/${itemKey(row)}`,
    groupBy: view.groupByWorkspace
      ? (row: SearchResult) => {
          const id = row.kind === "mail" ? null : (row.workspaceId ?? null);
          const count = groupCounts.get(id);
          return {
            key: id ?? "mail",
            label: `${workspaceLabel(row, model.workspaceCatalog)}${count === undefined ? "" : ` (${count})`}`,
          };
        }
      : view.grouped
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
          description:
            view.grouped && !aggregate
              ? resultDate(row, now, h)
              : h.span(
                  [],
                  [
                    labels[row.kind],
                    ...(aggregate &&
                    !view.groupByWorkspace &&
                    row.kind !== "mail"
                      ? [` · ${workspaceLabel(row, model.workspaceCatalog)}`]
                      : []),
                  ],
                ),
        }),
      },
      h,
    );
  return collection(
    {
      ...common,
      layout: "table",
      label: `${title} results`,
      columns: [
        {
          key: "title",
          label: "Title",
          cell: (row) => collectionLink(resultLink(row, h), h),
        },
        ...optionalColumns(view.grouped, aggregate)
          .filter(({ key }) => !view.hiddenColumns.includes(key))
          .map(({ key, label }) => ({
            key,
            label,
            cell: (row: SearchResult) =>
              key === "kind"
                ? h.span([], [labels[row.kind]])
                : key === "workspace"
                  ? h.span([], [workspaceLabel(row, model.workspaceCatalog)])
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
  title: string,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const results = resultsFor(model);
  const response = responseFor(model);
  const stale = model.workspaceCatalog.filter(
    ({ id }) =>
      (!model.filters.workspaceIds?.length ||
        model.filters.workspaceIds.includes(id)) &&
      model.workspaceSync[id]?.status === "unavailable",
  );
  const syncing = model.workspaceCatalog.filter(
    ({ id }) =>
      (!model.filters.workspaceIds?.length ||
        model.filters.workspaceIds.includes(id)) &&
      model.workspaceSync[id]?.status === "syncing",
  );
  const remaining = remoteKinds(model);
  const failure =
    stale.length && model.filters.type !== "mail"
      ? `Sync unavailable for ${stale.map(({ name }) => name).join(", ")}.`
      : response?.unavailable
        ? "A workspace used by these filters is unavailable."
        : model.failed
          ? `${resultKinds.format(remaining.map((kind) => labels[kind])) || "Search"} results are unavailable.`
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
            !failure &&
            !response?.indexIncomplete &&
            !response?.mailIncomplete &&
            (response || !remaining.length)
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
          syncing.length && model.filters.type !== "mail"
            ? h.p(
                [h.Role("status")],
                [
                  `Updating results for ${syncing.map(({ name }) => name).join(", ")}…`,
                ],
              )
            : h.empty,
          response?.mailIncomplete
            ? h.p(
                [h.Role("status")],
                [
                  "Mail results may be incomplete while indexing is in progress.",
                ],
              )
            : h.empty,
          response?.indexIncomplete
            ? h.p(
                [h.Role("status")],
                [
                  "Some workspace results are unavailable while their index is incomplete.",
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
              action: failure
                ? retryButton(toParent(Message.RetriedSearch()), h)
                : undefined,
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
      resultCollection(results, model, title, h),
      response?.total
        ? h.nav(
            [h.AriaLabel(`${title} pages`)],
            [
              h.p(
                [h.Role("status")],
                [
                  `${model.offset + 1}–${model.offset + results.length} of ${response.total}${
                    response.indexIncomplete || response.mailIncomplete
                      ? " indexed"
                      : ""
                  } results`,
                ],
              ),
              ...(model.offset
                ? [
                    button(
                      {
                        variant: "outline",
                        size: "sm",
                        children: ["Previous page"],
                        onClick: toParent(
                          Message.PickedPage({
                            offset: Math.max(0, model.offset - searchLimit),
                          }),
                        ),
                      },
                      h,
                    ),
                  ]
                : []),
              ...(response.nextOffset == null
                ? []
                : [
                    button(
                      {
                        variant: "outline",
                        size: "sm",
                        children: ["Next page"],
                        onClick: toParent(
                          Message.PickedPage({
                            offset: response.nextOffset,
                          }),
                        ),
                      },
                      h,
                    ),
                  ]),
            ],
          )
        : h.empty,
    ],
  );
};

const workspaceFilter = <ParentMessage>(
  model: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const available = model.workspaceCatalog.filter(({ id }) => {
    const source = model.sources?.find(({ workspaceId }) => workspaceId === id);
    return source && readableSource(source, model.workspaceSync[id]);
  });
  const selected = model.filters.workspaceIds ?? [];
  const label = selected.length
    ? `Workspace: ${selected.length} selected`
    : "Workspace: All";
  return combobox(
    {
      id: "search-workspaces",
      label: "Workspace",
      triggerLabel: label,
      triggerText: label,
      triggerIconPaths: [],
      searchLabel: "Search workspaces",
      open: model.workspacePickerOpen,
      disabled: !available.length && !selected.length,
      selected,
      emptyMessage: "No matching workspaces.",
      feedback: null,
      items: [
        ...available
          .filter(({ name }) =>
            name
              .toLocaleLowerCase()
              .includes(model.workspaceQuery.toLocaleLowerCase()),
          )
          .map((source) => ({
            value: source.id,
            label: source.initial
              ? `${source.name} (personal)`
              : workspaceSourceLabel(source, available),
          })),
        ...(selected.length
          ? [
              {
                value: clearTagChoice,
                label: "All workspaces",
                action: "clear" as const,
              },
            ]
          : []),
      ],
      onOpenChange: (open) =>
        toParent(Message.ChangedWorkspacePicker({ open })),
      onQuery: (query) => toParent(Message.QueriedWorkspace({ query })),
      onPick: (id) => toParent(Message.PickedWorkspace({ id })),
    },
    h,
  );
};

const scopedChoiceFilter = <ParentMessage>(
  model: Model,
  picker: typeof WorkspacePicker.Type,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const related = model.filters.workspaceRelated;
  const selected = (
    picker === "tag"
      ? (model.filters.workspaceTags ?? [])
      : picker === "project"
        ? (model.filters.workspaceProjects ?? [])
        : related
          ? [related]
          : []
  ).map(choiceKey);
  const label =
    picker === "tag"
      ? "Tags"
      : picker === "project"
        ? "Projects"
        : "Related to";
  const trigger = selected.length
    ? `${label}: ${selected.length} selected`
    : label;
  const open = model.choicePicker === picker;
  return combobox(
    {
      id: `search-workspace-${picker}`,
      label,
      triggerLabel: trigger,
      triggerText: trigger,
      triggerIconPaths: [],
      searchLabel: `Search ${label.toLowerCase()}`,
      open,
      disabled: false,
      selected,
      emptyMessage: model.choiceRequest ? "Loading…" : "No matching choices.",
      feedback:
        open && !model.choiceRequest && !model.choices
          ? "Choices are unavailable."
          : null,
      items: [
        ...(open ? (model.choices ?? []) : []).map((row) => ({
          value: choiceKey(row),
          label: `${row.title} · ${workspaceLabel(row, model.workspaceCatalog)}`,
        })),
        ...(open && !model.choiceRequest && !model.choices
          ? [{ value: retryTagChoice, label: "Try again" }]
          : []),
        ...(selected.length
          ? [
              {
                value: clearTagChoice,
                label: `Clear ${label.toLowerCase()}`,
                action: "clear" as const,
              },
            ]
          : []),
      ],
      onOpenChange: (open) =>
        toParent(Message.ChangedChoicePicker({ picker, open })),
      onQuery: (query) => toParent(Message.QueriedChoicePicker({ query })),
      onPick: (value) => toParent(Message.PickedChoice({ picker, value })),
    },
    h,
  );
};

const showsWorkspace = (model: Model) =>
  model.filters.workspaceIds !== undefined &&
  (model.workspaceCatalog.length > 1 ||
    model.filters.workspaceIds.length > 0 ||
    model.collectionView.groupByWorkspace ||
    model.collectionView.sort === "workspace");

export const view = <ParentMessage>(
  model: Model,
  canReadMail: boolean,
  savedViews: Html,
  viewRelated: Html,
  relationFilter: Html,
  options: {
    title: string;
    type?: CollectionType;
    screenSwitcher?: import("./workspace.ts").ScreenSwitcherSlot;
  },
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
          title: options.title,
          ...(options.screenSwitcher
            ? { screenSwitcher: options.screenSwitcher }
            : {}),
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
                ...(options.type
                  ? []
                  : [h.OnMount(mapMessage(FocusInput(), toParent))]),
              ],
              h,
            ),
          ],
          viewControls: [
            ...(options.type && options.type !== "tasks"
              ? []
              : [
                  nativeSelect(
                    {
                      label: "Type",
                      variant: "ghost",
                      showLabel: false,
                      options:
                        options.type === "tasks"
                          ? types.filter(
                              ({ value }) =>
                                value === "tasks" || value === "projects",
                            )
                          : canReadMail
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
                ]),
            ...(model.filters.workspaceIds !== undefined &&
            model.filters.type !== "mail"
              ? [
                  ...(showsWorkspace(model)
                    ? [workspaceFilter(model, toParent, h)]
                    : []),
                  ...(showTags(model)
                    ? [scopedChoiceFilter(model, "tag", toParent, h)]
                    : []),
                  ...(model.filters.type === "all" ||
                  model.filters.type === "tasks"
                    ? [
                        scopedChoiceFilter(model, "project", toParent, h),
                        button(
                          {
                            variant: "outline",
                            size: "sm",
                            children: [
                              model.filters.ready
                                ? "Ready tasks only"
                                : "All readiness states",
                            ],
                            onClick: toParent(Message.ChangedReady()),
                          },
                          h,
                        ),
                      ]
                    : []),
                  scopedChoiceFilter(model, "related", toParent, h),
                ]
              : [
                  ...(showTags(model) ? [tagsFilter(model, toParent, h)] : []),
                  ...(model.filters.type === "mail" ? [] : [relationFilter]),
                ]),
            CollectionView.control(
              {
                id: "search-view",
                model: model.collectionView,
                toParent: (message) =>
                  toParent(Message.GotCollectionView({ message })),
                groupLabel: "Group by type",
                columns: optionalColumns(
                  model.collectionView.grouped,
                  showsWorkspace(model),
                ),
                workspaceGrouping: showsWorkspace(model),
                sorts: [
                  { value: "default", label: "Newest first" },
                  { value: "title", label: "Title" },
                  ...(showsWorkspace(model)
                    ? [{ value: "workspace" as const, label: "Workspace" }]
                    : []),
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
        [viewRelated, searchResults(model, options.title, toParent, h)],
      ),
    },
    h,
  );
