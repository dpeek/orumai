import {
  button as shellButton,
  Dialog,
  ellipsisIconPaths,
  filesIconPaths,
  ItemActionMenu,
  outlineIcon as shellIcon,
  visuallyHiddenStatus as shellStatus,
} from "@orumai/ui";
import {
  alert,
  button,
  DropdownMenu,
  empty,
  linkedCollection,
  NavigationDrawer,
  outlineIcon,
  sidebarLinks,
  skeleton,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement, Submodel } from "foldkit";
import type { Html as ShellHtml, HtmlBuilder } from "foldkit/html";
import * as CollectionView from "./collection-view.ts";
import { fileSize } from "./file-display.ts";
import { fileTagGroups, type FileListScope } from "./file-list-workspaces.ts";
import { FileCategory, fileUploadLimit } from "./files-contract.ts";
import {
  categoryRows,
  fileActionsId,
  fileOrder,
  fileType,
  matchesFileCategory,
  matchesFileSource,
  Message,
  toActionMenuMessage,
  toCategorySheetMessage,
  type Model,
} from "./files.ts";
import {
  FileSelection,
  fileCategoryHref,
  fileSelectionHref,
} from "./files-route.ts";
import {
  deleteFileDialog,
  downloadIconPaths,
  fileDetail,
  fileDetailActions,
  fileLoadError,
  sortedTags,
} from "./files-view.ts";
import { filterIconPaths } from "./filter-menu.ts";
import type { ItemDetailInputs } from "./item-detail.ts";
import { ItemSource } from "./item-sync-contract.ts";
import {
  workspaceItemKey,
  type WorkspaceItemRef,
} from "./item-reference-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  isWorkspaceSplit,
  screenHeader,
  screenHeaderBack,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
  type ScreenSwitcherInputs,
} from "./workspace.ts";

const fileIconPaths = ["M6 3h8l4 4v14H6zM14 3v5h4"];
const fileTypes = {
  image: {
    label: "Image",
    paths: ["M3 4h18v16H3z", "M3 16l5-5 4 4 3-3 6 6M15 8h.01"],
  },
  pdf: { label: "PDF", paths: [...fileIconPaths, "M9 17l2-5 4 5H9"] },
  text: { label: "Text file", paths: [...fileIconPaths, "M9 12h6m-6 4h6"] },
  document: { label: "Document", paths: fileIconPaths },
  audio: {
    label: "Audio",
    paths: [
      "M9 18V6l11-2v12M9 18a2.5 2 0 1 1-5 0 2.5 2 0 1 1 5 0Zm11-2a2.5 2 0 1 1-5 0 2.5 2 0 1 1 5 0Z",
    ],
  },
  video: { label: "Video", paths: ["M3 4h18v16H3z", "m10 8 6 4-6 4z"] },
  archive: { label: "Archive", paths: ["M3 4h18v5H3zM5 9v11h14V9m-9 4h4"] },
  other: { label: "File", paths: fileIconPaths },
};

const fileCategories = {
  all: { label: "All files", paths: filesIconPaths, empty: "No files yet" },
  image: { ...fileTypes.image, label: "Images", empty: "No images yet" },
  document: {
    ...fileTypes.document,
    label: "Documents",
    empty: "No documents yet",
  },
};

const fileNavigationLabel = "Files navigation";

const groupLabels = {
  image: "Images",
  pdf: "PDFs",
  text: "Text files",
  document: "Documents",
  audio: "Audio",
  video: "Videos",
  archive: "Archives",
  other: "Other files",
};

const optionalColumns = (grouped: boolean) => [
  ...(grouped ? [] : [{ key: "type", label: "Type" }]),
  { key: "updated", label: "Updated" },
];

