import { attribute } from "@orumai/ui/view-attributes";
import { Html as BrowserHtml } from "effect/ui/html";
import type { View as UiView } from "effect/ui";
import {
  key,
  booleanAttribute,
  onMount,
  listen,
  applyAttributes,
} from "@orumai/ui/view-attributes";
import {
  sidebarClassNames,
  alert,
  backIconPaths,
  buttonElement as button,
  buttonClassName,
  DetailToolbar,
  ToolbarAction,
  mailIconPaths,
  Checkbox,
  Combobox,
  ComboboxConfig,
  ActionMenu as DropdownMenu,
  inputClassName,
  linkedCollection,
  outlineIcon,
  sidebarDisclosure,
  spinnerIcon,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { map as mapMount } from "effect/ui/Mount";
import { SearchSelection, searchSelectionHref } from "./collection-location.ts";
import * as CollectionView from "./collection-view.ts";
import { itemIcons, itemLabel } from "./item-detail.ts";
import { itemHref } from "./item-paths.ts";
import { itemCatalog, itemKinds, tagNameKey } from "./items-contract.ts";
import {
  requested,
  searchKinds,
  SearchFilterType,
  SearchResult,
  searchQueryLimit,
  searchResultKey,
  searchResultWorkspace,
  SearchType,
  SearchWorkspace,
  selectedSearchTypes,
} from "./search-contract.ts";
import { searchResultSubtitle } from "./search-result-subtitle.ts";
import * as Search from "./search.ts";
import { RestoreSearchScroll } from "./search-scroll.ts";
import { clearTagChoice } from "./tag-picker.ts";
import {
  detailNavigation,
  isWorkspaceSplit,
  observeListEnd,
  screenHeader,
  type ScreenSwitcherSlot,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutAction,
} from "./workspace.ts";

type ShellHtml = UiView.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Message = Search.Message;
const Event = UiSchema.TaggedEnum({
  Interacted: { message: Message },
  Back: {},
});
const interact = (message: Search.Message) => Event.Interacted({ message });
type Interaction = typeof Event.Type;
type Builder = Html.H<Interaction>;

const types = [
  { value: "all", label: "All", choice: true },
  ...itemKinds.map((kind) => ({
    value: itemCatalog[kind].search,
    label: itemCatalog[kind].plural,
    choice: itemCatalog[kind].searchChoice,
  })),
  { value: "mail", label: "Mail", choice: true },
] as const;

const CheckOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  checked: Schema.Boolean,
});
export const Facets = Schema.Struct({
  typesOpen: Schema.Boolean,
  types: Schema.Array(
    Schema.Struct({
      ...CheckOption.fields,
      value: SearchFilterType,
    }),
  ),
  choices: Schema.Array(
    Schema.Struct({
      facet: Search.ChoiceFacet,
      open: Schema.Boolean,
      options: Schema.Array(CheckOption),
      state: Schema.Literals(["loading", "failed", "ready"]),
      missingSelection: Schema.Boolean,
    }),
  ),
});

export const facetsFor = (
  model: Search.Context,
  canReadMail: boolean,
): typeof Facets.Type => {
  const catalog = Search.visibleWorkspaces(model);
  const selectedTypes = selectedSearchTypes(model.filters);
  return {
    typesOpen: model.typesExpanded,
    types: types.flatMap(({ value, choice, label }) =>
      value !== "all" &&
      ((choice &&
        (value !== "mail" ||
          (canReadMail && !model.filters.workspaceIds?.length))) ||
        selectedTypes.includes(value))
        ? [{ value, label, checked: selectedTypes.includes(value) }]
        : [],
    ),
    choices: Search.ChoiceFacet.literals.map((facet) => {
      const { open, choices, request } = model.facets[facet];
      const selected = new Set(
        Search.facetRefs(model, facet).map(Search.choiceKey),
      );
      const options = (choices ?? []).map((row) => ({
        value: Search.choiceKey(row),
        label:
          catalog.length > 1
            ? `${row.title} · ${Search.workspaceLabel(row, catalog)}`
            : row.title,
        checked: selected.has(Search.choiceKey(row)),
      }));
      return {
        facet,
        open,
        options,
        state:
          request && !options.length
            ? "loading"
            : choices === null
              ? "failed"
              : "ready",
        missingSelection: Array.from(selected).some(
          (value) => !options.some((option) => option.value === value),
        ),
      };
    }),
  };
};

