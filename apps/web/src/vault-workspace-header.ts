import {
  plusIconPaths,
  backIconPaths,
  buttonElement as button,
  ActionMenu as DropdownMenu,
  NavigationDrawer,
  Popover,
  outlineIcon,
  toolbar,
} from "@orumai/ui";
import { Effect, Exit, Schema, Scope, Stream } from "effect";
import { Mount, UiSchema, type View } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { filterIconPaths } from "./filter-menu.ts";
import { screenSwitcherDestinations } from "./navigation.ts";
import {
  ItemType,
  itemTypes,
  vaultItemTypeOrder,
} from "./vault-item-content.ts";
import { vaultItemPaths } from "./vault-item-icon.ts";
import {
  screenHeaderClassName,
  isWorkspaceSplit,
  workspaceDrawerMedia,
  WorkspaceLayout,
  workspaceLayoutAction,
  workspaceSplitMedia,
} from "./workspace.ts";

const HeaderState = Schema.Struct({
  title: Schema.String,
  layout: Schema.NullOr(WorkspaceLayout),
  canToggleLayout: Schema.Boolean,
  showNew: Schema.Boolean,
  showFilters: Schema.Boolean,
  showBack: Schema.Boolean,
  busy: Schema.Boolean,
});
type HeaderState = typeof HeaderState.Type;

const eventFields = {
  NewItem: { type: ItemType },
  Back: {},
  ToggleSplitView: {},
  FiltersClosed: {},
};
const Events = UiSchema.TaggedEnum(eventFields);
const Message = UiSchema.TaggedEnum({
  ...eventFields,
  OpenFilters: {},
  CloseFilters: {},
  ChangedSwitcherOpen: { open: Schema.Boolean },
  ChangedViewport: {},
});
const filtersId = "vault-filters";
const filterTriggerId = "vault-filters-button";
const navigationId = "vault-filter-navigation";
// The vault owns these controls and shares them between the sidebar and drawer.
const PlaceVaultNavigation = Mount.makeStream(
  "PlaceVaultNavigation",
  { beforeCommit: true },
  (drawer: HTMLDivElement) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        const navigation = drawer.ownerDocument.getElementById(navigationId);
        const sidebar = navigation?.parentElement;
        if (!navigation || !sidebar) return;
        yield* Effect.acquireRelease(
          Effect.sync(() => drawer.append(navigation)),
          () => Effect.sync(() => sidebar.append(navigation)),
        );
      }),
    ),
);
const destinations = screenSwitcherDestinations("vault", true, true).map(
  ({ href, label, paths }) => ({ href, label, iconPaths: paths }),
);
const itemChoices = vaultItemTypeOrder.map((type) => ({
  action: String(type),
  label: itemTypes[type].label,
  iconPaths: vaultItemPaths[type],
}));

const screenHeader = <Message>(
  h: Html.H<Message>,
  {
    title,
    titleIsScreenName,
    compactSwitcher,
    navigation,
    end,
    pane,
  }: {
    title?: string;
    titleIsScreenName?: boolean;
    compactSwitcher?: View.Content<Message>;
    navigation?: View.Children<Message, never>;
    end?: View.Input<Message>;
    pane?: "detail";
  },
) =>
  h.header
    .class(screenHeaderClassName(pane))
    .attr("tabindex", "-1")
    .children(
      toolbar(
        {
          start: [
            ...(navigation ?? []),
            compactSwitcher,
            title
              ? h.h1
                  .attrs({
                    title,
                    "data-workspace-screen-title": titleIsScreenName ? "" : undefined,
                  })
                  .children(title)
              : undefined,
          ],
          end,
        },
        h,
      ),
    );

export const initialVaultHeader: HeaderState = {
  title: "Vault",
  layout: null,
  canToggleLayout: false,
  showNew: false,
  showFilters: false,
  showBack: false,
  busy: false,
};

