import {
  ellipsisIconPaths,
  itemClassName,
  itemClassNames,
  trashIconPaths,
} from "@orumai/ui";
import { avatar, Checkbox, DropdownMenu, outlineIcon } from "@orumai/ui/effect";
import { Effect, Exit, Schema, Scope } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { itemTypes, ItemType } from "./vault-item-content.ts";
import { vaultFolderPaths, vaultItemPaths } from "./vault-item-icon.ts";

const actions = {
  edit: { label: "Edit", iconPaths: ["m4 16 12-12 4 4L8 20H4v-4Zm10-10 4 4"] },
  move: { label: "Move…", iconPaths: vaultFolderPaths },
  archive: {
    label: "Archive",
    iconPaths: ["M4 8h16v11H4zM3 4h18v4H3zM10 12h4"],
  },
  unarchive: {
    label: "Unarchive",
    iconPaths: ["M4 12v8h16v-8M12 15V4M8 8l4-4 4 4"],
  },
  trash: {
    label: "Move to Trash",
    iconPaths: trashIconPaths,
    destructive: true,
  },
  restore: { label: "Restore", iconPaths: ["M4 11a8 8 0 1 1 2 7M4 5v6h6"] },
  purge: {
    label: "Permanently delete",
    iconPaths: trashIconPaths,
    destructive: true,
  },
};
const RowAction = Schema.Literals([
  "edit",
  "move",
  "archive",
  "unarchive",
  "trash",
  "restore",
  "purge",
]);
type RowAction = typeof RowAction.Type;
const Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  type: ItemType,
  icon: Schema.NullOr(Schema.String),
  actions: Schema.Array(RowAction),
});
type Row = typeof Row.Type;

export const vaultRowActions = (
  view: "active" | "archive" | "trash",
  readable: boolean,
): readonly RowAction[] =>
  view === "trash"
    ? ["restore", "purge"]
    : [
        ...(readable ? ["edit" as const] : []),
        "move",
        view === "active" ? "archive" : "unarchive",
        "trash",
      ];

const rowEvents = {
  Open: { key: Schema.String },
  Selection: { key: Schema.String, checked: Schema.Boolean },
  Pick: { key: Schema.String, action: RowAction },
};
const RowEvent = UiSchema.TaggedEnum({ ...rowEvents, Ready: {} });
const Message = UiSchema.TaggedEnum({
  ...rowEvents,
  Ready: {},
  OpenMenu: { key: Schema.String },
  CloseMenu: { key: Schema.String },
});
type Message = typeof Message.Type;
const Ready = Mount.make("VaultItemListReady", {}, () => Effect.void);

const menuId = (key: string) => `vault-item-actions-${encodeURIComponent(key)}`;
const rowTriggerId = (key: string) => `${menuId(key)}-button`;
const rowLinkId = (key: string) => `${menuId(key)}-row-link`;
export const vaultRowCheckboxId = (key: string) => `vault-select-${key}`;
export const vaultRowFocus = (key: string) => {
  const trigger = document.getElementById(rowTriggerId(key));
  return trigger?.getClientRects().length
    ? trigger
    : document.getElementById(rowLinkId(key));
};

