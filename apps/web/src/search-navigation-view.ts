import { attribute } from "@orumai/ui/view-attributes";
import { Html as BrowserHtml } from "effect/ui/html";
import { applyAttributes } from "@orumai/ui/view-attributes";
import {
  editIconPaths,
  circleCheckIconPaths,
  ellipsisIconPaths,
  ItemActionMenu,
  listFilterIconPaths,
  plusIconPaths,
  searchIconPaths,
  sidebarClassNames,
  trashIconPaths,
  buttonElement as button,
  ActionMenu as DropdownMenu,
  outlineIcon,
  sidebarDisclosure,
  sidebarLinks,
  sidebarRow,
} from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SavedView, SavedViewDefinition } from "./saved-views-contract.ts";
import * as SavedViews from "./saved-views.ts";
import { ItemSource } from "./item-sync-contract.ts";
import { SearchRoute } from "./search-route.ts";
import { decisionsPath } from "./decisions-route.ts";
import { instanceOwnerId } from "./auth-contract.ts";
import { Facets, facetSections } from "./search-view.ts";
import * as Search from "./search.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Rows = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    subtitle: Schema.optionalKey(Schema.String),
    href: Schema.String,
    current: Schema.Boolean,
    definition: SavedViewDefinition,
    view: SavedView,
    source: Schema.optionalKey(ItemSource),
  }),
);
const Navigation = Schema.Struct({
  surface: SavedViews.Surface,
  facets: Facets,
  accountId: Schema.String,
  allCurrent: Schema.Boolean,
  sectionOpen: Schema.Boolean,
  disabled: Schema.Boolean,
  multiple: Schema.Boolean,
  menu: ItemActionMenu.Model,
  rows: Rows,
  destinations: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      message: SavedViews.Message,
    }),
  ),
});
type Navigation = typeof Navigation.Type;

const Event = UiSchema.TaggedEnum({
  SavedViewAction: { message: SavedViews.Message },
  FilterAction: { message: Search.Message },
});
const saved = (message: SavedViews.Message) =>
  Event.SavedViewAction({ message });
const filter = (message: Search.Message) => Event.FilterAction({ message });
type Builder = Html.H<typeof Event.Type>;

const addView = (
  { destinations, multiple, surface, disabled }: Navigation,
  h: Builder,
) => {
  const [destination] = destinations;
  if (!destination) return undefined;
  const id = SavedViews.addViewId(surface);
  const label = "Add saved view";
  return multiple
    ? DropdownMenu(h, {
        props: {
          menuId: `${id}-menu`,
          label,
          triggerSize: "icon-xs",
          contextLabel: null,
          rowLinkId: null,
          hideRowTrigger: false,
          open: null,
          triggers: [{ id, label, title: label, iconPaths: plusIconPaths }],
          content: {
            options: { disabled },
            items: destinations.map(({ id, name }) => ({
              action: id,
              label: `Create view in ${name}`,
            })),
          },
        },
        onEmit: (event) => {
          if (event._tag !== "Picked") return;
          const chosen = destinations.find(({ id }) => id === event.action);
          return chosen && saved(chosen.message);
        },
      })
    : button(h, {
        variant: "ghost",
        size: "icon-xs",
        onPress: saved(destination.message),
      })
        .disabled(disabled)
        .attrs({ id, title: label, "aria-label": label })
        .children(outlineIcon(h, plusIconPaths, 14));
};

const viewRows = (
  { rows, menu, surface, disabled, accountId }: Navigation,
  h: Builder,
) =>
  rows.length > 0 &&
  h.ul.class(sidebarClassNames.list).children(
    rows.map(
      ({ id, name, subtitle, href, current, source, definition, view }) => {
        const writable = !source || source.writable;
        const rowLinkId = ItemActionMenu.rowLinkId(menu.id, id);
        const row = menu.row?.key === id ? menu.row : null;
        const label = `More options for ${name}`;
        const toMenu = (message: ItemActionMenu.Message["message"]) =>
          saved(
            SavedViews.Message.GotMenu({
              surface,
              accountId,
              definition,
              view,
              ...(source && { source }),
              message: ItemActionMenu.Message.GotMenu({ key: id, message }),
            }),
          );
        return h.li
          .key(id)
          .attr("data-item-action-row", "")
          .children(
            sidebarRow(
              {
                href,
                label: name,
                subtitle,
                current,
                id: rowLinkId,
                iconPaths: listFilterIconPaths,
                keepActionVisible: surface === "sheet",
                action: writable
                  ? DropdownMenu(h, {
                      key: id,
                      props: {
                        menuId: `${menu.id}-${encodeURIComponent(id)}`,
                        label,
                        contextLabel: null,
                        rowLinkId,
                        open: row?.menu.isOpen ?? false,
                        hideRowTrigger: false,
                        triggerSize: "icon-xs",
                        triggers: [{ label, iconPaths: ellipsisIconPaths }],
                        content: {
                          options: { side: "bottom", align: "end" },
                          items: [
                            {
                              action: "edit",
                              label: "Edit",
                              iconPaths: editIconPaths,
                              disabled,
                            },
                            {
                              action: "delete",
                              label: "Delete",
                              iconPaths: trashIconPaths,
                              destructive: true,
                              disabled,
                            },
                          ],
                        },
                      },
                      onEmit: {
                        Opened: () => toMenu({ _tag: "Opened" }),
                        Closed: ({ focusLeft }) =>
                          toMenu({ _tag: "Closed", focusLeft }),
                        Picked: ({ action }) =>
                          toMenu({ _tag: "SelectedItem", item: action }),
                        Submenu: () => undefined,
                      },
                    })
                  : undefined,
              },
              h,
            ),
          );
      },
    ),
  );

const SearchNavigationView = Html.component({
  name: "SearchNavigationView",
  props: Schema.Struct({ screen: Schema.NullOr(Navigation) }),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: {
    SavedViewAction: ($, event) => $.emit(event),
    FilterAction: ($, event) => $.emit(event),
  },
  view: (h) => {
    const screen = h.props.screen;
    if (!screen) return h.div;
    return sidebarLinks(
      "Search navigation",
      [
        ...(screen.accountId === instanceOwnerId
          ? [
              {
                href: decisionsPath,
                label: "Decisions",
                icon: outlineIcon(h, circleCheckIconPaths),
                current: false,
              },
            ]
          : []),
        {
          href: SearchRoute.List.href(),
          label: "All items",
          icon: outlineIcon(h, searchIconPaths),
          current: screen.allCurrent,
        },
      ],
      h,
      h.div.class("workspace-sidebar-groups").children(
        facetSections(screen.facets, screen.surface, filter, h),
        sidebarDisclosure(
          {
            id: `search-${screen.surface}-views`,
            label: "Views",
            open: screen.sectionOpen,
            onToggle: (open) =>
              saved(SavedViews.Message.ChangedSection({ open })),
            action: screen.sectionOpen ? addView(screen, h) : undefined,
            content: screen.sectionOpen && viewRows(screen, h),
          },
          h,
        ),
      ),
    );
  },
});

export const navigationView = <Parent>(
  screen: Navigation,
  toSavedView: (message: SavedViews.Message) => NoInfer<Parent>,
  toSearch: (message: Search.Message) => NoInfer<Parent>,
  h: HtmlBuilder<Parent>,
) => {
  return applyAttributes(h.div, [
    attribute("class", "search-navigation"),
  ]).children(
    SearchNavigationView(h, {
      props: { screen: screen },
      onEmit: {
        SavedViewAction: ({ message }) => toSavedView(message),
        FilterAction: ({ message }) => toSearch(message),
      },
    }),
  );
};