export const VaultWorkspaceHeader = Html.component({
  name: "VaultWorkspaceHeader",
  props: Schema.Struct({ ...HeaderState.fields, drawer: Schema.Boolean }),
  model: Schema.Struct({
    filters: Schema.Literals(["closed", "open", "closing"]),
    switcherOpen: Schema.Boolean,
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ filters: "closed", switcherOpen: false }),
  onPropsChange: (props, previous) =>
    props.drawer !== previous.drawer ? Message.ChangedViewport() : undefined,
  update: {
    OpenFilters: ($) =>
      $.model.filters === "closed" &&
      $.props.drawer &&
      $.props.showFilters &&
      !$.props.busy
        ? $.evolve({ filters: "open" })
        : $.model,
    CloseFilters: ($) =>
      $.model.filters === "open" ? $.evolve({ filters: "closing" }) : $.model,
    FiltersClosed: ($) =>
      $.evolve({ filters: "closed" }).emit(Events.FiltersClosed()),
    ChangedSwitcherOpen: ($, { open }) => $.evolve({ switcherOpen: open }),
    ChangedViewport: ($) =>
      $.evolve({
        switcherOpen: false,
        filters:
          !$.props.drawer && $.model.filters === "open"
            ? "closing"
            : $.model.filters,
      }),
    NewItem: ($, event) =>
      $.props.showNew && !$.props.busy ? $.emit(event) : $.model,
    Back: ($, event) =>
      $.props.showBack && !$.props.busy ? $.emit(event) : $.model,
    ToggleSplitView: ($, event) =>
      $.props.layout?.wide && $.props.canToggleLayout ? $.emit(event) : $.model,
  },
  view: (h, { filters, switcherOpen }) => {
    const state = h.props;
    const switcher = Popover.navigation(
      {
        id: "screen-switcher",
        open: switcherOpen,
        label: "Switch screen",
        triggerText: "Vault",
        triggerLabel: "Vault, switch screen",
        links: destinations,
        onOpenChange: (open) => Message.ChangedSwitcherOpen({ open }),
      },
      h,
    );
    const split = state.layout && isWorkspaceSplit(state.layout);
    const iconButton = (
      label: string,
      paths: readonly string[],
      onPress: typeof Message.Type,
      disabled: boolean,
    ) =>
      button(h, {
        variant: "ghost",
        size: "icon-sm",
        onPress,
        props: { disabled },
      })
        .attr("aria-label", label)
        .children(outlineIcon(h, paths));
    const back = state.showBack
      ? iconButton("Back", backIconPaths, Message.Back(), state.busy)
      : undefined;
    const layoutAction =
      state.layout?.wide && workspaceLayoutAction(state.layout.split);
    return h.div.class("vault-header-mount").children(
      h.div
        .class("workspace-sidebar-header")
        .children(state.drawer ? undefined : switcher),
      screenHeader(h, {
        title: state.title,
        titleIsScreenName: state.title === "Vault",
        compactSwitcher: state.drawer ? switcher : undefined,
        navigation: [
          split ? undefined : back,
          state.showFilters
            ? h.div.class("workspace-drawer-trigger").children(
                iconButton(
                  "Filters",
                  filterIconPaths,
                  Message.OpenFilters(),
                  state.busy,
                ).attrs({
                  id: filterTriggerId,
                  "aria-haspopup": "dialog",
                  "aria-controls": filtersId,
                  "aria-expanded": filters === "open" ? "true" : "false",
                }),
              )
            : undefined,
        ],
        end: [
          layoutAction &&
            iconButton(
              layoutAction.label,
              layoutAction.paths,
              Message.ToggleSplitView(),
              !state.canToggleLayout,
            ),
          state.showNew
            ? DropdownMenu(h, {
                key: "new-item",
                props: {
                  menuId: "vault-new-item",
                  label: "Add item",
                  content: {
                    options: { side: "bottom", align: "end" },
                    items: itemChoices,
                  },
                  triggers: [
                    {
                      label: "Add item",
                      text: "Item",
                      iconPaths: plusIconPaths,
                      variant: "primary",
                      disabled: state.busy,
                    },
                  ],
                  triggerSize: "icon",
                  contextLabel: null,
                  rowLinkId: null,
                  hideRowTrigger: false,
                  open: null,
                },
                onEmit: {
                  Picked: ({ action }) => {
                    const type = vaultItemTypeOrder.find(
                      (type) => String(type) === action,
                    );
                    return type === undefined
                      ? undefined
                      : Message.NewItem({ type });
                  },
                  Opened: () => undefined,
                  Closed: () => undefined,
                  Submenu: () => undefined,
                },
              })
            : undefined,
        ],
      }),
      split ? screenHeader(h, { pane: "detail", end: back }) : undefined,
      NavigationDrawer(h, {
        key: filtersId,
        props: {
          config: {
            id: filtersId,
            title: "Vault filters",
            triggerId: filterTriggerId,
            open: filters === "open",
            hasHeaderActions: false,
          },
        },
        slots: {
          content: h.div.onMount(PlaceVaultNavigation()),
        },
        onEmit: {
          Dismissed: () => Message.CloseFilters(),
          Closed: () => Message.FiltersClosed(),
        },
      }),
    );
  },
});