const rowView = (
  h: Html.H<Message>,
  row: Row,
  checked: boolean,
  menuOpen: boolean,
) => {
  const { id: key, title, type, icon } = row;
  const label = `Actions for ${title}`;
  return h.li
    .key(key)
    .attrs({
      "data-slot": "item",
      "data-variant": "default",
      "data-item-action-row": "",
    })
    .class(itemClassName())
    .children(
      h.span
        .attr("data-slot", "item-actions")
        .class(itemClassNames.actions)
        .children(
          Checkbox(h, {
            key,
            props: {
              controlId: vaultRowCheckboxId(key),
              label: `Select ${title}`,
              hideLabel: true,
              checked,
              disabled: false,
              accent: null,
            },
            onEmit: {
              Toggled: ({ checked }) => Message.Selection({ key, checked }),
            },
          }),
        ),
      h.button
        .id(rowLinkId(key))
        .attrs({ type: "button", value: key, "data-slot": "item-link" })
        .class(`vault-row ${itemClassNames.button}`)
        .on("click", Message.Open({ key }))
        .children(
          h.span
            .attr("data-slot", "item-media")
            .class(`vault-item-icon ${itemClassNames.media}`)
            .children(
              avatar(
                h,
                {
                  variant: "square",
                  src: icon,
                  fallback: outlineIcon(h, vaultItemPaths[type]),
                },
                key,
              ),
            ),
          h.span
            .attr("data-slot", "item-content")
            .class(itemClassNames.content)
            .children(
              h.span
                .attr("data-slot", "item-title")
                .class(itemClassNames.title)
                .children(title),
              h.span
                .attr("data-slot", "item-description")
                .class(itemClassNames.description)
                .children(itemTypes[type].label),
            ),
        ),
      h.div
        .attr("data-slot", "item-actions")
        .class(`vault-row-menu ${itemClassNames.actions}`)
        .children(
          DropdownMenu(h, {
            key,
            props: {
              menuId: menuId(key),
              label,
              content: {
                items: row.actions.map((action) => ({
                  action,
                  ...actions[action],
                })),
                options: { align: "end" },
              },
              triggers: [
                { id: rowTriggerId(key), label, iconPaths: ellipsisIconPaths },
              ],
              contextLabel: null,
              rowLinkId: rowLinkId(key),
              hideRowTrigger: true,
              open: menuOpen,
              triggerSize: "icon",
            },
            onEmit: {
              Opened: () => Message.OpenMenu({ key }),
              Closed: () => Message.CloseMenu({ key }),
              Picked: ({ action }) => {
                const allowed = row.actions.find(
                  (candidate) => candidate === action,
                );
                return allowed && Message.Pick({ key, action: allowed });
              },
              Submenu: () => undefined,
            },
          }),
        ),
    );
};

const VaultItemList = Html.component({
  name: "VaultItemList",
  props: Schema.Struct({
    rows: Schema.Array(Row),
    selected: Schema.Array(Schema.String),
  }),
  model: Schema.NullOr(Schema.String),
  message: Message,
  events: RowEvent,
}).make({
  init: () => null,
  update: {
    Ready: ($, event) => $.emit(event),
    Open: ($, event) => $.emit(event),
    Selection: ($, event) => $.emit(event),
    Pick: ($, event) => $.emit(event),
    OpenMenu: (_, { key }) => key,
    CloseMenu: ($, { key }) => ($.model === key ? null : $.model),
  },
  view: (h, openMenu) => {
    const selected = new Set(h.props.selected);
    return h.ul
      .class(`vault-items ${itemClassNames.group}`)
      .attrs({ "data-slot": "item-group", role: "list" })
      .onMount(Ready().pipe(Mount.map(() => Message.Ready())))
      .children(
        ...h.props.rows.map((row) =>
          rowView(h, row, selected.has(row.id), openMenu === row.id),
        ),
      );
  },
});

export const mountVaultItemList = (
  container: HTMLElement,
  rows: readonly Row[],
  selected: ReadonlySet<string>,
  onRowEvent: (event: Exclude<typeof RowEvent.Type, { _tag: "Ready" }>) => void,
  onReady: () => void,
) => {
  const scope = Scope.makeUnsafe();
  const root = Effect.runSync(
    BrowserHost.mountEffect(
      VaultItemList,
      { rows, selected: [...selected] },
      container,
      {
        head: false,
        onEmit: (event) => {
          if (event._tag === "Ready") onReady();
          else onRowEvent(event);
        },
      },
    ).pipe(Scope.provide(scope)),
  );
  return {
    setSelection: (selection: ReadonlySet<string>) =>
      root.setProps({ rows, selected: [...selection] }),
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};