export const facetSections = <Parent>(
  { typesOpen, types, choices }: typeof Facets.Type,
  surface: "sidebar" | "sheet",
  emit: (message: Search.Message) => NoInfer<Parent>,
  h: Html.H<Parent>,
) => {
  const prefix = `search-${surface}`;
  const rows = <Option extends typeof CheckOption.Type>(
    id: string,
    options: readonly Option[],
    toggle: (option: Option, checked: boolean) => Search.Message,
  ) =>
    h.ul.class(sidebarClassNames.list).children(
      options.map((option) =>
        h.li.key(option.value).children(
          Checkbox(h, {
            key: option.value,
            props: {
              controlId: `${id}-${option.value}`,
              label: option.label,
              checked: option.checked,
              trailing: true,
              disabled: false,
              accent: null,
            },
            onEmit: ({ checked }) => emit(toggle(option, checked)),
          }),
        ),
      ),
    );
  return [
    sidebarDisclosure(
      {
        id: `${prefix}-types`,
        label: "Type",
        open: typesOpen,
        onToggle: (open) => emit(Message.ChangedTypesSection({ open })),
        content:
          typesOpen &&
          rows(`${prefix}-type`, types, ({ value }, checked) =>
            Message.ToggledSearchType({ type: value, checked }),
          ),
      },
      h,
    ),
    ...choices.map(({ facet, open, options, state, missingSelection }) => {
      const label = facet === "tag" ? "Tags" : "Projects";
      const id = `${prefix}-${facet}`;
      return sidebarDisclosure(
        {
          id,
          label,
          open,
          onToggle: (open) => emit(Message.ChangedFacet({ facet, open })),
          content:
            open &&
            h.div.class("search-facet").children(
              rows(id, options, ({ value }, checked) =>
                Message.ToggledFacetChoice({ facet, value, checked }),
              ),
              state === "loading"
                ? h.p.attr("role", "status").children("Loading…")
                : state === "failed"
                  ? h.p.attr("role", "status").children(
                      `Could not load ${label.toLowerCase()}.`,
                      button(h, {
                        variant: "outline",
                        size: "sm",
                        onPress: emit(Message.RetriedFacet({ facet })),
                      }).children("Try again"),
                    )
                  : !options.length &&
                    h.p
                      .attr("role", "status")
                      .children(`No ${label.toLowerCase()} yet.`),
              missingSelection &&
                button(h, {
                  size: "sm",
                  variant: "ghost",
                  onPress: emit(Message.ClearedFacet({ facet })),
                }).children(`Clear ${label.toLowerCase()}`),
            ),
        },
        h,
      );
    }),
  ];
};

const Picker = Schema.Literals([
  "type",
  "personal-tags",
  ...Search.WorkspacePicker.literals,
]);
const PickerProps = Schema.Struct({
  picker: Picker,
  config: ComboboxConfig,
});
type PickerProps = typeof PickerProps.Type;
const pickerView = ({ picker, config }: PickerProps, h: Builder) =>
  Combobox(h, {
    key: config.id,
    props: { config },
    onEmit: {
      Opened: () => interact(pickerOpen(picker, true)),
      Closed: () => interact(pickerOpen(picker, false)),
      Queried: ({ query }) =>
        picker === "type"
          ? undefined
          : interact(
              picker === "personal-tags"
                ? Message.QueriedTagPicker({ query })
                : Message.QueriedChoicePicker({ query }),
            ),
      Picked: ({ value }) =>
        interact(
          picker === "type"
            ? Message.SelectedType({
                type: Schema.decodeUnknownSync(SearchType)(value),
              })
            : picker === "personal-tags"
              ? Message.PickedTagOption({ value })
              : Message.PickedChoice({ picker, value }),
        ),
    },
  });

const pickerOpen = (picker: typeof Picker.Type, open: boolean) =>
  picker === "type"
    ? Message.ChangedTypePicker({ open })
    : picker === "personal-tags"
      ? Message.ChangedTagPicker({ open })
      : Message.ChangedChoicePicker({ picker, open });

