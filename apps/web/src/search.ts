import {
  alert,
  backIcon,
  button,
  checkbox,
  collection,
  collectionLink,
  combobox,
  input,
  mailIconPaths,
  outlineIcon,
  sidebarDisclosure,
  sidebarClassNames,
  spinnerIcon,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Mount, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { mapMessage } from "foldkit/mount";
import { includesWorkspace } from "./active-workspaces.ts";
import * as Soup from "./soup.ts";
import {
  ItemSource,
  sameItemSource,
  itemReadHeaders,
  itemsAccountHeader,
  itemsFallbackHeader,
} from "./item-sync-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { ItemReference, sameItemReference } from "./item-reference-contract.ts";
import {
  ItemQuerySessionExpired,
  queryPrivateRelationPage,
  searchItemIndex,
} from "./item-query.ts";
import {
  type CollectionLocation,
  SearchSelection,
  searchSelectionHash,
} from "./collection-location.ts";
import * as CollectionView from "./collection-view.ts";
import { itemLabels, itemLink } from "./item-detail.ts";
import {
  itemCatalog,
  itemKinds,
  ItemId,
  Tag,
  tagNameKey,
  tagsApi,
} from "./items-contract.ts";
import {
  searchColumns,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import {
  decodeWorkspaceSearchPage,
  rankSearchResults,
  requested,
  compareSearchResults,
  searchApi,
  searchIncludesMail,
  mailResultsOnly,
  searchKinds,
  SearchFilters,
  SearchFilterType,
  SearchRequest,
  searchLimit,
  searchQueryLimit,
  SearchResponse,
  SearchType,
  SearchWorkspace,
  selectedSearchTypes,
  workspaceSearchParams,
  ItemSearchResult,
  type SearchResult,
} from "./search-contract.ts";
import {
  appendWorkspaceResults,
  loadSearchFallbacks,
  mergeWorkspaceResults,
  SearchFallback,
  searchResultKey,
  SearchSessionExpired,
  workspaceQuery,
} from "./workspace-search-sources.ts";
import { clearTagChoice } from "./tag-picker.ts";
import { toggleFilter } from "./tasks-filters.ts";
import {
  isWorkspaceSplit,
  observeListEnd,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  screenHeader,
  screenHeaderBack,
  type ScreenSwitcherSlot,
  WatchWorkspaceWidth,
  WorkspaceLayout,
  workspaceLayoutButton,
  workspaceLayoutMessages,
  workspace,
  workspaceSourceLabel,
} from "./workspace.ts";

const splitViewKey = "orumai.search.splitView";
const tagPicker = { open: false, query: "" };
const retryTagChoice = "retry";
const choiceKey = ({ workspaceId, id }: { workspaceId?: string; id: string }) =>
  `${workspaceId ?? ""}/${id}`;
const TagCatalog = Schema.Array(Tag);
const RequestId = Schema.NullOr(Schema.String);
const WorkspacePicker = Schema.Literals(["tag", "project", "related"]);
const WorkspaceChoices = Schema.Array(ItemSearchResult);
const ChoiceFacet = Schema.Literals(["tag", "project"]);
type ChoiceFacet = typeof ChoiceFacet.Type;
const Facet = Schema.Struct({
  open: Schema.Boolean,
  choices: Schema.NullOr(WorkspaceChoices),
  request: RequestId,
});
type Facet = typeof Facet.Type;
const emptyFacet: Facet = {
  open: false,
  choices: null,
  request: null,
};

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

const PrivateRelation = Schema.Struct({
  reference: ItemReference,
  access: Schema.NullOr(ItemSource),
});

export const Model = Schema.Struct({
  accountId: Schema.String,
  mailAvailable: Schema.Boolean,
  collectionView: CollectionView.Model,
  layout: WorkspaceLayout,
  filters: SearchFilters,
  privateRelation: Schema.NullOr(
    Schema.Struct({ ...PrivateRelation.fields, key: Schema.String }),
  ),
  savedTagIds: SearchFilters.fields.tagIds,
  serverResponse: Schema.NullOr(SearchResponse),
  request: RequestId,
  failed: Schema.Boolean,
  tags: Schema.NullOr(TagCatalog),
  tagsRequest: RequestId,
  tagPicker: Schema.Struct({ open: Schema.Boolean, query: Schema.String }),
  typePickerOpen: Schema.Boolean,
  typesExpanded: Schema.Boolean,
  facets: Schema.Struct({ tag: Facet, project: Facet }),
  workspaceCatalog: Schema.Array(SearchWorkspace),
  activeWorkspaceIds: Schema.NullOr(Schema.Array(SearchWorkspace.fields.id)),
  viewWorkspaceId: Schema.NullOr(SearchWorkspace.fields.id),
  choicePicker: Schema.NullOr(WorkspacePicker),
  choiceQuery: Schema.String,
  choices: Schema.NullOr(WorkspaceChoices),
  choiceRequest: RequestId,
  offset: Schema.Natural,
});
export type Model = typeof Model.Type;

// The application supplies Soup for each update and render. Only Model is
// retained as Search state.
export type Context = Model & { readonly soup: Soup.Model };
export const withSoup = (model: Model, soup: Soup.Model): Context => ({
  ...model,
  soup,
});
export const withoutSoup = ({ soup: _, ...model }: Context): Model => model;

export const init = (
  accountId = "",
  saved?: typeof MailReturn.Type,
  aggregate = false,
  layout = typeof matchMedia === "undefined"
    ? { wide: false, split: true }
    : readWorkspaceLayout(splitViewKey, true),
): Model => {
  const resume = accountId && saved?.accountId === accountId ? saved : null;
  return {
    accountId,
    // Until mailbox access is known, HTTP can check it for a cold search.
    mailAvailable: true,
    collectionView: CollectionView.initial,
    layout,
    filters: {
      query: resume?.query ?? "",
      type: resume ? "mail" : "all",
      tagIds: [],
      ...(aggregate ? { workspaceIds: [] } : {}),
    },
    privateRelation: null,
    savedTagIds: resume?.tagIds ?? [],
    serverResponse: null,
    request: null,
    failed: false,
    tags: null,
    tagsRequest: null,
    tagPicker,
    typePickerOpen: false,
    typesExpanded: true,
    facets: { tag: emptyFacet, project: emptyFacet },
    workspaceCatalog: [],
    activeWorkspaceIds: null,
    viewWorkspaceId: null,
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
  offset: model.privateRelation ? 0 : model.offset,
});

type CollectionType = "tasks" | "files" | "links";

export const openCollection = (
  model: Context,
  type: CollectionType | null,
  state: CollectionLocation | null,
  resumeMail = false,
) => {
  const base = init(
    model.accountId,
    resumeMail ? mailReturn(model) : undefined,
    true,
    model.layout,
  );
  const filters = state?.filters ?? {
    ...base.filters,
    type: type ?? base.filters.type,
  };
  const safeFilters =
    type &&
    (filters.types ||
      (filters.type !== type &&
        !(type === "tasks" && filters.type === "projects")))
      ? { ...base.filters, type }
      : filters;
  return update(
    {
      ...base,
      soup: model.soup,
      workspaceCatalog: model.workspaceCatalog,
      activeWorkspaceIds: model.activeWorkspaceIds,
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
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  Opened: {},
  Left: {},
  FocusUpdated: {},
  ReturnedToList: { selection: SearchSelection },
  Typed: { query: Schema.String },
  ChangedTypePicker: { open: Schema.Boolean },
  SelectedType: { type: SearchType },
  ChangedTypesSection: { open: Schema.Boolean },
  ToggledSearchType: { type: SearchFilterType, checked: Schema.Boolean },
  ChangedFacet: { facet: ChoiceFacet, open: Schema.Boolean },
  RetriedFacet: { facet: ChoiceFacet },
  ToggledFacetChoice: {
    facet: ChoiceFacet,
    value: Schema.String,
    checked: Schema.Boolean,
  },
  ClearedFacet: { facet: ChoiceFacet },
  SelectedRelation: {
    id: Schema.NullOr(ItemId),
    workspaceId: Schema.optionalKey(SearchWorkspace.fields.id),
  },
  SelectedPrivateRelation: {
    relation: Schema.NullOr(PrivateRelation),
    replace: Schema.optionalKey(Schema.Boolean),
  },
  RefreshedResults: {},
  GotCollectionView: { message: CollectionView.Message },
  RetriedSearch: {},
  RequestedTags: {},
  Debounced: { request: Schema.String },
  Loaded: {
    request: Schema.String,
    response: Schema.NullOr(SearchResponse),
    appendOffset: Schema.optionalKey(Schema.Natural),
  },
  LoadedTags: { request: Schema.String, tags: Schema.NullOr(TagCatalog) },
  SessionExpired: { request: Schema.String },
  ChangedTagPicker: { open: Schema.Boolean },
  QueriedTagPicker: { query: Schema.String },
  PickedTagOption: { value: Schema.String },
  RequestedMore: { query: Schema.String, offset: Schema.Natural },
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
  request === model.choiceRequest ||
  request === model.facets.tag.request ||
  request === model.facets.project.request;

const FocusSearchElement = Mount.define("FocusSearchElement", {
  messages: [Message.FocusUpdated],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.FocusUpdated();
    }),
});

const FocusResult = Command.define("FocusSearchResult", {
  args: { selection: SearchSelection },
  messages: [Message.FocusUpdated],
  execute: ({ selection }) =>
    focus(
      `.search-workspace .workspace-results a[href$="${searchSelectionHash(selection)}"]`,
      {
        preventScroll: true,
      },
    ).pipe(
      Effect.catch(() => focus("#workspace-search-input")),
      Effect.ignore,
      Effect.as(Message.FocusUpdated()),
    ),
});

const ObserveResultsEnd = Mount.defineStream("ObserveSearchResultsEnd", {
  args: { query: Schema.String, offset: Schema.Natural },
  messages: [Message.RequestedMore],
  execute: ({ element, viewStateChanges, query, offset }) =>
    observeListEnd(
      element,
      viewStateChanges,
      Message.RequestedMore({ query, offset }),
    ),
});

const RefreshReplicas = Command.define("RefreshSearchReplicas", {
  args: { accountId: Schema.String },
  messages: [Message.FocusUpdated],
  execute: ({ accountId }) =>
    Effect.sync(() => {
      refreshItems(accountId);
      return Message.FocusUpdated();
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
    append: Schema.optionalKey(Schema.Boolean),
    fallbacks: Schema.optionalKey(Schema.Array(SearchFallback)),
  },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, accountId, filters, offset, fallbacks, append }) =>
    fallbacks
      ? loadSearchFallbacks(accountId, fallbacks, offset, { append }).pipe(
          Effect.match({
            onFailure: (failure) =>
              failure instanceof SearchSessionExpired
                ? Message.SessionExpired({ request })
                : Message.Loaded({
                    request,
                    response: null,
                    appendOffset: offset,
                  }),
            onSuccess: (response) =>
              Message.Loaded({
                request,
                response,
                ...(append && { appendOffset: offset }),
              }),
          }),
        )
      : Effect.tryPromise(async (signal) => {
          const params = workspaceSearchParams(filters, offset);
          const response = await fetch(`${searchApi}?${params}`, {
            signal,
            cache: "no-store",
            headers: { ...itemReadHeaders, [itemsAccountHeader]: accountId },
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

const LoadPrivate = Command.define("LoadPrivateRelatedSearchResults", {
  args: {
    accountId: Schema.String,
    request: Schema.String,
    reference: ItemReference,
    access: ItemSource,
    filters: SearchFilters,
    offset: Schema.Natural,
  },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ accountId, request, access, reference, filters, offset }) =>
    Effect.tryPromise(async (signal) =>
      Message.Loaded({
        request,
        response: await queryPrivateRelationPage(
          accountId,
          access,
          { reference, filters, offset, includePrevious: true },
          signal,
        ),
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error.cause instanceof ItemQuerySessionExpired
            ? Message.SessionExpired({ request })
            : Message.Loaded({ request, response: null }),
        ),
      ),
    ),
});

const LoadChoices = Command.define("LoadWorkspaceFilterChoices", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    filters: SearchRequest,
    fallbacks: Schema.optionalKey(Schema.Array(SearchFallback)),
    local: Schema.optionalKey(WorkspaceChoices),
    allChoices: Schema.optionalKey(Schema.Boolean),
  },
  messages: [Message.LoadedChoices, Message.SessionExpired],
  execute: ({ request, accountId, filters, fallbacks, local, allChoices }) =>
    fallbacks
      ? loadSearchFallbacks(accountId, fallbacks, 0, {
          allPages: allChoices,
        }).pipe(
          Effect.match({
            onFailure: () => Message.SessionExpired({ request }),
            onSuccess: (response) =>
              Message.LoadedChoices({
                request,
                choices: allChoices
                  ? [...(local ?? []), ...response.results]
                      .filter(Schema.is(ItemSearchResult))
                      .sort(compareSearchResults("title"))
                  : mergeWorkspaceResults(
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
              headers: { ...itemReadHeaders, [itemsAccountHeader]: accountId },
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

const supportsTags = ({ type, types }: Pick<SearchFilters, "type" | "types">) =>
  searchKinds(type, types).some((kind) => itemCatalog[kind].taggable);

// Older views identify personal items without a workspace id. Wait for the
// corresponding source when restoring a workspace selection on a cold load.
export const initialWorkspaceId = (soup: Soup.Model) =>
  Soup.initialSource(soup)?.workspaceId;

const initialActive = ({ soup, activeWorkspaceIds }: Context) =>
  Soup.initialSelected(soup, activeWorkspaceIds);

// Keep the control available to clear a filter in an older saved view.
const showTags = ({ filters }: Model) =>
  supportsTags(filters) || filters.tagIds.length > 0;

const restoringTags = (model: Context) =>
  supportsTags(model.filters) &&
  model.savedTagIds.length > 0 &&
  initialActive(model);

const completeTagCatalog = (index: ReturnType<typeof Soup.snapshot>) =>
  index && itemTagCatalogComplete(index) ? itemTagCatalog(index) : null;

const localTags = (model: Context) =>
  model.filters.type !== "mail" && initialActive(model)
    ? completeTagCatalog(Soup.snapshot(model.soup))
    : null;

const remoteKinds = (model: Context): SearchResult["kind"][] => {
  const kinds: SearchResult["kind"][] =
    model.filters.workspaceIds === undefined &&
    (Soup.snapshot(model.soup) || !initialActive(model))
      ? []
      : searchKinds(model.filters.type, model.filters.types);
  if (model.mailAvailable && searchIncludesMail(model.filters))
    kinds.push("mail");
  return kinds;
};

export const queryFilters = (model: Model): SearchFilters =>
  model.collectionView.sort === "title" ||
  model.collectionView.sort === "workspace"
    ? { ...model.filters, sort: model.collectionView.sort }
    : model.filters;

const queryFor = (
  model: Context,
  filters: SearchRequest = queryFilters(model),
  mailAvailable = model.mailAvailable,
) => {
  if (
    model.privateRelation ||
    filters.workspaceIds === undefined ||
    !model.soup.sources
  )
    return null;
  return workspaceQuery(
    workspaceCatalogFor(model),
    model.soup,
    filters,
    mailAvailable,
    model.viewWorkspaceId ? [model.viewWorkspaceId] : model.activeWorkspaceIds,
  );
};

const responseFor = (model: Context, query = queryFor(model)) =>
  query
    ? mergeWorkspaceResults(
        query,
        model.serverResponse,
        model.offset,
        queryFilters(model).sort,
      )
    : model.serverResponse;

const clampOffset = (model: Context): Context => {
  if (!model.offset) return model;
  const total = responseFor(model)?.total;
  return total !== undefined && model.offset >= total
    ? {
        ...model,
        offset: Math.max(0, Math.ceil(total / searchLimit) - 1) * searchLimit,
      }
    : model;
};

export const resultsFor = (model: Context, response = responseFor(model)) => {
  const index = Soup.snapshot(model.soup);
  if (model.privateRelation) return response?.results ?? [];
  if (model.filters.workspaceIds !== undefined) {
    if (response) return response.results;
    const { workspaceIds, workspaceTags, workspaceProjects, workspaceRelated } =
      model.filters;
    return !model.soup.sources &&
      index &&
      initialActive(model) &&
      !workspaceIds.length &&
      !workspaceTags?.length &&
      !workspaceProjects?.length &&
      !workspaceRelated &&
      !model.filters.ready
      ? searchItemIndex(index, queryFilters(model))
      : [];
  }
  if (restoringTags(model)) return [];
  const kinds = remoteKinds(model);
  const remote =
    model.serverResponse?.results.filter(({ kind }) => kinds.includes(kind)) ??
    [];
  if (!index || !initialActive(model)) return remote;
  const filters = queryFilters(model);
  return rankSearchResults(
    [...searchItemIndex(index, filters), ...remote],
    filters.sort,
  );
};

export const queryKey = (model: Model) =>
  JSON.stringify([
    queryFilters(model),
    model.activeWorkspaceIds,
    model.privateRelation?.key,
  ]);

const requestMore = (
  model: Context,
  query: string,
  offset: number,
): Update.Return<Context, Message> => {
  if (model.request || query !== queryKey(model) || offset <= model.offset)
    return { model };
  if (model.privateRelation) {
    if (model.serverResponse?.nextOffset !== offset) return { model };
    return requestResults({ ...model, offset });
  }
  const sources = queryFor(model);
  if (!sources || responseFor(model, sources)?.nextOffset !== offset)
    return { model };
  // Each remote source already supplied the first `offset` rows. Only
  // sources with more matches can affect the next globally sorted page.
  const counts = new Map(
    model.serverResponse?.groups?.map(({ workspaceId, count }) => [
      workspaceId,
      count,
    ]),
  );
  const fallbacks = sources.fallbacks.filter(
    ({ workspaceId }) => (counts.get(workspaceId) ?? 0) > offset,
  );
  if (!fallbacks.length) return { model: { ...model, offset, failed: false } };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, failed: false },
    commands: [
      Load({
        accountId: model.accountId,
        request,
        filters: queryFilters(model),
        fallbacks,
        offset,
        append: true,
      }),
    ],
  };
};

const availableTags = (filters: SearchFilters, tags: readonly Tag[]) => {
  if (!filters.tagIds.length) return filters;
  const available = new Set(tags.map(({ id }) => id));
  const tagIds = filters.tagIds.filter((id) => available.has(id));
  return tagIds.length === filters.tagIds.length
    ? filters
    : { ...filters, tagIds };
};

const loadResults = (model: Context, request: string) => {
  if (model.privateRelation?.access) {
    const { access, reference } = model.privateRelation;
    return LoadPrivate({
      accountId: model.accountId,
      request,
      access,
      reference,
      filters: queryFilters(model),
      offset: model.offset,
    });
  }
  const { filters, mailAvailable } = model;
  const initialIndex = Soup.snapshot(model.soup);
  const query = queryFor(model);
  const type =
    filters.type !== "all"
      ? filters.type
      : !mailAvailable || filters.relatedTo
        ? "items"
        : filters.workspaceIds === undefined &&
            (initialIndex || !initialActive(model))
          ? "mail"
          : "all";
  const { types, ...queryFiltersWithoutTypes } = queryFilters(model);
  return Load({
    request,
    filters: {
      ...queryFiltersWithoutTypes,
      type,
      ...(types && type !== "mail" ? { types } : {}),
    },
    accountId: model.accountId,
    offset: model.offset,
    ...(query ? { fallbacks: query.fallbacks } : {}),
  });
};

const requestResults = (
  model: Context,
  debounce = false,
): Update.Return<Context, Message> => {
  if (model.privateRelation) {
    const { access, reference } = model.privateRelation;
    const request =
      access &&
      initialActive(model) &&
      (reference.source === "workspace") === mailResultsOnly(model.filters)
        ? crypto.randomUUID()
        : null;
    return {
      model: {
        ...model,
        request,
        serverResponse: request ? model.serverResponse : null,
        failed: !request,
      },
      commands: request
        ? [debounce ? Debounce({ request }) : loadResults(model, request)]
        : [],
    };
  }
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

const reconcileTags = (
  model: Context,
  tags: readonly Tag[] | null,
): Context => {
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

const runSearch = (model: Context, debounce = false) => {
  if (model.privateRelation || model.filters.workspaceIds !== undefined)
    return requestResults(
      { ...model, offset: 0, serverResponse: null },
      debounce,
    );
  const tags = localTags(model);
  const next = tags ? reconcileTags(model, tags) : model;
  return requestResults({ ...next, serverResponse: null }, debounce);
};

const refillRemoteResults = (
  model: Context,
): Update.Return<Context, Message> => {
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

const requestTags = (model: Context) => {
  if (
    model.filters.type === "mail" ||
    !initialActive(model) ||
    localTags(model) ||
    model.tagsRequest
  )
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, tagsRequest: request },
    commands: [LoadTags({ request, accountId: model.accountId })],
  };
};

const restoreFilters = (model: Context) =>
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
  model: Context,
  type: SearchFilters["type"],
): Update.Return<Context, Message> => {
  if (type === model.filters.type) return { model };
  if (mailResultsOnly(model.filters) !== (type === "mail"))
    model = { ...model, privateRelation: null };
  if (model.filters.workspaceIds !== undefined) {
    const {
      query,
      workspaceIds,
      workspaceProjects,
      ready,
      workspaceTags,
      tagIds,
      types: _types,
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
              tagIds: supportsTags({ type }) ? tagIds : [],
              ...(supportsTags({ type }) && workspaceTags
                ? { workspaceTags }
                : {}),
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
  if (!supportsTags({ type }))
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
  const next: Context = { ...model, filters: { ...model.filters, type } };
  return Update.combine(next, [
    (next) => runSearch(next, type === "files"),
    restoreFilters,
  ]);
};

const requestChoices = (
  model: Context,
  picker: typeof WorkspacePicker.Type,
  query: string,
  facet?: ChoiceFacet,
) => {
  const store = (choices: Facet["choices"], request: Facet["request"]) =>
    facet
      ? withFacet(model, facet, { open: true, choices, request })
      : {
          ...model,
          choicePicker: picker,
          choiceQuery: query,
          choices,
          choiceRequest: request,
        };
  const initialId = initialWorkspaceId(model.soup);
  const workspaceIds =
    model.filters.workspaceIds ?? (facet && initialId ? [initialId] : []);
  const filters: SearchRequest = {
    type:
      picker === "tag"
        ? "tag-choices"
        : picker === "project"
          ? "projects"
          : "relation-choices",
    workspaceIds,
    query,
    tagIds: [],
    sort: "title",
  };
  // Filter options use the active grants independently of the current result
  // set, including when replacing a private Mail selection.
  const local =
    facet && model.filters.workspaceIds === undefined && !initialId
      ? null
      : queryFor({ ...model, privateRelation: null }, filters, false);
  if (!local) return { model: store([], null) };
  const rows = local.local.flatMap(({ rows }) => rows);
  if (!local.fallbacks.length)
    return {
      model: store(
        facet
          ? rows.sort(compareSearchResults("title"))
          : mergeWorkspaceResults(local, null, 0, "title").results.filter(
              Schema.is(ItemSearchResult),
            ),
        null,
      ),
    };
  const request = crypto.randomUUID();
  return {
    model: store(facet ? model.facets[facet].choices : null, request),
    commands: [
      LoadChoices({
        request,
        accountId: model.accountId,
        filters,
        fallbacks: local.fallbacks,
        local: rows,
        ...(facet ? { allChoices: true } : {}),
      }),
    ],
  };
};

const withFacet = (
  model: Context,
  facet: ChoiceFacet,
  value: Facet,
): Context => ({
  ...model,
  facets: { ...model.facets, [facet]: value },
});

const refreshFacets = (model: Context) =>
  Update.combine(
    model,
    ChoiceFacet.literals.map(
      (facet) => (model: Context) =>
        model.facets[facet].open
          ? requestChoices(model, facet, "", facet)
          : { model },
    ),
  );

const facetRefs = (model: Context, facet: ChoiceFacet) => {
  if (facet === "project") return model.filters.workspaceProjects ?? [];
  const workspaceId = initialWorkspaceId(model.soup);
  return [
    ...(model.filters.workspaceTags ?? []),
    ...(workspaceId
      ? model.filters.tagIds.map((id) => ({ workspaceId, id }))
      : []),
  ];
};

const setFacetFilter = (
  model: Context,
  facet: ChoiceFacet,
  value?: string,
  checked?: boolean,
) => {
  const filters = { ...model.filters };
  const choice = model.facets[facet].choices?.find(
    (row) => choiceKey(row) === value,
  );
  const previous = facetRefs(model, facet);
  const selected = previous.some((row) => choiceKey(row) === value);
  if (value && (selected === checked || (checked && !choice?.workspaceId)))
    return { model };
  const refs = !value
    ? []
    : checked && choice?.workspaceId
      ? [...previous, { workspaceId: choice.workspaceId, id: choice.id }]
      : previous.filter((ref) => choiceKey(ref) !== value);
  if (facet === "tag") {
    if (filters.workspaceIds === undefined) {
      filters.tagIds = refs.map(({ id }) => id);
    } else {
      filters.tagIds = [];
      if (refs.length) filters.workspaceTags = refs;
      else delete filters.workspaceTags;
    }
  } else if (refs.length) {
    filters.workspaceProjects = refs;
    // A project belongs to a workspace. Keep a legacy personal search in
    // that same workspace when it first adds a project filter.
    filters.workspaceIds ??= [refs[0]!.workspaceId];
  } else delete filters.workspaceProjects;
  if (refs.length && filters.type === "mail") {
    filters.type = "all";
    filters.types = ["mail"];
  }
  return runSearch({ ...model, filters });
};

const pickChoice = (
  model: Context,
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
  previous: Context,
  next: Context,
  active: boolean,
  force = false,
) => {
  if (!active) return { model: next };
  if (next.filters.workspaceIds === undefined)
    return force ? update(next, Message.Opened()) : refreshFacets(next);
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
    refreshFacets,
  ]);
};

const discardFacetResults = ({ facets }: Model): Model["facets"] => ({
  tag: { ...facets.tag, choices: null, request: null },
  project: { ...facets.project, choices: null, request: null },
});

const sameSelection = Schema.toEquivalence(Model.fields.activeWorkspaceIds);

export const selectWorkspaces = (
  model: Context,
  ids: readonly string[] | null,
  active: boolean,
): Update.Return<Context, Message> => {
  if (sameSelection(model.activeWorkspaceIds, ids)) return { model };
  if (model.viewWorkspaceId)
    return { model: { ...model, activeWorkspaceIds: ids } };
  const next: Context = {
    ...model,
    activeWorkspaceIds: ids,
    offset: 0,
    request: null,
    serverResponse: null,
    failed: false,
    tagsRequest: null,
    tagPicker,
    choicePicker: null,
    choiceRequest: null,
    choices: null,
    facets: discardFacetResults(model),
  };
  return active ? update(next, Message.Opened()) : { model: next };
};

const receiveWorkspaceSources = (
  model: Context,
  next: Context,
  active: boolean,
) => {
  const sources = next.soup.sources ?? [];
  const changed = new Set(
    (model.soup.sources ?? [])
      .filter(
        (previous) =>
          !sources.some((source) => sameItemSource(previous, source)),
      )
      .map(({ workspaceId }) => workspaceId),
  );
  return refreshWorkspaceQuery(
    model,
    {
      ...next,
      serverResponse: model.soup.sources
        ? withoutWorkspaceResults(model, changed)
        : null,
      request: null,
      choiceRequest: null,
      choices:
        model.choices?.filter(
          (row) => !row.workspaceId || !changed.has(row.workspaceId),
        ) ?? null,
      facets: changed.size ? discardFacetResults(model) : model.facets,
    },
    active,
    true,
  );
};

const withoutWorkspaceResults = (model: Context, ids: ReadonlySet<string>) => {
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

const receiveWorkspaceSync = (
  model: Context,
  next: Context,
  sync: Soup.Model["workspaceSync"][string],
  active: boolean,
) => {
  const { workspaceId } = sync.source;
  const previous = Soup.syncFor(model.soup, sync.source);
  if (sync.status === "access-lost" || sync.status === "checking-access") {
    const pruned = {
      ...next,
      serverResponse: withoutWorkspaceResults(model, new Set([workspaceId])),
      request: null,
      choiceRequest: null,
      choices:
        model.choices?.filter((row) => row.workspaceId !== workspaceId) ?? null,
      facets: discardFacetResults(model),
    };
    return refreshWorkspaceQuery(model, clampOffset(pruned), active, true);
  }
  return previous?.snapshot === sync.snapshot &&
    previous.status !== "checking-access"
    ? { model: next }
    : refreshWorkspaceQuery(model, next, active);
};

const receiveInitialIndex = (
  model: Context,
  next: Context,
  searchActive: boolean,
): Update.Return<Context, Message> => {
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

export const receiveSoup = (
  model: Context,
  soup: Soup.Model,
  searchActive: boolean,
  sync?: Soup.Model["workspaceSync"][string],
): Update.Return<Context, Message> => {
  if (model.soup === soup) return { model };
  const previous = Soup.snapshot(model.soup);
  const index = Soup.snapshot(soup);
  const initialTagsChanged =
    previous !== index &&
    (!previous ||
      !index ||
      previous.format !== index.format ||
      previous.version !== index.version ||
      previous.tagsComplete !== index.tagsComplete ||
      (index.source
        ? !sameItemSource(previous.source, index.source)
        : !!previous.source));
  const next = {
    ...model,
    soup,
    ...(initialTagsChanged ? { tags: null, tagsRequest: null } : {}),
  };
  if (model.soup.sources !== soup.sources)
    return receiveWorkspaceSources(model, next, searchActive);
  if (
    sync &&
    (soup.sources ||
      sync.status === "access-lost" ||
      sync.status === "checking-access")
  )
    return receiveWorkspaceSync(model, next, sync, searchActive);
  return initialTagsChanged
    ? receiveInitialIndex(model, next, searchActive)
    : { model: next };
};

export const update = (
  model: Context,
  message: Message,
): Update.Return<Context, Message> =>
  Message.match<Update.Return<Context, Message>>(message, {
    Opened: () =>
      Update.combine<Context, Message>(model, [
        (next) => (next.offset ? requestResults(next) : runSearch(next)),
        restoreFilters,
        refreshFacets,
      ]),
    Left: () => ({
      model: {
        ...model,
        collectionView: { ...model.collectionView, open: false },
        request: null,
        privateRelation: null,
        ...(model.privateRelation ? { serverResponse: null } : {}),
        tagsRequest: null,
        choiceRequest: null,
        choicePicker: null,
        typePickerOpen: false,
        tagPicker,
        facets: { tag: emptyFacet, project: emptyFacet },
      },
    }),
    ChangedLayoutWidth: ({ wide }) => ({
      model: { ...model, layout: { ...model.layout, wide } },
    }),
    ToggledSplitView: () => {
      if (!model.layout.wide) return { model };
      const split = !model.layout.split;
      return {
        model: { ...model, layout: { ...model.layout, split } },
        commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
      };
    },
    FinishedSavingSplitView: () => ({ model }),
    ReturnedToList: ({ selection }) => ({
      model,
      commands: [FocusResult({ selection })],
    }),
    FocusUpdated: () => ({ model }),
    Typed: ({ query }) =>
      runSearch({ ...model, filters: { ...model.filters, query } }, true),
    ChangedTypePicker: ({ open }) => ({
      model: { ...model, typePickerOpen: open },
    }),
    SelectedType: ({ type }) =>
      selectType({ ...model, typePickerOpen: false }, type),
    ChangedTypesSection: ({ open }) => ({
      model: { ...model, typesExpanded: open },
    }),
    ToggledSearchType: ({ type, checked }) => {
      const selected = selectedSearchTypes(model.filters);
      if (selected.includes(type) === checked) return { model };
      const next = toggleFilter(selected, type);
      const types = SearchFilterType.literals.filter((type) =>
        next.includes(type),
      );
      const filters = { ...model.filters, type: "all" as const };
      if (types.length) filters.types = types;
      else delete filters.types;
      const mailOnly = mailResultsOnly(filters);
      if (mailOnly) {
        delete filters.workspaceRelated;
        delete filters.relatedTo;
      }
      return runSearch({
        ...model,
        filters,
        ...(mailOnly !== mailResultsOnly(model.filters) && {
          privateRelation: null,
        }),
      });
    },
    SelectedRelation: ({ id, workspaceId }) => {
      const filters = { ...model.filters };
      if (id && mailResultsOnly(filters)) return { model };
      if (
        !id &&
        !filters.relatedTo &&
        !filters.workspaceRelated &&
        !model.privateRelation
      )
        return { model };
      if (filters.workspaceIds !== undefined) {
        const source = workspaceId ?? initialWorkspaceId(model.soup);
        if (id && !source) return { model };
        delete filters.relatedTo;
        if (id && source)
          filters.workspaceRelated = { id, workspaceId: source };
        else delete filters.workspaceRelated;
      } else {
        if (!model.privateRelation && (filters.relatedTo ?? null) === id)
          return { model };
        if (id) filters.relatedTo = id;
        else delete filters.relatedTo;
      }
      return runSearch({ ...model, filters, privateRelation: null });
    },
    SelectedPrivateRelation: ({ relation, replace }) => {
      const current = model.privateRelation;
      const filters = { ...model.filters };
      if (replace && relation) {
        delete filters.workspaceRelated;
        delete filters.relatedTo;
      }
      if (
        relation &&
        current &&
        sameItemReference(current.reference, relation.reference)
      )
        return requestResults({
          ...model,
          filters,
          privateRelation: { ...relation, key: current.key },
          serverResponse: null,
        });
      return runSearch({
        ...model,
        filters,
        privateRelation: relation && { ...relation, key: crypto.randomUUID() },
      });
    },
    RefreshedResults: () => requestResults({ ...model, serverResponse: null }),
    RequestedMore: ({ query, offset }) => requestMore(model, query, offset),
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
    ChangedFacet: ({ facet, open }) =>
      open
        ? requestChoices(model, facet, "", facet)
        : { model: withFacet(model, facet, emptyFacet) },
    RetriedFacet: ({ facet }) => requestChoices(model, facet, "", facet),
    ToggledFacetChoice: ({ facet, value, checked }) =>
      setFacetFilter(model, facet, value, checked),
    ClearedFacet: ({ facet }) => setFacetFilter(model, facet),
    LoadedChoices: ({ request, choices }) => {
      const facet = ChoiceFacet.literals.find(
        (facet) => model.facets[facet].request === request,
      );
      return facet
        ? {
            model: withFacet(model, facet, {
              ...model.facets[facet],
              request: null,
              choices,
            }),
          }
        : request === model.choiceRequest
          ? { model: { ...model, choices, choiceRequest: null } }
          : { model };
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
    RetriedSearch: () => {
      const result = requestResults(model);
      return {
        ...result,
        commands: [
          ...(result.commands ?? []),
          ...(model.soup.sources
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
    Loaded: ({ request, response, appendOffset }) => {
      if (request !== model.request) return { model };
      if (model.privateRelation)
        return {
          model: {
            ...model,
            request: null,
            serverResponse: response,
            failed: response === null,
          },
        };
      if (appendOffset !== undefined) {
        if (!response || !model.serverResponse)
          return { model: { ...model, request: null, failed: true } };
        return {
          model: clampOffset({
            ...model,
            request: null,
            offset: appendOffset,
            serverResponse: appendWorkspaceResults(
              model.serverResponse,
              response,
            ),
          }),
        };
      }
      if (
        !model.soup.sources &&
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
        workspaceCatalog: model.soup.sources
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
      // A workspace refresh already contains all earlier pages.
      if (model.soup.sources && model.filters.workspaceIds !== undefined)
        return { model: clampOffset(next) };
      return refillRemoteResults(next);
    },
    LoadedTags: ({ request, tags }) => {
      if (request !== model.tagsRequest) return { model };
      const next = { ...model, tagsRequest: null, tags };
      // Failed loads and incomplete snapshots cannot confirm tag deletions.
      const reconciled = reconcileTags(
        next,
        Soup.snapshot(model.soup) ? null : tags,
      );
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
    ...(filters.types ? { types: filters.types } : {}),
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
  model: Context,
  saved: SearchView,
  workspaceId?: string,
): Update.Return<Context, Message> =>
  update(
    {
      ...init(model.accountId, undefined, false, model.layout),
      mailAvailable: model.mailAvailable,
      soup: model.soup,
      workspaceCatalog: model.workspaceCatalog,
      activeWorkspaceIds: model.activeWorkspaceIds,
      viewWorkspaceId: workspaceId ?? null,
      filters:
        saved.query.type === "mail"
          ? { ...saved.query, ...mailFilters(saved.query.query) }
          : saved.query,
      collectionView: CollectionView.fromDefinition(saved, searchColumns),
    },
    Message.Opened(),
  );

export const forgetWorkspaceView = (model: Model): Model => ({
  ...model,
  viewWorkspaceId: null,
  filters: { query: "", type: "all", tagIds: [], workspaceIds: [] },
  privateRelation: null,
  collectionView: CollectionView.initial,
  serverResponse: null,
  request: null,
  choicePicker: null,
  choiceRequest: null,
  choices: null,
  offset: 0,
});

const types = [
  { value: "all", label: "All", choice: true },
  ...itemKinds.map((kind) => ({
    value: itemCatalog[kind].search,
    label: itemCatalog[kind].plural,
    choice: itemCatalog[kind].searchChoice,
  })),
  { value: "mail", label: "Mail", choice: true },
] as const;

export const filterSections = <ParentMessage>(
  model: Context,
  canReadMail: boolean,
  surface: "sidebar" | "sheet",
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const catalog = visibleWorkspaces(model);
  const selected = selectedSearchTypes(model.filters);
  const rows = <Value extends string>(
    id: string,
    options: readonly { value: Value; label: string }[],
    checkedValues: readonly Value[],
    toggle: (value: Value, checked: boolean) => Message,
  ) =>
    h.ul(
      [h.Class(sidebarClassNames.list)],
      options.map(({ value, label }) =>
        h.li(
          [h.Key(value)],
          [
            checkbox(
              {
                id: `${id}-${value}`,
                label,
                checked: checkedValues.includes(value),
                trailing: true,
                onToggle: (checked) => toParent(toggle(value, checked)),
              },
              h,
            ),
          ],
        ),
      ),
    );

  return [
    sidebarDisclosure(
      {
        id: `search-${surface}-types`,
        label: "Type",
        open: model.typesExpanded,
        onToggle: (open) => toParent(Message.ChangedTypesSection({ open })),
        content: model.typesExpanded
          ? rows(
              `search-${surface}-type`,
              types.flatMap(({ value, choice, label }) =>
                value !== "all" &&
                ((choice &&
                  (value !== "mail" ||
                    (canReadMail && !model.filters.workspaceIds?.length))) ||
                  selected.includes(value))
                  ? [{ value, label }]
                  : [],
              ),
              selected,
              (value, checked) =>
                Message.ToggledSearchType({ type: value, checked }),
            )
          : h.empty,
      },
      h,
    ),
    ...ChoiceFacet.literals.map((facet) => {
      const { open, choices, request } = model.facets[facet];
      const label = facet === "tag" ? "Tags" : "Projects";
      const id = `search-${surface}-${facet}`;
      const options = (choices ?? []).map((row) => ({
        value: choiceKey(row),
        label:
          catalog.length > 1
            ? `${row.title} · ${workspaceLabel(row, catalog)}`
            : row.title,
      }));
      const selected = facetRefs(model, facet).map(choiceKey);
      const missingSelection = selected.some(
        (value) => !options.some((option) => option.value === value),
      );
      return sidebarDisclosure(
        {
          id,
          label,
          open,
          onToggle: (open) => toParent(Message.ChangedFacet({ facet, open })),
          content: open
            ? h.div(
                [h.Class("search-facet")],
                [
                  rows(id, options, selected, (value, checked) =>
                    Message.ToggledFacetChoice({ facet, value, checked }),
                  ),
                  request && !options.length
                    ? h.p([h.Role("status")], ["Loading…"])
                    : choices === null
                      ? h.p(
                          [h.Role("status")],
                          [
                            `Could not load ${label.toLowerCase()}.`,
                            retryButton(
                              toParent(Message.RetriedFacet({ facet })),
                              h,
                            ),
                          ],
                        )
                      : !options.length
                        ? h.p(
                            [h.Role("status")],
                            [`No ${label.toLowerCase()} yet.`],
                          )
                        : h.empty,
                  missingSelection
                    ? button(
                        {
                          size: "sm",
                          variant: "ghost",
                          children: [`Clear ${label.toLowerCase()}`],
                          onClick: toParent(Message.ClearedFacet({ facet })),
                        },
                        h,
                      )
                    : h.empty,
                ],
              )
            : h.empty,
        },
        h,
      );
    }),
  ];
};

const typeFilter = <ParentMessage>(
  model: Context,
  collection: CollectionType | undefined,
  canReadMail: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  if (collection && collection !== "tasks") return h.empty;
  const items =
    collection === "tasks"
      ? types.filter(({ value }) => value === "tasks" || value === "projects")
      : canReadMail && !model.viewWorkspaceId
        ? types
        : types.filter(({ value }) => value !== "mail");
  const selected =
    items.find(({ value }) => value === model.filters.type) ?? types[0];
  return combobox(
    {
      id: "search-type",
      label: "Type",
      triggerLabel: `Type: ${selected.label}`,
      triggerText: selected.label,
      triggerIconPaths: [],
      searchLabel: "Search types",
      open: model.typePickerOpen,
      disabled: false,
      selected: selected.value,
      emptyMessage: "No matching types.",
      feedback: null,
      // Existing saved searches can still display their original type.
      items: items.filter(({ choice }) => choice),
      onOpenChange: (open) => toParent(Message.ChangedTypePicker({ open })),
      onPick: (value) =>
        toParent(
          Message.SelectedType({
            type: Schema.decodeUnknownSync(SearchType)(value),
          }),
        ),
    },
    h,
  );
};

const labels = { ...itemLabels, mail: "Mail" };
const resultKinds = new Intl.ListFormat("en");
type ResultList = {
  title: string;
  listHref: string;
  selection: SearchSelection | null;
};

export const resultSelection = (
  row: SearchResult,
  initialWorkspaceId?: string,
): SearchSelection | null => {
  if (row.kind === "mail") return { mailboxId: row.mailboxId, id: row.id };
  const workspaceId = row.workspaceId ?? initialWorkspaceId;
  return workspaceId ? { workspaceId, id: row.id } : null;
};

const resultDate = <Message>(
  row: SearchResult,
  now: number,
  h: HtmlBuilder<Message>,
) =>
  (row.kind === "tag" || row.kind === "contact") && row.timestamp === 0
    ? undefined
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
export const workspaceCatalogFor = ({ soup, workspaceCatalog }: Context) =>
  soup.sources?.map((source) => ({
    id: source.workspaceId,
    initial: source.initial,
    name:
      source.name ??
      workspaceCatalog.find(({ id }) => id === source.workspaceId)?.name ??
      (source.initial ? "Personal" : source.workspaceId),
  })) ?? workspaceCatalog;

const visibleWorkspaces = (model: Context) => {
  const { activeWorkspaceIds, viewWorkspaceId, filters, soup } = model;
  const available =
    soup.sources &&
    new Set(Soup.selectableSources(soup).map(({ workspaceId }) => workspaceId));
  const workspaceCatalog = workspaceCatalogFor(model);
  return workspaceCatalog.filter(
    ({ id, initial }) =>
      (!available || available.has(id)) &&
      (viewWorkspaceId
        ? id === viewWorkspaceId
        : includesWorkspace(activeWorkspaceIds, id)) &&
      (filters.workspaceIds === undefined
        ? initial
        : !filters.workspaceIds.length || filters.workspaceIds.includes(id)),
  );
};

export const relationWorkspaces = (model: Context) => {
  if (mailResultsOnly(model.filters)) return [];
  // Older personal views can open before the workspace inventory is ready.
  if (
    !model.soup.sources &&
    Soup.snapshot(model.soup) &&
    initialActive(model) &&
    !model.filters.workspaceIds?.length &&
    !model.viewWorkspaceId
  )
    return [
      {
        id: initialWorkspaceId(model.soup) ?? "initial",
        initial: true,
        name: "Personal",
        index: Soup.snapshot(model.soup),
      },
    ];
  const choices =
    model.choicePicker === "related" && model.choices
      ? Map.groupBy(model.choices, (row) => row.workspaceId)
      : null;
  return visibleWorkspaces(model).map((workspace) => {
    const source = model.soup.sources?.find(
      ({ workspaceId }) => workspaceId === workspace.id,
    );
    const readable = source && Soup.readable(model.soup, source);
    const index = source ? Soup.snapshot(model.soup, source) : null;
    return {
      ...workspace,
      index,
      ...(readable && choices && { choices: choices.get(workspace.id) ?? [] }),
    };
  });
};

const resultCollection = <ParentMessage>(
  rows: readonly SearchResult[],
  response: typeof SearchResponse.Type | null,
  model: Context,
  catalog: readonly SearchWorkspace[],
  { title, listHref, selection }: ResultList,
  h: HtmlBuilder<ParentMessage>,
) => {
  const view = model.collectionView;
  const initialId = initialWorkspaceId(model.soup);
  const selected = selection && searchSelectionHash(selection);
  const link = (row: SearchResult) => {
    const ref = resultSelection(row, initialId);
    const hash = ref && searchSelectionHash(ref);
    const item =
      row.kind === "mail"
        ? {
            title: row.title,
            media: outlineIcon(h, mailIconPaths),
            href: listHref,
          }
        : itemLink(row, h);
    return {
      ...item,
      href: hash ? listHref + hash : item.href,
      attributes: hash && hash === selected ? [h.AriaCurrent("page")] : [],
    };
  };
  const aggregate = catalog.length > 1;
  const groupCounts = new Map(
    response?.groups?.map(({ workspaceId, count }) => [workspaceId, count]),
  );
  const common = {
    rows,
    key: searchResultKey,
    groupBy:
      aggregate && view.groupByWorkspace
        ? (row: SearchResult) => {
            const id = row.kind === "mail" ? null : (row.workspaceId ?? null);
            const count = groupCounts.get(id);
            return {
              key: id ?? "mail",
              label: `${workspaceLabel(row, catalog)}${count === undefined ? "" : ` (${count})`}`,
            };
          }
        : view.grouped
          ? ({ kind }: SearchResult) => ({
              key: kind,
              label: kind === "mail" ? "Mail" : itemCatalog[kind].plural,
            })
          : undefined,
  };
  const now = Date.now();
  if (view.layout === "list")
    return collection(
      {
        ...common,
        layout: "list",
        row: (row) => {
          const { attributes, ...result } = link(row);
          const description =
            aggregate && !view.groupByWorkspace && row.kind !== "mail"
              ? h.span([], [workspaceLabel(row, catalog)])
              : view.grouped && !aggregate
                ? resultDate(row, now, h)
                : undefined;
          return {
            ...result,
            linkAttributes: [
              ...attributes,
              h.AriaDescription(labels[row.kind]),
            ],
            ...(description ? { description } : {}),
          };
        },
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
          cell: (row) => collectionLink(link(row), h),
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
                  ? h.span([], [workspaceLabel(row, catalog)])
                  : (resultDate(row, now, h) ?? h.empty),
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
  model: Context,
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
  model: Context,
  catalog: readonly SearchWorkspace[],
  list: ResultList,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const response = responseFor(model);
  const results = resultsFor(model, response);
  const query = queryKey(model);
  const offset = response?.unavailable ? null : response?.nextOffset;
  const hasMore =
    offset != null && (!model.request || model.serverResponse !== null);
  const stale = catalog.filter(
    ({ id }) => model.soup.workspaceSync[id]?.status === "unavailable",
  );
  const syncing = catalog.filter(
    ({ id }) => model.soup.workspaceSync[id]?.status === "syncing",
  );
  const remaining = remoteKinds(model);
  const mailOnly = !searchKinds(model.filters.type, model.filters.types).length;
  const failure =
    !model.privateRelation && stale.length && model.filters.type !== "mail"
      ? `Sync unavailable for ${stale.map(({ name }) => name).join(", ")}.`
      : response?.unavailable
        ? "A workspace used by these filters is unavailable."
        : response?.mailUnavailable
          ? "Mail results are unavailable."
          : model.failed && !hasMore
            ? model.privateRelation
              ? "Related results are unavailable."
              : `${resultKinds.format(remaining.map((kind) => labels[kind])) || "Search"} results are unavailable.`
            : null;
  const status = restoringTags(model)
    ? "Loading tags…"
    : !model.privateRelation && !requested(model.filters)
      ? mailOnly
        ? "Enter a search term."
        : "Enter a search term, select tags, or choose a related item."
      : model.request && !hasMore
        ? "Searching…"
        : !results.length &&
            !failure &&
            !response?.indexIncomplete &&
            !response?.mailIncomplete &&
            (response || !remaining.length)
          ? !catalog.length &&
            model.soup.sources &&
            model.filters.type !== "mail"
            ? "No results in the selected workspaces."
            : model.filters.relatedTo ||
                model.filters.workspaceRelated ||
                model.privateRelation
              ? "No matching related items."
              : "No results found."
          : null;
  return h.div(
    [h.Key(query), h.Class("workspace-results")],
    [
      h.div(
        [h.Class("search-feedback")],
        [
          model.privateRelation
            ? h.p([], ["Clear “Related to” to save this view."])
            : h.empty,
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
      resultCollection(results, response, model, catalog, list, h),
      !hasMore
        ? h.empty
        : model.failed || model.request
          ? h.div(
              [h.Class("search-feedback")],
              [
                model.failed
                  ? h.p(
                      [h.Role("alert")],
                      [
                        "Could not load more results.",
                        retryButton(
                          toParent(Message.RequestedMore({ query, offset })),
                          h,
                        ),
                      ],
                    )
                  : h.p(
                      [h.Role("status")],
                      [spinnerIcon(h, 16), "Loading more results…"],
                    ),
              ],
            )
          : h.div(
              [
                h.Key(`search-end-${offset}`),
                h.Class("search-list-end"),
                h.AriaHidden(true),
                h.OnMount(
                  mapMessage(ObserveResultsEnd({ query, offset }), toParent),
                ),
              ],
              [],
            ),
    ],
  );
};

export const workspaceChoiceOptions = (
  picker: typeof WorkspacePicker.Type,
  choices: readonly ItemSearchResult[],
  catalog: readonly SearchWorkspace[],
) => {
  if (picker === "tag")
    return {
      groups: [],
      items: choices.map((row) => ({
        value: choiceKey(row),
        label:
          catalog.length > 1
            ? `${row.title} · ${workspaceLabel(row, catalog)}`
            : row.title,
      })),
    };

  // Combobox sections are runs of adjacent options. Keep the title order
  // within each workspace and count only workspaces with matching choices.
  const workspaces = Map.groupBy(choices, (row) => row.workspaceId);
  const groups: { id: string; label: string }[] = [];
  const items = Array.from(workspaces, ([id, rows]) => {
    const group = workspaces.size > 1 ? id : undefined;
    if (group)
      groups.push({ id: group, label: workspaceLabel(rows[0]!, catalog) });
    return rows.map((row) => ({
      value: choiceKey(row),
      label: row.title,
      ...(group ? { group } : {}),
    }));
  }).flat();
  return { groups, items };
};

const scopedChoiceFilter = <ParentMessage>(
  model: Context,
  catalog: readonly SearchWorkspace[],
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
    picker === "tag" ? "Tags" : picker === "project" ? "Projects" : "Related";
  const trigger = selected.length
    ? `${label}: ${selected.length} selected`
    : label;
  const open = model.choicePicker === picker;
  const { groups, items } = workspaceChoiceOptions(
    picker,
    open ? (model.choices ?? []) : [],
    catalog,
  );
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
      groups,
      items: [
        ...items,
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

export const view = <ParentMessage>(
  model: Context,
  canReadMail: boolean,
  savedViews: {
    controls: readonly Html[];
    navigation?: readonly Html[];
    sidebar?: Html;
    sheet?: Html;
    dialog?: Html;
  },
  relationFilter: Html,
  privateRelationFilter: Html | null,
  options: ResultList & {
    type?: CollectionType;
    screenSwitcher: ScreenSwitcherSlot;
    pane?: { title: string; detail: Html };
    editor?: (navigation: () => readonly Html[]) => Html;
    backToDetail?: ParentMessage;
  },
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const split = isWorkspaceSplit(model.layout);
  const catalog = visibleWorkspaces(model);
  const showWorkspace = catalog.length > 1;
  const selected = options.selection !== null;
  const layoutButton = workspaceLayoutButton(
    model.layout,
    toParent(Message.ToggledSplitView()),
    h,
  );
  const navigation = () => [
    options.backToDetail
      ? button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Back to previous result",
            onClick: options.backToDetail,
            children: [backIcon(h)],
          },
          h,
        )
      : screenHeaderBack(
          {
            href: options.listHref,
            label: "Back to results",
            attributes: split
              ? []
              : [h.OnMount(mapMessage(FocusSearchElement(), toParent))],
          },
          h,
        ),
    ...(!split ? (savedViews.navigation ?? []) : []),
  ];
  const detailHeader = (pane?: "detail") => {
    // Editors render their own header. Keep both header positions stable so
    // changing the selection or layout doesn't move the scrolling list.
    if (options.editor || (pane && !split))
      return screenHeader({ pane, attributes: [h.Hidden(true)] }, h);
    return screenHeader(
      {
        ...(pane
          ? { pane }
          : {
              screenSwitcher: options.screenSwitcher,
              endControls: [layoutButton],
            }),
        title: options.pane?.title,
        navigation: selected ? navigation() : undefined,
      },
      h,
    );
  };
  const editor = options.editor?.(() => [
    ...navigation(),
    ...(!split ? [options.screenSwitcher("compact"), layoutButton] : []),
  ]);
  const scoped =
    model.filters.workspaceIds !== undefined && model.filters.type !== "mail";
  const relationshipControls =
    privateRelationFilter === null
      ? [relationFilter]
      : [
          scoped
            ? scopedChoiceFilter(model, catalog, "related", toParent, h)
            : initialActive(model) && model.filters.type !== "mail"
              ? relationFilter
              : h.empty,
          privateRelationFilter,
        ];
  const listHeader = () =>
    screenHeader(
      {
        title: options.title,
        screenSwitcher: options.screenSwitcher,
        navigation: savedViews.navigation,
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
                  : model.filters.relatedTo ||
                      model.filters.workspaceRelated ||
                      model.privateRelation
                    ? "Search related items"
                    : "Search workspace",
              ),
              h.Autocomplete("off"),
              h.Maxlength(searchQueryLimit),
              h.Value(model.filters.query),
              h.OnInput((query) => toParent(Message.Typed({ query }))),
              ...(options.type
                ? []
                : [h.OnMount(mapMessage(FocusSearchElement(), toParent))]),
            ],
            h,
          ),
          layoutButton,
        ],
        viewControls: [
          ...(!savedViews.sidebar
            ? [typeFilter(model, options.type, canReadMail, toParent, h)]
            : []),
          ...(!savedViews.sidebar && showTags(model)
            ? scoped
              ? [scopedChoiceFilter(model, catalog, "tag", toParent, h)]
              : initialActive(model)
                ? [tagsFilter(model, toParent, h)]
                : []
            : []),
          ...(!savedViews.sidebar &&
          scoped &&
          (model.filters.type === "all" || model.filters.type === "tasks")
            ? [scopedChoiceFilter(model, catalog, "project", toParent, h)]
            : []),
          ...relationshipControls,
          CollectionView.control(
            {
              id: "search-view",
              model: model.collectionView,
              toParent: (message) =>
                toParent(Message.GotCollectionView({ message })),
              groupLabel: "Group by type",
              columns: optionalColumns(
                model.collectionView.grouped,
                showWorkspace,
              ),
              workspaceGrouping: showWorkspace,
              sorts: [
                { value: "default", label: "Newest first" },
                { value: "title", label: "Title" },
                ...(showWorkspace
                  ? [
                      {
                        value: "workspace" as const,
                        label: "Workspace",
                      },
                    ]
                  : []),
              ],
            },
            h,
          ),
          ...savedViews.controls,
        ],
      },
      h,
    );
  return workspace(
    {
      className: editor ? "search-workspace search-editor" : "search-workspace",
      attributes: [
        h.Key("search-workspace"),
        h.OnMount(mapMessage(WatchWorkspaceWidth(), toParent)),
      ],
      layout: split ? "split" : "stacked",
      hasSelection: selected,
      sidebar: savedViews.sidebar
        ? { switcher: options.screenSwitcher, content: savedViews.sidebar }
        : undefined,
      sheet: savedViews.sheet,
      dialog: savedViews.dialog,
      header: selected && !split ? detailHeader() : listHeader(),
      detailHeader: detailHeader("detail"),
      list: h.div(
        [h.Key("search-list"), h.Class("workspace-list")],
        [searchResults(model, catalog, options, toParent, h)],
      ),
      detail:
        editor ??
        options.pane?.detail ??
        (split || selected
          ? h.div(
              [h.Class("workspace-detail")],
              [
                selected
                  ? "This result is unavailable."
                  : "Select a result to see its details.",
              ],
            )
          : undefined),
    },
    h,
  );
};