export const mountVaultWorkspaceHeader = (
  container: HTMLElement,
  sidebar: HTMLElement,
  navigation: HTMLElement,
  handlers: {
    newItem: (type: ItemType) => void;
    back: () => void;
    toggleSplitView: () => void;
    changedWidth: (wide: boolean) => void;
  },
) => {
  navigation.id = navigationId;
  const media = matchMedia(workspaceDrawerMedia);
  const splitMedia = matchMedia(workspaceSplitMedia);
  const scope = Scope.makeUnsafe();
  let state = initialVaultHeader;
  let afterFiltersClose: (() => void) | undefined;
  let sidebarFocus: HTMLElement | null = null;
  let disposed = false;
  const restoreNavigation = () => {
    if (navigation.parentElement !== sidebar) sidebar.append(navigation);
  };
  const root = BrowserHost.mountEffect(
    VaultWorkspaceHeader,
    { ...state, drawer: media.matches },
    container,
    {
      head: false,
      onEmit: (event) => {
        switch (event._tag) {
          case "NewItem":
            handlers.newItem(event.type);
            break;
          case "Back":
            handlers.back();
            break;
          case "ToggleSplitView":
            handlers.toggleSplitView();
            break;
          case "FiltersClosed":
            // Let the drawer finish its commit before a filter opens a panel.
            queueMicrotask(() => {
              if (disposed) return;
              restoreNavigation();
              const focus = sidebarFocus;
              sidebarFocus = null;
              const document = container.ownerDocument;
              if (!media.matches && document.activeElement === document.body)
                focus?.focus({ preventScroll: true });
              const run = afterFiltersClose;
              afterFiltersClose = undefined;
              run?.();
            });
            break;
        }
      },
    },
  ).pipe(Scope.provide(scope), Effect.runSync);
  const updateViewport = ({ matches }: MediaQueryListEvent) => {
    if (!matches && root.model()?.filters !== "closed") {
      // At desktop widths the drawer trigger is hidden.
      const focused = container.ownerDocument.activeElement;
      sidebarFocus =
        focused instanceof HTMLElement && navigation.contains(focused)
          ? focused
          : navigation.querySelector<HTMLElement>(
              'button[aria-current="true"]',
            );
    }
    root.setProps({ ...state, drawer: matches });
  };
  const updateWidth = ({ matches }: MediaQueryListEvent) =>
    handlers.changedWidth(matches);
  media.addEventListener("change", updateViewport);
  splitMedia.addEventListener("change", updateWidth);
  return {
    update: (next: HeaderState) => {
      state = next;
      root.setProps({ ...state, drawer: media.matches });
    },
    afterClosingFilters: (run: () => void) => {
      if (sidebar.contains(navigation)) run();
      else {
        afterFiltersClose = run;
        root.send(Message.CloseFilters());
      }
    },
    dispose: () => {
      disposed = true;
      afterFiltersClose = undefined;
      media.removeEventListener("change", updateViewport);
      splitMedia.removeEventListener("change", updateWidth);
      Effect.runFork(Scope.close(scope, Exit.void));
      restoreNavigation();
    },
  };
};