const typePicker = (
  model: Search.Context,
  collection: Search.CollectionType | undefined,
  canReadMail: boolean,
): PickerProps | undefined => {
  if (collection && collection !== "tasks") return;
  const items =
    collection === "tasks"
      ? types.filter(({ value }) => value === "tasks" || value === "projects")
      : types.filter(
          ({ value }) =>
            value !== "mail" || (canReadMail && !model.viewWorkspaceId),
        );
  const selected =
    items.find(({ value }) => value === model.filters.type) ?? types[0];
  return {
    picker: "type",
    config: {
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
      filter: "contains",
      items: items.filter(({ choice }) => choice),
    },
  };
};

const tagsPicker = (model: Search.Context): PickerProps => {
  const { tagIds } = model.filters;
  const tags = Search.restoringTags(model)
    ? null
    : (Search.localTags(model) ?? model.tags);
  const query = tagNameKey(model.tagPicker.query);
  const label = tagIds.length ? `Tags: ${tagIds.length} selected` : "Tags: Any";
  const failed = tags === null && model.tagsRequest === null;
  return {
    picker: "personal-tags",
    config: {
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
          : query
            ? "No matching tags."
            : "No tags yet.",
      feedback: failed ? "Could not load tags." : null,
      items: [
        ...(tags ?? [])
          .filter(({ name }) => tagNameKey(name).includes(query))
          .map(({ id, name }) => ({ value: id, label: name })),
        ...(failed
          ? [{ value: Search.retryTagChoice, label: "Try again" }]
          : []),
        ...(!query && tagIds.length
          ? [
              {
                value: clearTagChoice,
                label: "Clear tags",
                action: "clear" as const,
              },
            ]
          : []),
      ],
    },
  };
};

