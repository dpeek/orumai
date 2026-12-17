import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema, Stream, Struct } from "effect";
import { Component, Mount, UiSchema, View } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Menu as EffectMenu, MenuProps } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { SmallAvatar, smallAvatar } from "./avatar.ts";
import { badgeClassName } from "./badge.ts";
import {
  Model,
  Message,
  init,
  buttonId,
  createUpdate,
} from "./dropdown-menu-state.ts";
import { buttonClassName } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { popupListStyles, popupSearchStyles } from "./popup-list.ts";
import { searchIconPaths } from "./icons.ts";
import {
  popupEntranceClassName,
  popupSurfaceClassName,
} from "./popup-surface.ts";
import { controls } from "./tokens.stylex.ts";

export { Model, Message, init, buttonId } from "./dropdown-menu-state.ts";

const itemIconWidth = "1rem";
const checkIconPaths = ["m5 12 4 4L19 6"];
const triggerChevronPaths = ["m6 9 6 6 6-6"];
const secondaryText = `color-mix(in srgb, ${controls.mutedForeground} 92%, ${controls.popover})`;
const destructiveHighlight = `color-mix(in srgb, ${controls.destructive} 12%, transparent)`;

const styles = stylex.create({
  root: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.25rem",
  },
  effectPanel: { position: "relative", padding: 0 },
  scroll: {
    boxSizing: "border-box",
    maxBlockSize: "max(0px, calc(var(--available-height, 100dvh) - 2px))",
    overflowY: "auto",
  },
  header: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "0.125rem",
    padding: "0.5rem",
    minInlineSize: "min(14.5rem, calc(100vw - 3rem))",
    maxInlineSize: "20rem",
    fontSize: "0.875rem",
    fontWeight: 500,
  },
  description: { color: secondaryText, fontSize: "0.75rem", fontWeight: 400 },
  inPlace: { position: "relative" },
  inlinePositioner: { zIndex: 50 },
  effectItem: {
    justifyContent: "space-between",
    gap: "1rem",
    color: "inherit",
    textDecoration: "none",
  },
  itemWithIndicatorColumn: {
    display: "grid",
    gridTemplateColumns: `minmax(0, 1fr) minmax(${itemIconWidth}, auto)`,
    columnGap: "0.5rem",
  },
  contextTrigger: {
    padding: "0.5rem",
    borderRadius: controls.radius,
    backgroundColor: controls.hover,
    cursor: "context-menu",
  },
  openGhostTrigger: {
    backgroundColor: { ":is([data-open], [data-popup-open])": controls.hover },
  },
  triggerChevron: { flexShrink: 0, color: controls.mutedForeground },
  badgedTrigger: { display: "inline-flex", position: "relative" },
  triggerBadge: {
    position: "absolute",
    insetBlockStart: "-0.5rem",
    insetInlineStart: "0.625rem",
    pointerEvents: "none",
  },
  backdrop: { position: "fixed", inset: 0, zIndex: 49 },
  topLayer: {
    borderStyle: "none",
    padding: 0,
    backgroundColor: "transparent",
    overflow: "visible",
  },
  effectPositioner: {
    // Effect UI can position the popup absolutely when a viewport flips.
    width: "var(--positioner-width, auto)",
    height: "var(--positioner-height, auto)",
  },
  panel: {
    zIndex: 50,
    boxSizing: "border-box",
    inlineSize: "max-content",
    maxInlineSize: "min(100%, calc(100vw - 1rem))",
    fontWeight: 400,
    textAlign: "start",
    userSelect: "none",
  },
  item: {
    display: "flex",
    alignItems: "center",
  },
  label: {
    display: "inline-flex",
    alignItems: "center",
    minInlineSize: 0,
    gap: "0.5rem",
  },
  labelWithIconColumn: {
    display: "inline-grid",
    gridTemplateColumns: `${itemIconWidth} minmax(0, 1fr)`,
  },
  labelWithAvatarColumn: { gridTemplateColumns: "1.25rem minmax(0, 1fr)" },
  labelText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  labelTextAfterIcon: { gridColumn: 2 },
  shortcut: {
    flexShrink: 0,
    justifySelf: "end",
    color: secondaryText,
    fontSize: "0.75rem",
    lineHeight: "1rem",
    letterSpacing: "0.02em",
    whiteSpace: "nowrap",
  },
  indicator: {
    display: "inline-flex",
    inlineSize: itemIconWidth,
    flexShrink: 0,
    justifyContent: "center",
  },
  selectionIndicator: { visibility: { ":is([data-unchecked])": "hidden" } },
  selectionEnd: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.5rem",
    flexShrink: 0,
    justifySelf: "end",
  },
  rowTrigger: { display: { "@media not (any-pointer: coarse)": "none" } },
  rowContext: { position: "fixed", pointerEvents: "none", opacity: 0 },
  highlighted: {
    backgroundColor: { ":is([data-highlighted])": controls.hover },
  },
  current: { backgroundColor: controls.selected },
  destructiveHighlighted: {
    backgroundColor: { ":is([data-highlighted])": destructiveHighlight },
  },
  disabled: { opacity: 0.5, cursor: "default" },
  destructive: { color: controls.destructive },
});

