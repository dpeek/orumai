import {
  alert,
  alertDialog,
  button,
  Dialog,
  DropdownMenu,
  editIconPaths,
  field,
  input,
  ItemActionMenu,
  navigationDrawer,
  navigationLinks,
  outlineIcon,
  plusIconPaths,
  searchIconPaths,
  sidebarGroup,
  trashIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemIcons } from "./item-detail.ts";
import type { ItemSource } from "./item-sync-contract.ts";
import {
  isPersonalView,
  savedViewHref,
  sameDefinition,
  scopeSearchView,
  viewNameLimit,
  type SavedView,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import {
  addViewId,
  menu,
  Message,
  nameId,
  toDialog,
  toSheet,
  type Model,
  type Surface,
} from "./saved-views.ts";
import { searchPath, selectedSearchTypes } from "./search-contract.ts";
import {
  addSavedViewButton,
  savedViewActions,
  savedViewRows,
} from "./view-navigation.ts";

const bookmark = itemIcons.view;
const check = ["m5 12 4 4L19 6"];
const menuId = "saved-views";
const titles = {
  Create: "Save as new view",
  Save: "Save changes",
  Rename: "Rename view",
};

const errorMessage = ({ draft, error }: Model) => {
  switch (error) {
    case "invalid":
      return `Enter a view name of up to ${viewNameLimit} characters.`;
    case "filters":
      return "Some filters are unavailable in this workspace. Reopen the view and check its filters.";
    case "conflict":
      return draft?._tag === "Delete"
        ? "This view changed or was deleted. Reopen it before deleting."
        : "This view changed or was deleted. Save your settings as a new view or reopen the latest version.";
    case "offline":
      return "You’re offline. Reconnect and try again.";
    case "failed":
      return draft?._tag === "Delete"
        ? "Could not delete this view. Try again."
        : "Could not save this view. Try again.";
    case null:
      return null;
  }
};

const dialog = <ParentMessage>(
  model: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  deleteTriggerId = DropdownMenu.buttonId(menuId),
) => {
  const { draft, name, error } = model;
  const pending = model.pending !== null;
  const toParentMessage = (message: typeof Dialog.Message.Type) =>
    toParent(toDialog(message));
  const message = errorMessage(model);
  const submit = toParent(Message.Submit());
  if (draft?._tag === "Delete")
    return alertDialog(
      {
        id: "saved-view-delete-dialog",
        triggerId: deleteTriggerId,
        open: model.deleteDialogOpen,
        title: "Delete view?",
        description: `Deleting “${draft.view.name}” keeps all its items.`,
        confirmLabel: "Delete view",
        pendingLabel: "Deleting…",
        pending,
        disabled: error === "conflict",
        error: message,
        onConfirm: () => submit,
        onDismiss: () => toParent(Message.DismissedDeleteDialog()),
        onClosed: () => toParent(Message.ClosedDeleteDialog()),
      },
      h,
    );

  const editingName = draft?._tag !== "Save";
  const invalid = error === "invalid";
  const errorId = "saved-view-error";
  return Dialog.view(
    {
      model: model.dialog,
      title:
        draft?._tag === "Create" && draft.source?.name
          ? `Save view to ${draft.source.name}`
          : draft
            ? titles[draft._tag]
            : titles.Create,
      pending,
      showCloseButton: !pending,
      toParentMessage,
      content: (initialFocus) =>
        h.form(
          [h.Class("saved-view-form"), h.OnSubmit(submit)],
          [
            editingName
              ? field(
                  "View name",
                  input<ParentMessage>(
                    [
                      ...initialFocus,
                      h.Id(nameId),
                      h.Type("text"),
                      h.Required(true),
                      h.Maxlength(viewNameLimit),
                      h.Readonly(pending),
                      h.Value(name),
                      h.AriaInvalid(invalid),
                      ...(invalid ? [h.AriaDescribedBy(errorId)] : []),
                      h.OnInput((name) =>
                        toParent(Message.ChangedName({ name })),
                      ),
                    ],
                    h,
                  ),
                  h,
                )
              : h.empty,
            alert(
              {
                message,
                messageId: errorId,
                announcement: "alert",
                severity: "error",
              },
              h,
            ),
            Dialog.footer(
              [
                button(
                  {
                    variant: "ghost",
                    attributes: editingName ? [] : initialFocus,
                    disabled: pending,
                    onClick: toParentMessage(Dialog.Message.RequestedClose()),
                    children: ["Cancel"],
                  },
                  h,
                ),
                button(
                  {
                    type: "submit",
                    disabled: pending,
                    focusableWhenDisabled: true,
                    attributes: [h.AriaBusy(pending)],
                    children: [
                      pending
                        ? "Saving…"
                        : error === "conflict"
                          ? "Save as new view…"
                          : editingName
                            ? "Save"
                            : "Try again",
                    ],
                  },
                  h,
                ),
              ],
              h,
            ),
          ],
        ),
    },
    h,
  );
};

type ViewProps<ParentMessage> = {
  model: Model;
  accountId: string;
  workspaceId?: string;
  views: readonly SavedView[];
  active: SavedView | null;
  definition: SavedViewDefinition;
  toParentMessage: (message: Message) => ParentMessage;
};

export const searchNavigation = <ParentMessage>(
  {
    model,
    accountId,
    workspaceId,
    views,
    active,
    definition,
    workspaceSources,
    toParentMessage: send,
    cancel,
    filterSections,
  }: ViewProps<ParentMessage> & {
    cancel: ParentMessage;
    workspaceSources: readonly ItemSource[];
    filterSections: (surface: Surface) => readonly Html[];
  },
  h: HtmlBuilder<ParentMessage>,
) => {
  const { sheet, menus, pending, draft } = model;
  const disabled = pending !== null;
  const dirty = active && !sameDefinition(active.definition, definition);
  const label = "Search navigation";
  const triggerId = `${sheet.id}-button`;
  const sheetMessage = (message: typeof Dialog.Message.Type) =>
    send(toSheet(message));
  const activeSource = workspaceSources.find(
    (source) => source.workspaceId === active?.workspaceId,
  );
  const editable = !active?.workspaceId || activeSource?.writable === true;
  const saved = views.filter((view) => view.definition.source === "search");
  const selectedTypes =
    definition.source === "search" ? selectedSearchTypes(definition.query) : [];
  const mailOnly = selectedTypes.length === 1 && selectedTypes[0] === "mail";
  const rows = (surface: Surface, source?: ItemSource) =>
    savedViewRows(
      {
        menu: menus[surface],
        actions: menu,
        surface,
        rows: saved
          .filter((row) => row.workspaceId === source?.workspaceId)
          .map((row) => {
            const id = savedViewHref(row);
            const current = !!active && savedViewHref(active) === id;
            const view = current ? active : row;
            return {
              id,
              name: view.name,
              href: savedViewHref(view, workspaceId),
              current,
              disabled,
              readOnly: !!source && !source.writable,
              toMenu: (message: ItemActionMenu.Message) =>
                send(
                  Message.GotMenu({
                    surface,
                    message,
                    accountId,
                    view,
                    ...(source ? { source } : {}),
                    definition: current ? definition : view.definition,
                  }),
                ),
            };
          }),
      },
      h,
    );
  const navigation = (surface: Surface) =>
    navigationLinks(
      {
        label,
        variant: "sidebar",
        destinations: [
          {
            href: searchPath,
            label: "All items",
            icon: outlineIcon(h, searchIconPaths),
            current: !active,
          },
        ],
        additionalContent: h.div(
          [h.Class("workspace-sidebar-groups")],
          [
            ...filterSections(surface),
            sidebarGroup(
              {
                label: "Personal views",
                action: addSavedViewButton(
                  {
                    id: addViewId(surface),
                    disabled,
                    onClick: send(
                      Message.Create({ accountId, definition, untitled: true }),
                    ),
                  },
                  h,
                ),
                content: rows(surface),
              },
              h,
            ),
            ...workspaceSources.flatMap((source) => {
              const {
                name = source.workspaceId,
                workspaceId,
                writable,
              } = source;
              if (
                definition.source !== "search" ||
                (!writable &&
                  !saved.some((view) => view.workspaceId === workspaceId))
              )
                return [];
              return [
                sidebarGroup(
                  {
                    label: `${name} views`,
                    action:
                      writable && !mailOnly
                        ? addSavedViewButton(
                            {
                              id: addViewId(surface, workspaceId),
                              label: `Add saved view to ${name}`,
                              disabled,
                              onClick: send(
                                Message.Create({
                                  accountId,
                                  source,
                                  definition: scopeSearchView(
                                    definition,
                                    workspaceId,
                                  ),
                                }),
                              ),
                            },
                            h,
                          )
                        : h.empty,
                    content: rows(surface, source),
                  },
                  h,
                ),
              ];
            }),
          ],
        ),
      },
      h,
    );

  const controls =
    active && dirty
      ? savedViewActions(
          {
            disabled,
            saving: disabled && draft?._tag === "Save",
            save:
              editable &&
              isPersonalView(active.definition) === isPersonalView(definition)
                ? send(
                    Message.Save({
                      accountId,
                      view: active,
                      definition,
                      ...(activeSource ? { source: activeSource } : {}),
                    }),
                  )
                : undefined,
            cancel,
          },
          h,
        )
      : [];
  return {
    controls,
    navigation: [
      h.div(
        [h.Class("workspace-drawer-trigger")],
        [
          button(
            {
              variant: "ghost",
              size: "icon-sm",
              ariaLabel: label,
              attributes: [h.Id(triggerId), h.AriaExpanded(sheet.isOpen)],
              dialogId: sheet.id,
              onClick: sheetMessage(Dialog.Message.RequestedOpen()),
              children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
            },
            h,
          ),
        ],
      ),
    ],
    sidebar: navigation("sidebar"),
    sheet: navigationDrawer(
      {
        model: sheet,
        triggerId,
        title: label,
        content: navigation("sheet"),
        toParentMessage: sheetMessage,
      },
      h,
    ),
    dialog: h.div(
      [],
      [
        visuallyHiddenStatus(
          disabled ? "Saving view…" : dirty ? "Unsaved view changes" : null,
          h,
        ),
        dialog(
          model,
          send,
          h,
          draft?._tag === "Delete"
            ? ItemActionMenu.triggerId(
                menus[sheet.isOpen ? "sheet" : "sidebar"].id,
                savedViewHref(draft.view),
              )
            : undefined,
        ),
      ],
    ),
  };
};

export const control = <ParentMessage>(
  {
    model,
    accountId,
    source,
    collectionType,
    workspaceId,
    views,
    active,
    definition,
    toParentMessage,
  }: ViewProps<ParentMessage> & {
    source: "search" | "files";
    collectionType: "tasks" | "files" | "links" | null;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const dirty = active && !sameDefinition(active.definition, definition);
  const canSave =
    dirty && isPersonalView(active.definition) === isPersonalView(definition);
  const saving =
    model.pending !== null && !model.dialog.isOpen && !model.deleteDialogOpen;
  const saved = views.filter((view) => {
    const definition = view.definition;
    if (collectionType === "tasks" && definition.source === "tasks")
      return true;
    if (collectionType === "files" && definition.source === "files")
      return true;
    return definition.source === source;
  });
  const hrefFor = (view: SavedView) => savedViewHref(view, workspaceId);
  const select = (action: string): Message => {
    if (action === "create") return Message.Create({ accountId, definition });
    if (active) {
      const args = { accountId, view: active, definition };
      if (action === "save" && canSave) return Message.Save(args);
      if (action === "rename") return Message.Rename(args);
      if (action === "delete") return Message.Delete(args);
    }
    return Message.ChangedOpen({ open: false });
  };
  return h.div(
    [h.Class("saved-views-control")],
    [
      DropdownMenu.actionMenu(
        {
          id: menuId,
          label: "Saved views",
          align: "end",
          open: model.open,
          disabled: saving,
          triggers: [
            {
              label: "Saved views",
              title: active
                ? `Saved views · ${active.name}${dirty ? " (unsaved changes)" : ""}`
                : "Saved views",
              iconPaths: bookmark,
              ...(active
                ? {
                    text: saving
                      ? "Saving…"
                      : `${dirty ? "* " : ""}${active.name}`,
                    textClassName: "saved-views-name",
                  }
                : {}),
            },
          ],
          groups: [{ id: "views", label: "Saved views" }],
          items: [
            ...saved.map((view) => ({
              action: hrefFor(view),
              label: view.name,
              href: hrefFor(view),
              group: "views",
              closeOnClick: true,
              ...(active && hrefFor(active) === hrefFor(view)
                ? { iconPaths: check }
                : {}),
            })),
            ...(canSave
              ? [
                  {
                    action: "save",
                    label: "Save changes",
                    iconPaths: bookmark,
                    separatorBefore: true,
                  },
                ]
              : []),
            {
              action: "create",
              label: "Save as new view…",
              iconPaths: plusIconPaths,
              separatorBefore: !dirty,
            },
            ...(active
              ? [
                  {
                    action: "rename",
                    label: "Rename…",
                    iconPaths: editIconPaths,
                  },
                  {
                    action: "delete",
                    label: "Delete…",
                    destructive: true,
                    iconPaths: trashIconPaths,
                  },
                ]
              : []),
          ],
          onOpenChange: (event) =>
            toParentMessage(
              Message.ChangedOpen({ open: event._tag === "Opened" }),
            ),
          onPick: (action) => toParentMessage(select(action)),
        },
        h,
      ),
      visuallyHiddenStatus(
        saving ? "Saving view…" : dirty ? "Unsaved view changes" : null,
        h,
      ),
      dialog(model, toParentMessage, h),
    ],
  );
};
