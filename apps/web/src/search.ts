import {
  alert,
  button,
  filesIconPaths,
  input,
  item,
  itemGroup,
  mailIconPaths,
  MultiCombobox,
  nativeSelect,
  outlineIcon,
  Popover,
  spinnerIcon,
  taskIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Mount, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { mapMessage } from "foldkit/mount";
import { FileIndex, filePath } from "./files-contract.ts";
import { filesAccountHeader } from "./files-sync-contract.ts";
import { mailMessageLink } from "./inbox-contract.ts";
import { Tag, tagNameKey, tagsApi } from "./items-contract.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import {
  rankSearchResults,
  searchApi,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  searchFileIndex,
  SearchFilters,
  searchLimit,
  searchQueryLimit,
  SearchResponse,
  searchTaskSnapshot,
  SearchType,
  type SearchResult,
} from "./search-contract.ts";
import { taskPath, TaskSnapshot } from "./tasks-contract.ts";
import { toggleFilter } from "./tasks-filters.ts";
import { screenHeader, workspace } from "./workspace.ts";

const tagPopover = Popover.init({ id: "search-tags" });
const tagPicker = MultiCombobox.init("search-tag-options");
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
  filesIndex: Schema.NullOr(FileIndex),
  taskSnapshot: Schema.NullOr(TaskSnapshot),
  filters: SearchFilters,
  savedTagIds: SearchFilters.fields.tagIds,
  serverResponse: Schema.NullOr(SearchResponse),
  request: RequestId,
  failed: Schema.Boolean,
  tags: Schema.NullOr(TagCatalog),
  tagsRequest: RequestId,
  tagPopover: Popover.Model,
  tagPicker: MultiCombobox.Model,
});
type Model = typeof Model.Type;