const nativeClassNames = {
  layer: stylex.props(styles.topLayer).className ?? "",
  positioner:
    stylex.props(styles.topLayer, styles.effectPositioner).className ?? "",
  panel: `${popupSurfaceClassName} ${popupEntranceClassName} ${stylex.props(styles.panel, styles.effectPanel, focusRingStyles.inset).className ?? ""}`,
  scroll: stylex.props(styles.scroll, popupListStyles.inset).className ?? "",
  separator: stylex.props(popupListStyles.separator).className ?? "",
};

export type Item<Action extends string> = Readonly<{
  action: Action;
  label: string;
  iconPaths?: readonly string[];
  iconClassName?: string;
  avatar?: typeof SmallAvatar.Type;
  group?: string;
  disabled?: boolean;
  destructive?: boolean;
}>;

const MenuOptions = Schema.Struct(
  Struct.omit(MenuProps.fields, ["id", "items", "open", "parentItem", "query"]),
);
const Group = Schema.Struct({
  id: Schema.String,
  label: Schema.optionalKey(Schema.String),
  radio: Schema.optionalKey(Schema.Boolean),
});
const Shortcut = Schema.Struct({
  keys: Schema.String,
  keycaps: Schema.NonEmptyArray(Schema.String),
});
const Header = Schema.Struct({
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
const Entry = Schema.Struct({
  action: Schema.String,
  label: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  keywords: Schema.optionalKey(Schema.Array(Schema.String)),
  iconPaths: Schema.optionalKey(Schema.Array(Schema.String)),
  iconClassName: Schema.optionalKey(Schema.String),
  avatar: Schema.optionalKey(SmallAvatar),
  disabled: Schema.optionalKey(Schema.Boolean),
  destructive: Schema.optionalKey(Schema.Boolean),
  href: Schema.optionalKey(Schema.String),
  current: Schema.optionalKey(Schema.Boolean),
  selection: Schema.optionalKey(Schema.Literals(["checkbox", "radio"])),
  checked: Schema.optionalKey(Schema.Boolean),
  closeOnClick: Schema.optionalKey(Schema.Boolean),
  group: Schema.optionalKey(Schema.String),
  separatorBefore: Schema.optionalKey(Schema.Boolean),
  shortcut: Schema.optionalKey(Shortcut),
});
type Entry = typeof Entry.Type & { readonly submenu?: MenuContent };
type MenuContent = {
  readonly items: readonly Entry[];
  readonly header?: typeof Header.Type;
  readonly groups?: readonly (typeof Group.Type)[];
  readonly options?: typeof MenuOptions.Type;
  readonly searchLabel?: string;
  readonly emptyMessage?: string;
};
const MenuContent: Schema.Codec<MenuContent, MenuContent> = Schema.suspend(() =>
  Schema.Struct({
    header: Schema.optionalKey(Header),
    items: Schema.Array(
      Schema.Struct({
        ...Entry.fields,
        submenu: Schema.optionalKey(MenuContent),
      }),
    ),
    groups: Schema.optionalKey(Schema.Array(Group)),
    options: Schema.optionalKey(MenuOptions),
    searchLabel: Schema.optionalKey(Schema.String),
    emptyMessage: Schema.optionalKey(Schema.String),
  }),
);

const ButtonTrigger = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  label: Schema.String,
  text: Schema.optionalKey(Schema.String),
  textClassName: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  chevron: Schema.optionalKey(Schema.Boolean),
  badge: Schema.optionalKey(Schema.String),
  iconPaths: Schema.optionalKey(Schema.Array(Schema.String)),
  className: Schema.optionalKey(Schema.String),
  iconClassName: Schema.optionalKey(Schema.String),
  avatar: Schema.optionalKey(SmallAvatar),
  variant: Schema.optionalKey(Schema.Literals(["primary", "ghost", "quiet"])),
  disabled: Schema.optionalKey(Schema.Boolean),
  openOnHover: Schema.optionalKey(Schema.Boolean),
  delay: Schema.optionalKey(Schema.Number),
  closeDelay: Schema.optionalKey(Schema.Number),
  finalFocus: Schema.optionalKey(Schema.Boolean),
});