const Screen = UiSchema.TaggedEnum({
  Categories: { category: FileCategory },
  Drawer: {
    category: FileCategory,
    id: Schema.String,
    triggerId: Schema.String,
    open: Schema.Boolean,
  },
  Filters: {
    menu: Schema.String,
    open: Schema.Boolean,
    applied: Schema.Boolean,
    tags: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        id: ItemId,
        label: Schema.String,
        checked: Schema.Boolean,
        source: Schema.optionalKey(ItemSource),
      }),
    ),
  },
  Results: {
    category: FileCategory,
    presentation: CollectionView.Model,
    rows: Schema.Array(
      Schema.Struct({
        target: FileSelection,
        title: Schema.String,
        href: Schema.String,
        current: Schema.Boolean,
        kind: Schema.Literals([
          "image",
          "pdf",
          "text",
          "document",
          "audio",
          "video",
          "archive",
          "other",
        ]),
        updatedAt: Schema.Number,
        workspace: Schema.optionalKey(Schema.String),
        size: Schema.optionalKey(Schema.String),
        tags: Schema.Array(Schema.Struct({ id: ItemId, name: Schema.String })),
        downloadable: Schema.Boolean,
      }),
    ),
    activeMenu: Schema.NullOr(ItemId),
    multipleWorkspaces: Schema.Boolean,
    loading: Schema.Boolean,
    unavailable: Schema.Array(Schema.String),
    emptyState: Schema.NullOr(
      Schema.Struct({
        title: Schema.String,
        description: Schema.optionalKey(Schema.String),
        clear: Schema.optionalKey(Schema.Literals(["tag", "relation"])),
      }),
    ),
  },
});
const Event = UiSchema.TaggedEnum({ Interacted: { message: Message } });
const interact = (message: Message) => Event.Interacted({ message });
type Builder = Html.H<typeof Event.Type>;
const element = CustomElement.define({
  tag: "orumai-files-browse",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Event.cases.Interacted },
});

const categories = (category: FileCategory, h: Builder) =>
  sidebarLinks(
    fileNavigationLabel,
    FileCategory.literals.map((id) => ({
      href: fileCategoryHref(id),
      label: fileCategories[id].label,
      icon: outlineIcon(h, fileCategories[id].paths),
      current: category === id,
    })),
    h,
  );

const drawer = (
  { category, id, triggerId, open }: typeof Screen.cases.Drawer.Type,
  h: Builder,
) =>
  NavigationDrawer(h, {
    props: {
      config: {
        id,
        triggerId,
        open,
        title: fileNavigationLabel,
        hasHeaderActions: false,
        contentInSlots: true,
      },
    },
    slots: { content: categories(category, h) },
    onEmit: (event) =>
      interact(
        toCategorySheetMessage(
          event._tag === "Dismissed"
            ? Dialog.Message.RequestedClose()
            : Dialog.Message.CompletedCloseDialog(),
        ),
      ),
  });

const filters = (
  { menu, open, applied, tags }: typeof Screen.cases.Filters.Type,
  h: Builder,
) =>
  DropdownMenu(h, {
    props: {
      menuId: menu,
      label: "Filters",
      open,
      contextLabel: null,
      rowLinkId: null,
      hideRowTrigger: false,
      triggerSize: "icon-sm",
      triggers: [
        {
          label: applied ? "Filters, 1 selected" : "Filters",
          badge: applied ? "1" : undefined,
          iconPaths: filterIconPaths,
        },
      ],
      content: {
        items: [
          {
            action: "tags",
            label: "Tags",
            submenu: {
              groups: [{ id: "choices", radio: true }],
              items: [
                { action: "all", label: "All tags", checked: !applied },
                ...tags.map(({ key, label, checked }) => ({
                  action: key,
                  label,
                  checked,
                })),
              ].map((item) => ({
                ...item,
                selection: "radio",
                group: "choices",
                closeOnClick: false,
              })),
            },
          },
          { action: "clear", label: "Clear filters", destructive: true },
        ],
      },
    },
    onEmit: (event) => {
      switch (event._tag) {
        case "Opened":
        case "Closed":
          return interact(
            Message.ChangedFilterMenu({ open: event._tag === "Opened" }),
          );
        case "Picked": {
          if (event.action === "clear")
            return interact(Message.ClearedTagFilter());
          if (event.action === "all")
            return interact(Message.SelectedTagFilter({ value: null }));
          const tag = tags.find(({ key }) => key === event.action);
          return (
            tag &&
            interact(
              Message.SelectedTagFilter({
                value: tag.id,
                ...(tag.source && { source: tag.source }),
              }),
            )
          );
        }
        case "Submenu":
          return undefined;
      }
    },
  });