const scopedPicker = (
  model: Search.Context,
  catalog: readonly SearchWorkspace[],
  picker: typeof Search.WorkspacePicker.Type,
): PickerProps => {
  const { workspaceTags, workspaceProjects, workspaceRelated } = model.filters;
  const selected = (
    picker === "tag"
      ? (workspaceTags ?? [])
      : picker === "project"
        ? (workspaceProjects ?? [])
        : workspaceRelated
          ? [workspaceRelated]
          : []
  ).map(Search.choiceKey);
  const label =
    picker === "tag" ? "Tags" : picker === "project" ? "Projects" : "Related";
  const trigger = selected.length
    ? `${label}: ${selected.length} selected`
    : label;
  const open = model.choicePicker === picker;
  const { groups, items } = Search.workspaceChoiceOptions(
    picker,
    open ? (model.choices ?? []) : [],
    catalog,
  );
  const failed = open && !model.choiceRequest && !model.choices;
  return {
    picker,
    config: {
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
      feedback: failed ? "Choices are unavailable." : null,
      groups,
      items: [
        ...items,
        ...(failed
          ? [{ value: Search.retryTagChoice, label: "Try again" }]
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
    },
  };
};

const optionalColumns = (grouped: boolean, aggregate: boolean) => [
  ...(grouped ? [] : [{ key: "kind", label: "Type" }]),
  { key: "date", label: "Date" },
  ...(aggregate ? [{ key: "workspace", label: "Workspace" }] : []),
];

const ViewOptions = Schema.Struct({
  model: CollectionView.Model,
  showWorkspace: Schema.Boolean,
});
const viewOptions = (
  { model, showWorkspace }: typeof ViewOptions.Type,
  h: Builder,
) => {
  const { items, groups, onOpenChange, onPick, triggers } =
    CollectionView.controlOptions({
      id: "search-view",
      model,
      toParent: (message) => interact(Message.GotCollectionView({ message })),
      groupLabel: "Group by type",
      columns: optionalColumns(model.grouped, showWorkspace),
      workspaceGrouping: showWorkspace,
      sorts: [
        { value: "default", label: "Newest first" },
        { value: "title", label: "Title" },
        ...(showWorkspace
          ? [{ value: "workspace" as const, label: "Workspace" }]
          : []),
      ],
    });
  return DropdownMenu(h, {
    props: {
      menuId: "search-view",
      label: "View options",
      open: model.open,
      triggerSize: "icon-sm",
      contextLabel: null,
      rowLinkId: null,
      hideRowTrigger: false,
      triggers,
      content: { items, groups, options: { align: "end" } },
    },
    onEmit: {
      Opened: onOpenChange,
      Closed: onOpenChange,
      Picked: ({ action, checked }) => onPick(action, checked),
      Submenu: () => undefined,
    },
  });
};

type ResultList = {
  title: string;
  listHref: string;
  selection: SearchSelection | null;
};

const Results = Schema.Struct({
  title: Schema.String,
  listHref: Schema.String,
  selection: Schema.NullOr(SearchSelection),
  rows: Schema.Array(SearchResult),
  initialId: Schema.optionalKey(Schema.String),
  catalog: Schema.Array(SearchWorkspace),
  groupCounts: Schema.Array(
    Schema.Struct({
      workspaceId: Schema.NullOr(SearchWorkspace.fields.id),
      count: Schema.Natural,
    }),
  ),
  view: CollectionView.Model,
  query: Schema.String,
  offset: Schema.NullOr(Schema.Natural),
  loading: Schema.Boolean,
  failed: Schema.Boolean,
  failure: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  notices: Schema.Array(Schema.String),
  privateRelation: Schema.Boolean,
});
type Results = typeof Results.Type;

const resultKinds = new Intl.ListFormat("en");
const resultsFor = (
  model: Search.Context,
  catalog: readonly SearchWorkspace[],
  list: ResultList,
): Results => {
  const response = Search.responseFor(model);
  const rows = Search.resultsFor(model, response);
  const query = Search.queryKey(model);
  const offset = response?.unavailable ? null : response?.nextOffset;
  const hasMore =
    offset != null && (!model.request || model.serverResponse !== null);
  const stale = catalog.filter(
    ({ id }) => model.soup.workspaceSync[id]?.status === "unavailable",
  );
  const loading = model.request !== null && !model.backgroundRequest;
  const loadingWorkspace = !rows.length && catalog.some(({ id }) => {
    const sync = model.soup.workspaceSync[id];
    return sync?.status === "syncing" && !sync.snapshot;
  });
  const remaining = Search.remoteKinds(model);
  const mailUnavailable = Search.mailResultsUnavailable(model);
  const mailOnly = !searchKinds(model.filters.type, model.filters.types).length;
  const failure =
    !model.privateRelation && stale.length && model.filters.type !== "mail"
      ? `Sync unavailable for ${stale.map(({ name }) => name).join(", ")}.`
      : response?.unavailable
        ? "A workspace used by these filters is unavailable."
        : model.failed && !hasMore && !mailUnavailable
          ? model.privateRelation
            ? "Related results are unavailable."
            : `${resultKinds.format(remaining.map(itemLabel)) || "Search"} results are unavailable.`
          : null;
  const status = Search.restoringTags(model)
    ? "Loading tags…"
    : !model.privateRelation && !requested(model.filters)
      ? mailOnly
        ? "Enter a search term."
        : "Enter a search term, select tags, or choose a related item."
      : loading && !hasMore
        ? "Searching…"
        : loadingWorkspace && model.filters.type !== "mail"
          ? "Loading results…"
        : !rows.length &&
            !failure &&
            !mailUnavailable &&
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
  return {
    ...list,
    rows,
    catalog,
    query,
    failure,
    status,
    view: model.collectionView,
    groupCounts: response?.groups ?? [],
    initialId: Search.initialWorkspaceId(model.soup),
    offset:
      hasMore && !(model.request && model.backgroundRequest) ? offset : null,
    loading,
    failed: model.failed,
    privateRelation: model.privateRelation !== null,
    notices: [
      ...(response?.mailIncomplete
        ? ["Mail results may be incomplete while indexing is in progress."]
        : []),
      ...(response?.indexIncomplete
        ? [
            "Some workspace results are unavailable while their index is incomplete.",
          ]
        : []),
    ],
  };
};

const resultCollection = (
  {
    rows,
    view,
    title,
    listHref,
    initialId,
    selection,
    catalog,
    groupCounts,
  }: Results,
  h: Builder,
) => {
  const hrefFor = searchSelectionHref(listHref);
  const selected = selection && hrefFor(selection);
  const aggregate = catalog.length > 1;
  const groupedByWorkspace = aggregate && view.groupByWorkspace;
  const counts = new Map(
    groupCounts.map(({ workspaceId, count }) => [workspaceId, count]),
  );
  const labelFor = (row: SearchResult) => Search.workspaceLabel(row, catalog);
  const now = Date.now();
  const date = (row: SearchResult) =>
    (row.kind === "tag" || row.kind === "contact") && row.timestamp === 0
      ? undefined
      : timestamp(row.timestamp, now, h);
  return linkedCollection(
    {
      rows,
      layout: view.layout,
      key: searchResultKey,
      link: (row) => {
        const ref = Search.resultSelection(row, initialId);
        const href = ref
          ? hrefFor(ref)
          : row.kind === "mail"
            ? listHref
            : itemHref(row);
        return {
          title: row.title,
          href,
          media: outlineIcon(h, itemIcons[row.kind]),
          attributes: {
            "aria-current": ref && href === selected ? "page" : undefined,
          },
        };
      },
      groupBy: groupedByWorkspace
        ? (row) => {
            const workspaceId = searchResultWorkspace(row);
            const count = counts.get(workspaceId);
            return {
              key: workspaceId ?? "mail",
              label: `${labelFor(row)}${count === undefined ? "" : ` (${count})`}`,
            };
          }
        : view.grouped
          ? ({ kind }) => ({
              key: kind,
              label: kind === "mail" ? "Mail" : itemCatalog[kind].plural,
            })
          : undefined,
      list: {
        layout: "two-line",
        description: (row) =>
          searchResultSubtitle(
            row,
            aggregate && !groupedByWorkspace && row.kind !== "mail"
              ? labelFor(row)
              : undefined,
          ),
      },
      table: {
        label: `${title} results`,
        primary: { key: "title", label: "Title" },
        columns: optionalColumns(view.grouped, aggregate)
          .filter(({ key }) => !view.hiddenColumns.includes(key))
          .map(({ key, label }) => ({
            key,
            label,
            cell: (row: SearchResult) =>
              key === "kind"
                ? itemLabel(row.kind)
                : key === "workspace"
                  ? labelFor(row)
                  : date(row),
          })),
      },
    },
    h,
  );
};

const focusElement = Mount.make("FocusSearchElement", {}, (node: HTMLElement) =>
  Effect.sync(() => {
    node.focus({ preventScroll: true });
    return Component.noop;
  }),
);
const observeEnd = Mount.makeStream(
  "ObserveSearchResultsEnd",
  {
    args: { query: Schema.String, offset: Schema.Natural },
  },
  (node: HTMLElement, args) =>
    observeListEnd(node, Message.RequestedMore(args)),
);
const retry = (message: Search.Message, h: Builder) =>
  button(h, {
    variant: "outline",
    size: "sm",
    onPress: interact(message),
  }).children("Try again");

const resultsView = (screen: Results, h: Builder) => {
  const {
    rows,
    status,
    failure,
    notices,
    loading,
    privateRelation,
    offset,
    query,
    failed,
  } = screen;
  return h.div
    .class("workspace-results")
    .key(query)
    .onMount(RestoreSearchScroll({ pane: "results" }))
    .children(
      h.div.class("search-feedback").children(
        privateRelation &&
          h.p.children("Clear “Related to” to save this view."),
        notices.map((notice) =>
          h.p.key(notice).attr("role", "status").children(notice),
        ),
        status &&
          h.p
            .attr("role", "status")
            .children(loading && spinnerIcon(h, 16), status),
        alert(
          {
            message: failure,
            severity: "error",
            announcement: "alert",
            action: failure ? retry(Message.RetriedSearch(), h) : undefined,
          },
          h,
        ),
      ),
      visuallyHiddenStatus(
        rows.length
          ? `${rows.length} ${rows.length === 1 ? "result" : "results"}`
          : "",
        h,
      ),
      resultCollection(screen, h),
      offset !== null &&
        (failed || loading
          ? h.div
              .class("search-feedback")
              .children(
                failed
                  ? h.p
                      .attr("role", "alert")
                      .children(
                        "Could not load more results.",
                        retry(Message.RequestedMore({ query, offset }), h),
                      )
                  : h.p
                      .attr("role", "status")
                      .children(spinnerIcon(h, 16), "Loading more results…"),
              )
          : h.div
              .key(`search-end-${offset}`)
              .class("search-list-end")
              .attr("aria-hidden", "true")
              .onMount(
                observeEnd({ query, offset }).pipe(Mount.map(interact)),
              )),
    );
};

const View = UiSchema.TaggedEnum({
  Query: {
    query: Schema.String,
    placeholder: Schema.String,
    focus: Schema.Boolean,
  },
  Filter: PickerProps.fields,
  ViewOptions: ViewOptions.fields,
  Results: Results.fields,
  Layout: { split: Schema.Boolean },
  Back: {
    href: Schema.String,
    focus: Schema.Boolean,
    previous: Schema.Boolean,
  },
  EmptyDetail: { selected: Schema.Boolean },
});

const SearchView = Html.component({
  name: "SearchView",
  props: Schema.Struct({ screen: Schema.NullOr(View) }),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: {
    Interacted: ($, event) => $.emit(event),
    Back: ($, event) => $.emit(event),
  },
  view: (h) =>
    h.props.screen
      ? View.match(h.props.screen, {
          Query: ({ query, placeholder, focus }) => {
            const input = h.input
              .class(inputClassName)
              .attrs({
                id: "workspace-search-input",
                "data-search-query": "",
                type: "search",
                "data-slot": "input",
                "aria-label": "Search workspace",
                placeholder,
                autocomplete: "off",
                maxlength: String(searchQueryLimit),
              })
              .value(query)
              .on("input", ({ value }) =>
                interact(Message.Typed({ query: value })),
              );
            return focus ? input.onMount(focusElement()) : input;
          },
          Filter: (screen) => pickerView(screen, h),
          ViewOptions: (screen) => viewOptions(screen, h),
          Results: (screen) => resultsView(screen, h),
          Layout: ({ split }) => {
            const { label, paths } = workspaceLayoutAction(split);
            return button(h, {
              variant: "ghost",
              size: "icon-sm",
              onPress: interact(Message.ToggledSplitView()),
            })
              .attr("aria-label", label)
              .children(outlineIcon(h, paths));
          },
          Back: ({ href, focus, previous }) => {
            if (previous)
              return button(h, {
                variant: "ghost",
                size: "icon-sm",
                onPress: Event.Back(),
              })
                .attr("aria-label", "Back to previous result")
                .children(outlineIcon(h, backIconPaths));
            const link = h.a
              .class(buttonClassName({ variant: "ghost", size: "icon-sm" }))
              .attrs({
                href,
                "data-slot": "button",
                "aria-label": "Back to results",
                title: "Back to results",
              })
              .children(outlineIcon(h, backIconPaths));
            return focus ? link.onMount(focusElement()) : link;
          },
          EmptyDetail: ({ selected }) =>
            h.div
              .class("workspace-detail")
              .children(
                selected
                  ? "This result is unavailable."
                  : "Select a result to see its details.",
              ),
        })
      : h.div,
});

export const view = <Parent>(
  model: Search.Context,
  canReadMail: boolean,
  savedViews: {
    controls: readonly ShellHtml[];
    navigation?: readonly ShellHtml[];
    sidebar?: ShellHtml;
    sheet?: ShellHtml;
    dialog?: ShellHtml;
  },
  relationFilter: ShellHtml,
  privateRelationFilter: ShellHtml | null,
  options: ResultList & {
    type?: Search.CollectionType;
    screenSwitcher: ScreenSwitcherSlot;
    pane?:
      | { title: string; detail: ShellHtml }
      | {
          key: string;
          detail: ShellHtml;
          openInMail: string | null;
          back: Parent;
        };
    editor?: (navigation: () => readonly ShellHtml[]) => ShellHtml;
    backToDetail?: Parent;
  },
  emit: (message: Search.Message) => Parent,
  h: HtmlBuilder<Parent>,
) => {
  const hosted = (screen: typeof View.Type, key: string, back?: Parent) =>
    applyAttributes(h.div, [
      ...(back === undefined ? [] : [listen("back", () => back)]),
      attribute("class", "search-view"),
    ]).children(
      SearchView(h, {
        key: key,
        props: { screen: screen },
        onEmit: (event) =>
          event._tag === "Interacted" ? emit(event.message) : undefined,
      }),
    );
  const split = isWorkspaceSplit(model.layout);
  const catalog = Search.visibleWorkspaces(model);
  const selected = options.selection !== null;
  const mail =
    options.pane && "openInMail" in options.pane ? options.pane : undefined;
  const layoutButton = () =>
    model.layout.wide
      ? hosted(View.Layout({ split: model.layout.split }), "layout")
      : null;
  const navigation = () => [
    hosted(
      View.Back({
        href: options.listHref,
        focus: !split,
        previous: options.backToDetail !== undefined,
      }),
      "back",
      options.backToDetail,
    ),
    ...(!split ? (savedViews.navigation ?? []) : []),
  ];
  const detailHeader = (pane?: "detail") => {
    // Editors supply their own header and receive the same navigation actions.
    if (options.editor || (pane && !split))
      return screenHeader(
        { pane, attributes: [booleanAttribute("hidden", true)] },
        h,
      );
    return screenHeader(
      {
        ...(pane
          ? { pane }
          : {
              screenSwitcher: options.screenSwitcher,
              endControls: [layoutButton()],
            }),
        title:
          options.pane && "title" in options.pane
            ? options.pane.title
            : undefined,
        navigation: selected ? navigation() : undefined,
      },
      h,
    );
  };
  const editor = options.editor?.(() => [
    ...navigation(),
    ...(!split ? [options.screenSwitcher("compact"), layoutButton()] : []),
  ]);
  const { filters } = model;
  const scoped = filters.workspaceIds !== undefined && filters.type !== "mail";
  const picker = (props: PickerProps | undefined) =>
    props ? hosted(View.Filter(props), `filter-${props.picker}`) : null;
  const relationshipControls =
    privateRelationFilter === null
      ? [relationFilter]
      : [
          scoped
            ? picker(scopedPicker(model, catalog, "related"))
            : Search.initialActive(model) && filters.type !== "mail"
              ? relationFilter
              : null,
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
          hosted(
            View.Query({
              query: filters.query,
              placeholder:
                filters.type !== "all"
                  ? `Search ${filters.type}`
                  : filters.relatedTo ||
                      filters.workspaceRelated ||
                      model.privateRelation
                    ? "Search related items"
                    : "Search workspace",
              focus: options.type === undefined && !mail,
            }),
            "query",
          ),
          layoutButton(),
        ],
        viewControls: [
          ...(!savedViews.sidebar
            ? [
                picker(typePicker(model, options.type, canReadMail)),
                Search.showTags(model)
                  ? picker(
                      scoped
                        ? scopedPicker(model, catalog, "tag")
                        : Search.initialActive(model)
                          ? tagsPicker(model)
                          : undefined,
                    )
                  : null,
                scoped && (filters.type === "all" || filters.type === "tasks")
                  ? picker(scopedPicker(model, catalog, "project"))
                  : null,
              ]
            : []),
          ...relationshipControls,
          hosted(
            View.ViewOptions({
              model: model.collectionView,
              showWorkspace: catalog.length > 1,
            }),
            "view-options",
          ),
          ...savedViews.controls,
        ],
      },
      h,
    );
  const { title, listHref, selection } = options;
  return workspace(
    {
      className: editor ? "search-workspace search-editor" : "search-workspace",
      attributes: [
        key("search-workspace"),
        onMount(mapMount(WatchWorkspaceWidth(), emit)),
      ],
      layout: split ? "split" : "stacked",
      hasSelection: selected,
      sidebar: savedViews.sidebar
        ? { switcher: options.screenSwitcher, content: savedViews.sidebar }
        : undefined,
      sheet: savedViews.sheet,
      dialog: savedViews.dialog,
      header: selected && !split && !mail ? detailHeader() : listHeader(),
      detailHeader: mail ? undefined : detailHeader("detail"),
      detailToolbar: mail
        ? {
            key: mail.key,
            view: DetailToolbar(
              {
                label: "Conversation actions",
                navigation: detailNavigation(
                  split,
                  options.backToDetail === undefined
                    ? "Back to results"
                    : "Back to previous result",
                  mail.back,
                  h,
                ),
                secondary: [
                  mail.openInMail &&
                    ToolbarAction(
                      {
                        key: "open-in-mail",
                        href: mail.openInMail,
                        label: "Open in Mail",
                        iconPaths: mailIconPaths,
                        variant: "outline",
                      },
                      h,
                    ),
                ],
              },
              h,
            ),
          }
        : undefined,
      list: h.div
        .key("search-list")
        .class("workspace-list")
        .children([
          hosted(
            View.Results(
              resultsFor(model, catalog, { title, listHref, selection }),
            ),
            "results",
          ),
        ]),
      detail:
        editor ??
        options.pane?.detail ??
        (split || selected
          ? hosted(View.EmptyDetail({ selected }), "detail")
          : undefined),
    },
    h,
  );
};