const Picked = {
  action: Schema.String,
  checked: Schema.optionalKey(Schema.Boolean),
};
const ActionEvents = UiSchema.TaggedEnum({
  Picked,
  Opened: {},
  Submenu: { action: Schema.String },
  Closed: { focusLeft: Schema.Boolean },
});

const actionElement = CustomElement.define({
  tag: "orumai-action-menu",
  properties: {
    menuId: Schema.String,
    label: Schema.String,
    content: MenuContent,
    triggers: Schema.Array(ButtonTrigger),
    contextLabel: Schema.NullOr(Schema.String),
    rowLinkId: Schema.NullOr(Schema.String),
    hideRowTrigger: Schema.Boolean,
    open: Schema.NullOr(Schema.Boolean),
    triggerSize: Schema.Literals(["icon", "icon-sm", "icon-xs"]),
  },
  events: {
    picked: ActionEvents.cases.Picked,
    opened: ActionEvents.cases.Opened,
    submenu: ActionEvents.cases.Submenu,
    closed: ActionEvents.cases.Closed,
  },
});

const ActionProps = Schema.Struct(actionElement.properties);
const ActionMessage = UiSchema.TaggedEnum({
  Opened: {
    id: Schema.String,
    parentAction: Schema.optionalKey(Schema.String),
  },
  Closed: {
    id: Schema.String,
    focusLeft: Schema.Boolean,
    notify: Schema.Boolean,
  },
  QueryChanged: { id: Schema.String, query: Schema.String },
  Picked: { ...Picked, closes: Schema.Boolean },
  SettledClosed: {},
});
type ActionMessage = typeof ActionMessage.Type;

const BindRowContext = Mount.makeStream(
  "BindDropdownRowContext",
  { args: { rowLinkId: Schema.String } },
  (proxy: HTMLDivElement, { rowLinkId }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const link = proxy.ownerDocument.getElementById(rowLinkId);
          const row = link?.closest("[data-item-action-row]");
          if (!link || !row) return undefined;
          const listeners = new AbortController();
          const options = { signal: listeners.signal };
          const enabled = () => !proxy.hasAttribute("data-context-disabled");
          const openAtPointer = (event: Event) => {
            if (
              !(event instanceof MouseEvent) ||
              event.button !== 2 ||
              proxy.contains(event.target as Node) ||
              !enabled()
            )
              return;
            event.preventDefault();
            link.focus({ preventScroll: true });
            proxy.dispatchEvent(
              new PointerEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                button: 2,
                pointerType: "mouse",
                clientX: event.clientX,
                clientY: event.clientY,
              }),
            );
          };
          const openAtLink = (event: KeyboardEvent) => {
            if (
              event.isComposing ||
              !enabled() ||
              (event.key !== "ContextMenu" &&
                (event.key !== "F10" || !event.shiftKey))
            )
              return;
            event.preventDefault();
            // The hidden context trigger uses the row link's bounds for keyboard placement.
            const { x, y, width, height } = link.getBoundingClientRect();
            Object.assign(proxy.style, {
              left: `${x}px`,
              top: `${y}px`,
              width: `${width}px`,
              height: `${height}px`,
            });
            proxy.dispatchEvent(
              new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: event.key,
                shiftKey: event.shiftKey,
              }),
            );
          };
          row.addEventListener("contextmenu", openAtPointer, options);
          link.addEventListener("keydown", openAtLink, options);
          return listeners;
        }),
        (listeners) => Effect.sync(() => listeners?.abort()),
      ),
    ),
);

const menuIcon = <Message>(
  h: EffectHtml.H<Message>,
  paths: readonly string[],
  size: string,
) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(...paths.map((path) => h.path.attr("d", path)));

const sameMenuTree = (id: string, root: string) =>
  id === root || id.startsWith(root + "/");

const menuSections = (items: readonly Entry[]) => {
  const sections: { group: string | undefined; entries: Entry[] }[] = [];
  for (const item of items) {
    const last = sections.at(-1);
    if (last && last.group === item.group) last.entries.push(item);
    else sections.push({ group: item.group, entries: [item] });
  }
  return sections;
};