const results = (screen: typeof Screen.cases.Results.Type, h: Builder) => {
  const {
    category,
    presentation,
    rows,
    activeMenu,
    multipleWorkspaces,
    loading,
    unavailable,
    emptyState,
  } = screen;
  const { layout, grouped, hiddenColumns } = presentation;
  const { label, paths } = fileCategories[category];
  const clear = emptyState?.clear;
  const now = Date.now();
  return h.div.class("file-browse-results").children(
    visuallyHiddenStatus(emptyState?.title ?? "", h),
    loading &&
      rows.length > 0 &&
      h.p
        .class("workspace-header-progress")
        .attr("role", "status")
        .children("Loading files…"),
    unavailable.length > 0 &&
      alert(
        {
          message: `File sync unavailable for ${unavailable.join(", ")}.`,
          severity: "error",
          announcement: "status",
          action: button(h, {
            variant: "outline",
            size: "sm",
            onPress: interact(Message.Retried()),
          }).children("Retry"),
        },
        h,
      ),
    h.div.class("workspace-results").children(
      linkedCollection(
        {
          rows,
          layout,
          loading,
          label,
          primary: { key: "name", label: "Name" },
          key: ({ target }) =>
            target._tag === "Workspace" ? workspaceItemKey(target) : target.id,
          groupBy: grouped
            ? ({ kind }) => ({ key: kind, label: groupLabels[kind] })
            : undefined,
          link: ({ target, title, kind, href, current }) => ({
            href,
            title,
            media: h.span
              .class("file-type-icon")
              .attrs({
                role: "img",
                "aria-label": fileTypes[kind].label,
                title: fileTypes[kind].label,
              })
              .children(outlineIcon(h, fileTypes[kind].paths)),
            attributes: {
              id:
                target._tag === "Personal"
                  ? ItemActionMenu.rowLinkId(fileActionsId, target.id)
                  : undefined,
              "aria-current": current ? "page" : undefined,
            },
          }),
          rowAttributes: ({ target }) => ({
            "data-item-action-row": target._tag === "Personal" ? "" : undefined,
          }),
          action: ({ target, title, downloadable }) => {
            if (target._tag !== "Personal") return undefined;
            const { id } = target;
            const label = `Actions for ${title}`;
            const send = (
              message: (typeof ItemActionMenu.Message.Type)["message"],
            ) =>
              interact(
                toActionMenuMessage(
                  ItemActionMenu.Message.GotMenu({ key: id, message }),
                ),
              );
            return DropdownMenu(h, {
              key: id,
              props: {
                menuId: `${fileActionsId}-${encodeURIComponent(id)}`,
                label,
                contextLabel: null,
                rowLinkId: ItemActionMenu.rowLinkId(fileActionsId, id),
                hideRowTrigger: layout === "list",
                open: activeMenu === id,
                triggerSize: "icon",
                triggers: [{ label, iconPaths: ellipsisIconPaths }],
                content: {
                  options: { side: "bottom", align: "end" },
                  items: [
                    {
                      action: "open",
                      label: "Open",
                      iconPaths: filesIconPaths,
                    },
                    ...(downloadable
                      ? [
                          {
                            action: "download",
                            label: "Download",
                            iconPaths: downloadIconPaths,
                          },
                        ]
                      : []),
                  ],
                },
              },
              onEmit: (event) => {
                switch (event._tag) {
                  case "Opened":
                    return send({ _tag: "Opened" });
                  case "Closed":
                    return send({ _tag: "Closed", focusLeft: event.focusLeft });
                  case "Picked":
                    return send({ _tag: "SelectedItem", item: event.action });
                  case "Submenu":
                    return undefined;
                }
              },
            });
          },
          description: ({ workspace, size, tags }) =>
            (workspace || size || tags.length > 0) &&
            h.div
              .class("file-row-metadata")
              .children(
                workspace && h.span.children(workspace),
                size && h.span.children(size),
                ...tags.map(({ id, name }) =>
                  h.span.key(id).class("task-tag").children(name),
                ),
              ),
          columns: [
            ...(multipleWorkspaces
              ? [
                  {
                    key: "workspace",
                    label: "Workspace",
                    cell: (row: (typeof rows)[number]) =>
                      h.span.children(row.workspace ?? ""),
                  },
                ]
              : []),
            ...optionalColumns(grouped)
              .filter(({ key }) => !hiddenColumns.includes(key))
              .map(({ key, label }) => ({
                key,
                label,
                cell: (row: (typeof rows)[number]) =>
                  key === "type"
                    ? h.span.children(fileTypes[row.kind].label)
                    : timestamp(row.updatedAt, now, h),
              })),
          ],
          empty:
            emptyState &&
            empty(
              {
                title: emptyState.title,
                icon: outlineIcon(h, paths),
                description: emptyState.description,
                action: clear
                  ? button(h, {
                      variant: "outline",
                      size: "sm",
                      onPress: interact(
                        clear === "tag"
                          ? Message.ClearedTagFilter()
                          : Message.SelectedRelation({ id: null }),
                      ),
                    }).children(
                      clear === "tag"
                        ? "Clear filter"
                        : "Clear relationship filter",
                    )
                  : undefined,
              },
              h,
            ),
          listSkeleton: h.ul
            .class("workspace-list-skeleton")
            .attr("aria-hidden", "true")
            .children(
              ...Array.from({ length: 4 }, (_, index) =>
                h.li
                  .key(String(index))
                  .children(
                    skeleton(index % 2 ? "md" : "lg", h),
                    skeleton("sm", h),
                  ),
              ),
            ),
        },
        h,
      ),
    ),
  );
};