export const init = (accountId = "", saved?: typeof MailReturn.Type): Model => {
  const resume = accountId && saved?.accountId === accountId ? saved : null;
  return {
    accountId,
    // Until mailbox access is known, HTTP can check it for a cold search.
    mailAvailable: true,
    filesIndex: null,
    taskSnapshot: null,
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
    tagPopover,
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
  ClearedTags: {},
  RetriedSearch: {},
  RequestedTags: {},
  Debounced: { request: Schema.String },
  Loaded: {
    request: Schema.String,
    response: Schema.NullOr(SearchResponse),
  },
  LoadedTags: { request: Schema.String, tags: Schema.NullOr(TagCatalog) },
  SessionExpired: { request: Schema.String },
  GotTagPopover: { message: Popover.Message },
  GotTagPicker: { message: MultiCombobox.Message },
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
    excludeFiles: Schema.Boolean,
    excludeTasks: Schema.Boolean,
  },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, accountId, filters, excludeFiles, excludeTasks }) =>
    Effect.tryPromise(async (signal) => {
      const params = new URLSearchParams({
        q: filters.query,
        type: filters.type,
      });
      if (excludeFiles) params.set(searchExcludeFilesParam, "1");
      if (excludeTasks) params.set(searchExcludeTasksParam, "1");
      if (filters.type !== "mail")
        for (const id of filters.tagIds) params.append("tag", id);
      const response = await fetch(`${searchApi}?${params}`, {
        signal,
        cache: "no-store",
        headers: { [filesAccountHeader]: accountId },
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
        headers: { [filesAccountHeader]: accountId },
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

const requested = ({ query, tagIds }: SearchFilters) =>
  Boolean(query.trim() || tagIds.length);

const restoringTags = (model: Model) =>
  model.filters.type !== "mail" && model.savedTagIds.length > 0;

const localFileIndex = (model: Model) =>
  model.filters.type === "all" || model.filters.type === "files"
    ? model.filesIndex
    : null;

const localTaskSnapshot = (model: Model) =>
  model.filters.type === "all" || model.filters.type === "tasks"
    ? model.taskSnapshot
    : null;

const localTags = (model: Model) =>
  localFileIndex(model)?.tags ?? localTaskSnapshot(model)?.tags ?? null;

const remoteKinds = (model: Model): SearchResult["kind"][] => {
  const { type, tagIds } = model.filters;
  const kinds: SearchResult["kind"][] = [];
  if ((type === "all" || type === "files") && !model.filesIndex)
    kinds.push("file");
  if ((type === "all" || type === "tasks") && !model.taskSnapshot)
    kinds.push("task");
  if (
    model.mailAvailable &&
    (type === "mail" || (type === "all" && !tagIds.length))
  )
    kinds.push("mail");
  return kinds;
};

export const resultsFor = (model: Model) => {
  if (restoringTags(model)) return [];
  const { filters } = model;
  const index = localFileIndex(model);
  const snapshot = localTaskSnapshot(model);
  const remote = model.serverResponse?.results ?? [];
  const files = index
    ? searchFileIndex(index, filters).results
    : remote.filter(({ kind }) => kind === "file");
  const tasks = snapshot
    ? searchTaskSnapshot(snapshot, filters).results
    : remote.filter(({ kind }) => kind === "task");
  return rankSearchResults([
    ...files,
    ...tasks,
    ...remote.filter(({ kind }) => kind === "mail"),
  ]);
};

const availableTags = (filters: SearchFilters, tags: readonly Tag[]) => {
  const available = new Set(tags.map(({ id }) => id));
  const tagIds = filters.tagIds.filter((id) => available.has(id));
  return tagIds.length === filters.tagIds.length
    ? filters
    : { ...filters, tagIds };
};

const loadResults = (model: Model, request: string) =>
  Load({
    request,
    filters: model.filters,
    accountId: model.accountId,
    excludeFiles: model.filters.type === "all" && model.filesIndex !== null,
    excludeTasks: model.filters.type === "all" && model.taskSnapshot !== null,
  });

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

const runSearch = (model: Model, debounce = false) => {
  const tags = restoringTags(model) ? null : localTags(model);
  return requestResults(
    {
      ...model,
      filters: tags ? availableTags(model.filters, tags) : model.filters,
      tagsRequest: tags ? null : model.tagsRequest,
      serverResponse: null,
    },
    debounce,
  );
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

const reconcileIndex = (model: Model): Update.Return<Model, Message> => {
  if (restoringTags(model)) return { model };
  const tags = localTags(model);
  if (!tags) return { model };
  const filters = availableTags(model.filters, tags);
  const next = { ...model, filters, tagsRequest: null };
  return filters !== model.filters || !remoteKinds(next).length
    ? runSearch(next)
    : refillRemoteResults(next);
};

const requestTags = (model: Model) => {
  if (
    model.filters.type === "mail" ||
    (restoringTags(model) ? model.tagsRequest !== null : localTags(model))
  )
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, tagsRequest: request },
    commands: [LoadTags({ request, accountId: model.accountId })],
  };
};

const selectType = (
  model: Model,
  type: SearchFilters["type"],
): Update.Return<Model, Message> => {
  if (type === model.filters.type) return { model };
  if (type === "mail")
    return runSearch({
      ...model,
      filters: { ...model.filters, type, tagIds: [] },
      savedTagIds: model.savedTagIds.length
        ? model.savedTagIds
        : model.filters.tagIds,
      tagsRequest: null,
      tagPopover,
      tagPicker,
    });
  const next: Model = { ...model, filters: { ...model.filters, type } };
  return Update.combine(next, [
    (next) => runSearch(next, type === "files"),
    (next) =>
      restoringTags(next) || next.tagsRequest || next.tags === null
        ? requestTags(next)
        : { model: next },
  ]);
};

export const receiveTaskSnapshot = (
  model: Model,
  snapshot: typeof TaskSnapshot.Type,
  searchActive: boolean,
): Update.Return<Model, Message> => {
  if (model.taskSnapshot && model.taskSnapshot.version >= snapshot.version)
    return { model };
  const next = { ...model, taskSnapshot: snapshot };
  return searchActive ? reconcileIndex(next) : { model: next };
};

export const receiveFileIndex = (
  model: Model,
  index: typeof FileIndex.Type,
  searchActive: boolean,
): Update.Return<Model, Message> => {
  if (model.filesIndex && model.filesIndex.version >= index.version)
    return { model };
  const next = { ...model, filesIndex: index };
  return searchActive ? reconcileIndex(next) : { model: next };
};

const foldPopover = Update.foldChild({
  update: Popover.update,
  read: (model: Model) =>
    model.filters.type === "mail"
      ? Option.none()
      : Option.some(model.tagPopover),
  write: (model, tagPopover) => ({ ...model, tagPopover }),
  toParentMessage: (message) => Message.GotTagPopover({ message }),
  foldOutMessage: (out) => (model) => ({
    model: out._tag === "Closed" ? { ...model, tagPicker } : model,
  }),
});

const foldTagPicker = Update.foldChild({
  update: MultiCombobox.update,
  read: (model: Model) =>
    model.tagPopover.isOpen && !restoringTags(model)
      ? Option.some(model.tagPicker)
      : Option.none(),
  write: (model, tagPicker) => ({ ...model, tagPicker }),
  toParentMessage: (message) => Message.GotTagPicker({ message }),
  foldOutMessage: (out) => (model) =>
    out._tag === "Selected"
      ? runSearch({
          ...model,
          filters: {
            ...model.filters,
            tagIds: toggleFilter(model.filters.tagIds, out.value),
          },
        })
      : { model },
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    Opened: () =>
      Update.combine(model, [(next) => runSearch(next), requestTags]),
    Left: () => ({
      model: {
        ...model,
        request: null,
        tagsRequest: null,
        tagPopover,
        tagPicker,
      },
    }),
    FocusedInput: () => ({ model }),
    Typed: ({ query }) =>
      runSearch({ ...model, filters: { ...model.filters, query } }, true),
    SelectedType: ({ type }) => selectType(model, type),
    ClearedTags: () =>
      runSearch({ ...model, filters: { ...model.filters, tagIds: [] } }),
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
        serverResponse: response ?? model.serverResponse,
        failed: response === null,
      };
      return refillRemoteResults(next);
    },
    LoadedTags: ({ request, tags }) => {
      if (request !== model.tagsRequest) return { model };
      const next = { ...model, tagsRequest: null, tags };
      if (restoringTags(model)) {
        const filters = availableTags(
          { ...model.filters, tagIds: model.savedTagIds },
          tags ?? [],
        );
        return requestResults(
          { ...next, filters, savedTagIds: [] },
          filters.type === "files",
        );
      }
      if (!tags || !model.filters.tagIds.length) return { model: next };
      const filters = availableTags(model.filters, tags);
      return filters === model.filters
        ? { model: next }
        : runSearch({ ...next, filters });
    },
    SessionExpired: () => ({ model }),
    GotTagPopover: ({ message }) => foldPopover(model, message),
    GotTagPicker: ({ message }) => foldTagPicker(model, message),
  });

const types = [
  { value: "all", label: "All" },
  { value: "files", label: "Files" },
  { value: "tasks", label: "Tasks" },
  { value: "mail", label: "Mail" },
] as const;

const icons = {
  file: filesIconPaths,
  task: taskIconPaths,
  mail: mailIconPaths,
};
const labels = { file: "File", task: "Task", mail: "Mail" };
const resultKinds = new Intl.ListFormat("en");
const resultLink = (result: SearchResult) => {
  switch (result.kind) {
    case "file":
      return { href: filePath(result.id), key: `file-${result.id}` };
    case "task":
      return { href: taskPath(result.id), key: `task-${result.id}` };
    case "mail":
      return {
        href: mailboxUrl(mailMessageLink(result.id), result.mailboxId),
        key: `mail-${result.mailboxId}-${result.id}`,
      };
  }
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
  const tagQuery = tagNameKey(model.tagPicker.inputValue);
  const label = tagIds.length ? `Tags: ${tagIds.length} selected` : "Tags: Any";
  const failed = tags === null && model.tagsRequest === null;
  return Popover.view(
    {
      model: model.tagPopover,
      label: "Tags",
      triggerLabel: label,
      trigger: h.span([], [label]),
      triggerButton: { variant: "ghost", size: "sm" },
      portal: true,
      focusSelector: `#${MultiCombobox.inputId(tagPicker.id)}`,
      content: model.tagPopover.isOpen
        ? h.div(
            [h.Class("search-tag-options")],
            [
              MultiCombobox.view(
                {
                  model: model.tagPicker,
                  label: "Search tags",
                  placeholder: "Search tags…",
                  emptyMessage:
                    tags === null
                      ? model.tagsRequest
                        ? "Loading tags…"
                        : ""
                      : tagQuery
                        ? "No matching tags."
                        : "No tags yet.",
                  selectedValues: tagIds,
                  items: (tags ?? []).filter(({ name }) =>
                    tagNameKey(name).includes(tagQuery),
                  ),
                  toParentMessage: (message) =>
                    toParent(Message.GotTagPicker({ message })),
                },
                h,
              ),
              failed
                ? alert(
                    {
                      message: "Could not load tags.",
                      severity: "error",
                      announcement: "alert",
                      action: retryButton(toParent(Message.RequestedTags()), h),
                    },
                    h,
                  )
                : h.empty,
              tagIds.length
                ? button(
                    {
                      variant: "ghost",
                      size: "sm",
                      onClick: toParent(Message.ClearedTags()),
                      children: ["Clear tags"],
                    },
                    h,
                  )
                : h.empty,
            ],
          )
        : h.empty,
      toParentMessage: (message) =>
        toParent(Message.GotTagPopover({ message })),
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
        : "Enter a search term or select tags."
      : model.request
        ? "Searching…"
        : !results.length &&
            !model.failed &&
            (model.serverResponse || !remaining.length)
          ? "No results found."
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
      results.length
        ? itemGroup(
            results.map((result) =>
              item(
                {
                  ...resultLink(result),
                  title: result.title,
                  media: outlineIcon(h, icons[result.kind]),
                  description: h.span([], [labels[result.kind]]),
                },
                h,
              ),
            ),
            h,
          )
        : h.empty,
    ],
  );
};

export const view = <ParentMessage>(
  model: Model,
  canReadMail: boolean,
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
                  canReadMail
                    ? "Search files, tasks, and mail"
                    : "Search files and tasks",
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
            ...(model.filters.type === "mail"
              ? []
              : [tagsFilter(model, toParent, h)]),
          ],
        },
        h,
      ),
      list: h.div(
        [h.Class("workspace-list")],
        [searchResults(model, toParent(Message.RetriedSearch()), h)],
      ),
    },
    h,
  );