export const ActionMenu = EffectHtml.component({
  name: "OrumaiActionMenu",
  props: ActionProps,
  model: Schema.Struct({
    openMenus: Schema.Array(Schema.String),
    queries: Schema.Record(Schema.String, Schema.String),
    pendingAction: Schema.NullOr(Schema.Struct(Picked)),
  }),
  message: ActionMessage,
  events: ActionEvents,
}).make({
  init: () => ({ openMenus: [], queries: {}, pendingAction: null }),
  onPropsChange: (props, previous) =>
    props.open === false && previous.open === true
      ? ActionMessage.Closed({
          id: props.menuId,
          focusLeft: false,
          notify: false,
        })
      : undefined,
  update: {
    Opened: ($, { id, parentAction }) => {
      if ($.model.pendingAction || $.model.openMenus.includes(id))
        return $.model;
      const next = $.evolve({ openMenus: [...$.model.openMenus, id] });
      if (parentAction !== undefined)
        return next.emit(ActionEvents.Submenu({ action: parentAction }));
      return id === $.props.menuId && $.props.open !== null
        ? next.emit(ActionEvents.Opened())
        : next;
    },
    Closed: ($, { id, focusLeft, notify }) => {
      const next = $.evolve({
        openMenus: $.model.openMenus.filter((menu) => !sameMenuTree(menu, id)),
        queries: Object.fromEntries(
          Object.entries($.model.queries).filter(
            ([menu]) => !sameMenuTree(menu, id),
          ),
        ),
      });
      return notify && id === $.props.menuId && $.props.open !== null
        ? next.emit(ActionEvents.Closed({ focusLeft }))
        : next;
    },
    QueryChanged: ($, { id, query }) =>
      $.evolve({ queries: { ...$.model.queries, [id]: query } }),
    Picked: ($, { action, checked, closes }) => {
      const selection = {
        action,
        ...(checked === undefined ? {} : { checked }),
      };
      return closes
        ? $.evolve({ pendingAction: selection })
        : $.emit(ActionEvents.Picked(selection));
    },
    SettledClosed: ($) => {
      const action = $.model.pendingAction;
      // Let the root menu release focus and the top layer before opening a dialog.
      return action === null
        ? $.model
        : $.evolve({ pendingAction: null }).emit(ActionEvents.Picked(action));
    },
  },
  view: (h, model) => {
    const {
      menuId,
      label,
      content,
      triggers,
      contextLabel,
      triggerSize,
      rowLinkId,
      hideRowTrigger,
      open,
    } = h.props;
    const contextId = `${menuId}-context`;
    type Parts = Component.Headless.Parts<typeof EffectMenu>;
    type Child = View.Content<ActionMessage>;
    const separator = (parts: Parts) =>
      parts.separator(h.div.class(nativeClassNames.separator));
    const drawMenu = (
      id: string,
      label: string,
      spec: MenuContent,
      parent?: {
        parts: Parts;
        item: Entry;
        triggerClassName: string;
        triggerLabel: Child;
      },
    ): Child => {
      const searchLabel = spec.searchLabel;
      const query = model.queries[id] ?? "";
      const menuOpen =
        parent || open === null ? model.openMenus.includes(id) : open;
      const firstDestructive = spec.items.find((item) => item.destructive);
      const hasIndicators = spec.items.some(
        (item) => item.submenu || (item.href === undefined && item.selection),
      );
      const hasAvatars = spec.items.some((item) => item.avatar !== undefined);
      const hasLeadingIcons =
        hasAvatars || spec.items.some((item) => item.iconPaths?.length);
      const rowClass = (item: Entry) =>
        stylex.props(
          styles.item,
          popupListStyles.item,
          styles.effectItem,
          focusRingStyles.inset,
          rowLinkId !== null && popupListStyles.touchItem,
          hasIndicators && styles.itemWithIndicatorColumn,
          item.current && styles.current,
          item.destructive ? styles.destructiveHighlighted : styles.highlighted,
          item.disabled && styles.disabled,
          item.destructive && styles.destructive,
        ).className ?? "";
      const rowLabel = (item: Entry) =>
        h.span
          .class(
            stylex.props(
              styles.label,
              hasLeadingIcons && styles.labelWithIconColumn,
              hasAvatars && styles.labelWithAvatarColumn,
            ).className ?? "",
          )
          .children(
            item.avatar
              ? menuOpen && smallAvatar(h, item.avatar, `item-${item.action}`)
              : item.iconPaths?.length
                ? menuIcon(h, item.iconPaths, "16").class(
                    item.iconClassName ?? "",
                  )
                : undefined,
            h.span
              .class(
                stylex.props(
                  styles.labelText,
                  hasLeadingIcons && styles.labelTextAfterIcon,
                ).className ?? "",
              )
              .children(item.label),
          );
      const trailing = (item: Entry) =>
        item.detail
          ? h.span
              .class(stylex.props(styles.description).className ?? "")
              .children(item.detail)
          : item.shortcut &&
            h.span
              .class(stylex.props(styles.shortcut).className ?? "")
              .attrs({
                "aria-hidden": "true",
                "data-slot": "dropdown-menu-shortcut",
                dir: "ltr",
              })
              .children(item.shortcut.keycaps.join(" "));
      const row = (parts: Parts, item: Entry): Child => {
        if (item.submenu) {
          return drawMenu(
            id + "/" + encodeURIComponent(item.action),
            item.label,
            item.submenu,
            {
              parts,
              item,
              triggerClassName: rowClass(item),
              triggerLabel: rowLabel(item),
            },
          );
        }

        const attrs = {
          "aria-keyshortcuts": item.shortcut?.keys,
          "data-slot": "dropdown-menu-item",
        };
        const itemOptions = {
          value: item.action,
          closeOnClick: item.closeOnClick,
        };
        const element = h.div.class(rowClass(item)).attrs(attrs);
        if (item.href !== undefined)
          return parts
            .linkItem({
              ...itemOptions,
              element: h.a.class(rowClass(item)).attrs({
                ...attrs,
                href: item.href,
                "aria-current": item.current ? "page" : undefined,
              }),
            })
            .children(rowLabel(item), trailing(item));
        if (item.selection) {
          const selected = { element, ...itemOptions };
          const indicator = {
            value: item.action,
            keepMounted: true,
            element: h.span
              .class(
                stylex.props(styles.indicator, styles.selectionIndicator)
                  .className ?? "",
              )
              .children(menuIcon(h, checkIconPaths, "16")),
          };
          const isRadio = item.selection === "radio";
          return (
            isRadio ? parts.radioItem(selected) : parts.checkboxItem(selected)
          ).children(
            rowLabel(item),
            h.span
              .class(stylex.props(styles.selectionEnd).className ?? "")
              .children(
                trailing(item),
                isRadio
                  ? parts.radioItemIndicator(indicator)
                  : parts.checkboxItemIndicator(indicator),
              ),
          );
        }
        return parts
          .item({ ...itemOptions, element })
          .children(rowLabel(item), trailing(item));
      };
      return EffectMenu(h, {
        key: id,
        props: {
          sideOffset: parent ? -2 : 4,
          // Align the first submenu row with its trigger, inside the panel border and padding.
          alignOffset: parent ? -5 : 0,
          ...spec.options,
          id,
          open: menuOpen,
          parentItem: parent?.item.action,
          query: searchLabel ? query : undefined,
          items: spec.items.map(
            ({ action, label, keywords, disabled, checked }) => ({
              value: action,
              label: keywords?.length ? [label, ...keywords].join(" ") : label,
              disabled,
              checked,
            }),
          ),
        },
        onEmit: {
          RequestedOpen: () =>
            ActionMessage.Opened(
              parent ? { id, parentAction: parent.item.action } : { id },
            ),
          RequestedClose: ({ reason }) =>
            ActionMessage.Closed({
              id,
              focusLeft: reason === "focus-out",
              notify: true,
            }),
          Picked: ({ value, checked }) => {
            const item = spec.items.find((item) => item.action === value);
            if (!item) return undefined;
            return ActionMessage.Picked({
              action: value,
              ...(checked === undefined ? {} : { checked }),
              closes:
                item.closeOnClick ??
                (!item.selection && item.href === undefined),
            });
          },
          Highlighted: () => undefined,
          RequestedQuery: ({ query }) =>
            ActionMessage.QueryChanged({ id, query }),
          Settled: ({ open }) =>
            !parent && !open ? ActionMessage.SettledClosed() : undefined,
        },
        view: (parts) => {
          const rows = menuSections(spec.items).flatMap(
            ({ group, entries }, index) => {
              const config = spec.groups?.find((item) => item.id === group);
              const needsSeparator = (item: Entry) =>
                !query &&
                spec.items[0] !== item &&
                (item.separatorBefore || item === firstDestructive);
              const entriesWithSeparators = entries.flatMap(
                (item, position) => [
                  (!config || position > 0) && needsSeparator(item)
                    ? separator(parts)
                    : undefined,
                  row(parts, item),
                ],
              );
              if (!config) return entriesWithSeparators;
              const groupKey = config.id + "-" + index;
              const container = config.label
                ? parts.group({ group: groupKey, element: h.div })
                : h.div;
              return [
                needsSeparator(entries[0]!) ? separator(parts) : undefined,
                (config.radio ? parts.radioGroup(container) : container)
                  .key(groupKey)
                  .children(
                    config.label &&
                      parts
                        .groupLabel({
                          group: groupKey,
                          element: h.div.class(
                            stylex.props(popupListStyles.heading).className ??
                              "",
                          ),
                        })
                        .children(config.label),
                    ...entriesWithSeparators,
                  ),
              ];
            },
          );
          const emptyState = h.div.class(
            stylex.props(popupListStyles.heading).className ?? "",
          );
          const inPlace = spec.options?.topLayer === false;
          const menuLayer = parts
            .positioner(
              h.div.class(
                `${nativeClassNames.positioner} ${inPlace ? (stylex.props(styles.inlinePositioner).className ?? "") : ""}`,
              ),
            )
            .children(
              parts
                .popup(
                  h.div.class(nativeClassNames.panel).attrs({
                    "aria-label": label,
                    "data-slot": "dropdown-menu-content",
                  }),
                )
                .children(
                  h.div.class(nativeClassNames.scroll).children(
                    spec.header &&
                      h.div
                        .class(stylex.props(styles.header).className ?? "")
                        .attr("data-slot", "dropdown-menu-header")
                        .children(
                          h.span
                            .class(
                              stylex.props(styles.labelText).className ?? "",
                            )
                            .attr("title", spec.header.title)
                            .children(spec.header.title),
                          spec.header.description &&
                            h.span
                              .class(
                                stylex.props(
                                  styles.labelText,
                                  styles.description,
                                ).className ?? "",
                              )
                              .attr("title", spec.header.description)
                              .children(spec.header.description),
                        ),
                    spec.header && separator(parts),
                    searchLabel &&
                      h.div
                        .class(
                          stylex.props(
                            popupSearchStyles.search,
                            query !== "" && popupSearchStyles.searchWithClear,
                          ).className ?? "",
                        )
                        .children(
                          menuIcon(h, searchIconPaths, "16").class(
                            stylex.props(popupSearchStyles.searchIcon)
                              .className ?? "",
                          ),
                          // The placeholder contributes to the menu's intrinsic width.
                          h.span
                            .class(
                              stylex.props(popupSearchStyles.searchMeasure)
                                .className ?? "",
                            )
                            .attr("aria-hidden", "true")
                            .children(searchLabel),
                          parts.input(
                            h.input
                              .class(
                                stylex.props(popupSearchStyles.searchInput)
                                  .className ?? "",
                              )
                              .attrs({
                                "aria-label": searchLabel,
                                "data-slot": "dropdown-menu-search-input",
                                // Searching should never submit a form that contains the menu.
                                form: "",
                                placeholder: searchLabel,
                              }),
                          ),
                          parts
                            .clear(
                              h.button
                                .class(
                                  buttonClassName({
                                    variant: "ghost",
                                    size: "icon-xs",
                                  }),
                                )
                                .attr(
                                  "data-slot",
                                  "dropdown-menu-search-clear",
                                ),
                            )
                            ?.children("×"),
                        ),
                    parts
                      .viewport(h.div)
                      .children(
                        parts
                          .list(h.div)
                          .children(
                            ...rows,
                            spec.emptyMessage &&
                              !spec.items.length &&
                              !query.trim()
                              ? emptyState
                                  .attr("role", "status")
                                  .children(spec.emptyMessage)
                              : searchLabel &&
                                  parts
                                    .empty(emptyState)
                                    ?.children(
                                      spec.emptyMessage ?? "No matches",
                                    ),
                          ),
                      ),
                  ),
                ),
            );
          if (parent) {
            const item = parent.item;
            return h.div.children(
              parent.parts
                .item({
                  value: item.action,
                  element: parts.submenuTrigger(
                    h.div.class(parent.triggerClassName),
                  ),
                })
                .children(
                  parent.triggerLabel,
                  h.span
                    .class(stylex.props(styles.indicator).className ?? "")
                    .children(menuIcon(h, ["m9 18 6-6-6-6"], "14")),
                ),
              menuLayer,
            );
          }
          return h.div
            .class(
              stylex.props(styles.root, inPlace && styles.inPlace).className ??
                "",
            )
            .children(
              ...triggers.map((trigger, index) => {
                const triggerIcon = trigger.avatar
                  ? smallAvatar(h, trigger.avatar, `trigger-${index}`)
                  : trigger.iconPaths &&
                    menuIcon(
                      h,
                      trigger.iconPaths,
                      triggerSize === "icon-xs" ? "14" : "16",
                    );
                const button = parts.trigger({
                  ...trigger,
                  element: h.button
                    .class(
                      [
                        buttonClassName({
                          variant: trigger.variant ?? "ghost",
                          size: trigger.text ? "sm" : triggerSize,
                        }),
                        stylex.props(
                          trigger.variant !== "primary" &&
                            styles.openGhostTrigger,
                          hideRowTrigger && styles.rowTrigger,
                        ).className,
                        trigger.className,
                      ]
                        .filter(Boolean)
                        .join(" "),
                    )
                    .attrs({
                      id:
                        trigger.id ??
                        (index
                          ? buttonId(menuId) + "-" + index
                          : buttonId(menuId)),
                      "aria-label": trigger.label,
                      "data-slot": "button",
                      title: trigger.title,
                    }),
                });
                return (
                  trigger.finalFocus ? parts.finalFocus(button) : button
                ).children(
                  trigger.iconClassName || trigger.badge
                    ? h.span
                        .class(
                          [
                            trigger.iconClassName,
                            trigger.badge &&
                              stylex.props(styles.badgedTrigger).className,
                          ]
                            .filter(Boolean)
                            .join(" "),
                        )
                        .children(
                          triggerIcon,
                          trigger.badge &&
                            h.span
                              .class(
                                `${badgeClassName} ${stylex.props(styles.triggerBadge).className ?? ""}`,
                              )
                              .attrs({
                                "aria-hidden": "true",
                                "data-slot": "badge",
                              })
                              .children(trigger.badge),
                        )
                    : triggerIcon,
                  trigger.textClassName
                    ? h.span.class(trigger.textClassName).children(trigger.text)
                    : trigger.text,
                  trigger.chevron &&
                    menuIcon(h, triggerChevronPaths, "12").class(
                      stylex.props(styles.triggerChevron).className ?? "",
                    ),
                );
              }),
              contextLabel &&
                parts
                  .contextTrigger(
                    h.div
                      .class(
                        stylex.props(
                          styles.contextTrigger,
                          focusRingStyles.control,
                        ).className ?? "",
                      )
                      .attr("aria-label", contextLabel),
                  )
                  .children(contextLabel),
              rowLinkId !== null &&
                parts
                  .contextTrigger(
                    h.div
                      .id(contextId)
                      .class(stylex.props(styles.rowContext).className ?? "")
                      .attrs({
                        tabindex: "-1",
                        "aria-hidden": "true",
                        "data-context-disabled": spec.options?.disabled
                          ? ""
                          : undefined,
                      }),
                  )
                  .onMount(BindRowContext({ rowLinkId })),
              parts.backdrop(h.div.class(nativeClassNames.layer)),
              menuLayer,
            );
        },
      });
    };
    return drawMenu(menuId, label, content);
  },
});