const FilesBrowse = Html.component({
  name: "FilesBrowse",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Categories: ({ category }) => categories(category, h),
          Drawer: (screen) => drawer(screen, h),
          Filters: (screen) => filters(screen, h),
          Results: (screen) => results(screen, h),
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, FilesBrowse, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

const hosted = (screen: typeof Screen.Type, h: HtmlBuilder<Message>) => {
  const host = element.withMessage(h);
  return host([
    h.Key(screen._tag),
    ...(screen._tag === "Results" ? [h.Class("file-browse-host")] : []),
    host.Screen(screen),
    host.OnInteracted(({ message }) => message),
  ]);
};

type Inputs = ScreenSwitcherInputs &
  ItemDetailInputs & {
    scope: FileListScope;
    selection: FileSelection | null;
    scopedDetail: (selection: WorkspaceItemRef) => ShellHtml;
    privateMembers?: ReadonlySet<string>;
    savedViews: () => ShellHtml;
    relationFilter: () => ShellHtml;
    savedViewHref?: (id?: string) => string;
  };

const filterScreen = (model: Model, scope: FileListScope) =>
  Screen.Filters({
    menu: model.filterMenu.id,
    open: model.filterMenu.isOpen,
    applied: model.tagFilter !== null,
    tags: fileTagGroups(scope).flatMap((workspace) =>
      workspace.tags.map(({ id, name }) => ({
        key: workspaceItemKey({ workspaceId: workspace.id, id }),
        id,
        label: workspace.label ? `${name} · ${workspace.label}` : name,
        checked:
          model.tagFilter === id &&
          matchesFileSource(workspace, model.tagSource),
        ...(workspace.source && { source: workspace.source }),
      })),
    ),
  });

const sameSelection = Schema.toEquivalence(FileSelection);

const resultScreen = (
  model: Model,
  { scope, selection, privateMembers, savedViewHref }: Inputs,
  tags: ReturnType<typeof sortedTags>,
) => {
  const { workspaces, loading, unavailable } = scope;
  const files = categoryRows(model, workspaces, privateMembers);
  const tagMap = new Map(tags.map(({ id, name }) => [id, name]));
  const { sort } = model.collectionView;
  const compare = fileOrder[sort === "workspace" ? "default" : sort];
  const tagHidesCategory =
    model.tagFilter !== null &&
    files.length === 0 &&
    workspaces.some(({ index }) =>
      index?.files.some((file) => matchesFileCategory(file, model.category)),
    );
  return Screen.Results({
    category: model.category,
    presentation: model.collectionView,
    rows: (compare ? files.sort(compare) : files).map((file) => {
      const target = file.workspaceId
        ? FileSelection.Workspace({
            workspaceId: file.workspaceId,
            id: file.id,
          })
        : FileSelection.Personal({ id: file.id });
      const kind = fileType(file);
      return {
        target,
        kind,
        title: file.name,
        href: fileSelectionHref(model.category, target, savedViewHref),
        current: selection !== null && sameSelection(selection, target),
        updatedAt: file.updatedAt,
        downloadable: !file.authored,
        ...(file.workspaceName && { workspace: file.workspaceName }),
        ...(!file.authored &&
          kind !== "image" && { size: fileSize(file.size) }),
        tags: file.tagIds.flatMap((id) => {
          const name = (file.workspaceTags ?? tagMap).get(id);
          return name ? [{ id, name }] : [];
        }),
      };
    }),
    activeMenu: model.actions.row?.menu.isOpen ? model.actions.row.key : null,
    multipleWorkspaces: workspaces.length > 1,
    loading,
    unavailable:
      workspaces.length === 1 &&
      workspaces[0]?.initial &&
      !model.index &&
      model.error
        ? []
        : unavailable,
    emptyState:
      loading || unavailable.length || files.length
        ? null
        : {
            title:
              model.relatedTo || privateMembers
                ? "No matching related files"
                : tagHidesCategory
                  ? "No files match this tag"
                  : fileCategories[model.category].empty,
            ...(model.category === "all" &&
            !tagHidesCategory &&
            !model.relatedTo
              ? {
                  description: `Files can be up to ${fileUploadLimit / 1024 ** 2} MiB each.`,
                }
              : {}),
            ...(model.relatedTo
              ? { clear: "relation" as const }
              : tagHidesCategory
                ? { clear: "tag" as const }
                : {}),
          },
  });
};

export const view = Submodel.defineView(
  (model: Model, inputs: Inputs, h: HtmlBuilder<Message>) => {
    const { category, categorySheet } = model;
    const { label } = fileCategories[category];
    const { screenSwitcher, selection, savedViewHref, scope } = inputs;
    const split = isWorkspaceSplit(model.layout);
    const listVisible = split || !selection;
    const scoped = selection?._tag === "Workspace" ? selection : null;
    const tags = sortedTags(model);
    const actions =
      selection?._tag === "Personal" ? [fileDetailActions(model, h)] : [];
    const triggerId = `${categorySheet.id}-button`;
    return workspace(
      {
        className: "tasks-workspace files-workspace",
        attributes: [
          h.Key("files-workspace"),
          h.OnMount(WatchWorkspaceWidth()),
        ],
        layout: split ? "split" : "stacked",
        hasSelection: !!selection,
        header: screenHeader(
          {
            screenSwitcher,
            title: listVisible ? label : undefined,
            navigation: [
              !listVisible
                ? screenHeaderBack(
                    {
                      href: savedViewHref?.() ?? fileCategoryHref(category),
                      label: savedViewHref
                        ? "Back to saved view"
                        : `Back to ${category === "all" ? "all files" : label}`,
                    },
                    h,
                  )
                : h.empty,
              h.div(
                [h.Class("workspace-drawer-trigger")],
                [
                  hosted(
                    Screen.Drawer({
                      category,
                      id: categorySheet.id,
                      triggerId,
                      open: categorySheet.isOpen,
                    }),
                    h,
                  ),
                  shellButton(
                    {
                      variant: "ghost",
                      size: "icon-sm",
                      ariaLabel: fileNavigationLabel,
                      attributes: [
                        h.Id(triggerId),
                        h.AriaExpanded(categorySheet.isOpen),
                      ],
                      dialogId: categorySheet.id,
                      onClick: toCategorySheetMessage(
                        Dialog.Message.RequestedOpen(),
                      ),
                      children: [shellIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                    },
                    h,
                  ),
                ],
              ),
            ],
            viewControls: listVisible
              ? [
                  ...((category !== "all" && !savedViewHref) ||
                  scope.workspaces.some(({ initial }) => initial)
                    ? [
                        hosted(filterScreen(model, scope), h),
                        inputs.relationFilter(),
                      ]
                    : []),
                  CollectionView.control(
                    {
                      id: "file-collection-view",
                      model: model.collectionView,
                      toParent: (message) =>
                        Message.GotCollectionView({ message }),
                      sorts: [
                        { value: "default", label: "Date added" },
                        { value: "updated", label: "Updated" },
                        { value: "title", label: "Name" },
                      ],
                      groupLabel: "Group by file type",
                      columns: optionalColumns(model.collectionView.grouped),
                    },
                    h,
                  ),
                  inputs.savedViews(),
                ]
              : undefined,
            endControls: [
              workspaceLayoutButton(
                model.layout,
                Message.ToggledSplitView(),
                h,
              ),
              ...(split ? [] : actions),
            ],
            feedback: [
              shellStatus(scope.loading ? "Loading files…" : null, h),
              h.p(
                [h.Role("status"), h.Class("workspace-header-progress")],
                model.request?.operation._tag === "Upload"
                  ? ["Uploading file…"]
                  : [],
              ),
              fileLoadError(model, h),
            ],
          },
          h,
        ),
        detailHeader:
          split && !scoped
            ? screenHeader({ pane: "detail", endControls: actions }, h)
            : h.empty,
        sidebar: {
          switcher: screenSwitcher,
          content: hosted(Screen.Categories({ category }), h),
        },
        dialog: scoped ? h.empty : deleteFileDialog(model, h),
        list: h.section(
          [
            h.Class("workspace-list file-list"),
            h.AriaLabel("File list"),
            h.Inert(!listVisible),
            h.Tabindex(-1),
            h.OnUnmount(Message.Unmounted()),
          ],
          [hosted(resultScreen(model, inputs, tags), h)],
        ),
        detail: scoped
          ? inputs.scopedDetail(scoped)
          : selection
            ? fileDetail(selection, model, inputs, h)
            : undefined,
      },
      h,
    );
  },
);