export const register = () => {
  if (customElements.get(actionElement.tag)) return;
  BrowserHost.defineElement(actionElement.tag, ActionMenu, {
    props: {
      menuId: "",
      label: "",
      content: { items: [] },
      triggers: [],
      contextLabel: null,
      rowLinkId: null,
      hideRowTrigger: false,
      open: null,
      triggerSize: "icon-sm",
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const actionMenu = <Message>(
  props: MenuContent & {
    id: string;
    label: string;
    iconPaths?: readonly string[];
    triggerSize?: typeof ActionProps.Type.triggerSize;
    align?: typeof MenuOptions.Type.align;
    disabled?: boolean;
    triggers?: readonly (typeof ButtonTrigger.Type)[];
    contextLabel?: string;
    rowLinkId?: string;
    hideRowTrigger?: boolean;
    open?: boolean;
    onOpenChange?: (
      event:
        | typeof ActionEvents.cases.Opened.Type
        | typeof ActionEvents.cases.Closed.Type,
    ) => Message;
    onPick?: (action: string, checked?: boolean) => Message;
    onSubmenuOpen?: (action: string) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const element = actionElement.withMessage(h);
  const onPick = props.onPick;
  const onOpenChange = props.onOpenChange;
  const onSubmenuOpen = props.onSubmenuOpen;
  return element([
    element.MenuId(props.id),
    element.Label(props.label),
    element.Content({
      items: props.items,
      ...(props.header && { header: props.header }),
      ...(props.groups && { groups: props.groups }),
      ...(props.searchLabel && { searchLabel: props.searchLabel }),
      ...(props.emptyMessage && { emptyMessage: props.emptyMessage }),
      options: {
        align: props.align ?? "start",
        disabled: props.disabled,
        ...props.options,
      },
    }),
    element.Triggers(
      props.triggers ??
        (props.iconPaths
          ? [{ label: props.label, iconPaths: props.iconPaths }]
          : []),
    ),
    element.ContextLabel(props.contextLabel ?? null),
    element.RowLinkId(props.rowLinkId ?? null),
    element.HideRowTrigger(props.hideRowTrigger ?? false),
    element.Open(props.open ?? null),
    element.TriggerSize(props.triggerSize ?? "icon-sm"),
    ...(onOpenChange
      ? [element.OnOpened(onOpenChange), element.OnClosed(onOpenChange)]
      : []),
    ...(onPick
      ? [element.OnPicked(({ action, checked }) => onPick(action, checked))]
      : []),
    ...(onSubmenuOpen
      ? [element.OnSubmenu(({ action }) => onSubmenuOpen(action))]
      : []),
  ]);
};

type TriggerContent = Pick<
  typeof ButtonTrigger.Type,
  "text" | "iconPaths" | "iconClassName"
>;

export const create = <Action extends string>() => ({
  update: createUpdate<Action>(),
  view: <ParentMessage>(
    props: {
      model: typeof Model.Type;
      label: string;
      trigger: TriggerContent;
      triggerVariant?: "primary" | "ghost";
      triggerSize?: "icon" | "icon-xs";
      triggerClassName?: string;
      placement?: "top-start" | "bottom-start" | "bottom-end";
      disabled?: boolean;
      items: readonly (Entry & { readonly action: Action })[];
      groups?: MenuContent["groups"];
      rowLinkId?: string;
      hideRowTrigger?: boolean;
      toParentMessage: (message: typeof Message.Type) => ParentMessage;
    },
    h: HtmlBuilder<ParentMessage>,
  ): Html =>
    actionMenu(
      {
        id: props.model.id,
        label: props.label,
        open: props.model.isOpen,
        triggers: [
          {
            ...props.trigger,
            label: props.label,
            ...(props.triggerClassName
              ? { className: props.triggerClassName }
              : {}),
            ...(props.triggerVariant ? { variant: props.triggerVariant } : {}),
          },
        ],
        triggerSize: props.triggerSize,
        items: props.items,
        groups: props.groups,
        disabled: props.disabled,
        rowLinkId: props.rowLinkId,
        hideRowTrigger: props.hideRowTrigger,
        options: {
          side: props.placement === "top-start" ? "top" : "bottom",
          align: props.placement === "bottom-end" ? "end" : "start",
        },
        onOpenChange: (event) =>
          props.toParentMessage(
            event._tag === "Opened"
              ? Message.Opened()
              : Message.Closed({ focusLeft: event.focusLeft }),
          ),
        onPick: (item) => props.toParentMessage(Message.SelectedItem({ item })),
      },
      h,
    ),
});

const createSingleSelect = <Value extends string>() => {
  const menu = create<Value>();
  return {
    update: menu.update,
    view: <ParentMessage>(
      props: {
        model: typeof Model.Type;
        label: string;
        trigger: TriggerContent;
        options: readonly { readonly value: Value; readonly label: string }[];
        selected: Value;
        toParentMessage: (message: typeof Message.Type) => ParentMessage;
      },
      h: HtmlBuilder<ParentMessage>,
    ): Html =>
      menu.view(
        {
          ...props,
          placement: "bottom-end",
          groups: [{ id: "choices", radio: true }],
          items: props.options.map(({ value, label }) => ({
            action: value,
            label,
            group: "choices",
            selection: "radio",
            checked: value === props.selected,
            closeOnClick: true,
          })),
        },
        h,
      ),
  };
};

export const SingleSelect = {
  Model,
  Message,
  init,
  create: createSingleSelect,
};
