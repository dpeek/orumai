import {
  backIcon,
  button,
  Dialog,
  DropdownMenu,
  navigationDrawer,
  outlineIcon,
  plusIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Port, Render, Runtime, Subscription, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as Mount from "foldkit/mount";
import { screenSwitcherView } from "./navigation.ts";
import {
  ItemType,
  itemTypes,
  vaultItemTypeOrder,
} from "./vault-item-content.ts";
import { vaultItemPaths } from "./vault-item-icon.ts";
import {
  screenHeader,
  type ScreenSwitcherSlot,
  workspaceDrawerMedia,
  WorkspaceLayout,
  workspaceLayoutButton,
  workspaceSidebarHeader,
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
const Model = Schema.Struct({
  state: HeaderState,
  menu: DropdownMenu.Model,
  filters: Dialog.Model,
  filtersClosing: Schema.Boolean,
  switcherOpen: Schema.Boolean,
  drawer: Schema.Boolean,
});
type Model = typeof Model.Type;
const Message = defineMessageUnion({
  Changed: { state: HeaderState },
  Menu: { message: DropdownMenu.Message },
  Filters: { message: Dialog.Message },
  ChangedSwitcherOpen: { open: Schema.Boolean },
  ChangedViewport: { drawer: Schema.Boolean },
  Back: {},
  ToggledSplitView: {},
  Completed: {},
});
type Message = typeof Message.Type;

const ports = {
  inbound: {
    header: Port.inbound(HeaderState),
    closeFilters: Port.inbound(Schema.Null),
    viewport: Port.inbound(Schema.Boolean),
  },
  outbound: {
    newItem: Port.outbound(ItemType),
    back: Port.outbound(Schema.Null),
    toggleSplitView: Port.outbound(Schema.Null),
    filtersClosed: Port.outbound(Schema.Null),
  },
};
const toMenu = (message: typeof DropdownMenu.Message.Type) =>
  Message.Menu({ message });
const toFilters = (message: typeof Dialog.Message.Type) =>
  Message.Filters({ message });
const subscriptions = Subscription.make<Model, Message>()(() => ({
  header: Port.subscriptionEntry(ports.inbound.header, (state) =>
    Message.Changed({ state }),
  ),
  closeFilters: Port.subscriptionEntry(ports.inbound.closeFilters, () =>
    toFilters(Dialog.Message.RequestedClose()),
  ),
  viewport: Port.subscriptionEntry(ports.inbound.viewport, (drawer) =>
    Message.ChangedViewport({ drawer }),
  ),
}));

const StartItem = Command.define("StartVaultItem", {
  args: { type: ItemType },
  messages: [Message.Completed],
  execute: ({ type }) =>
    Port.emit(ports.outbound.newItem, type).pipe(
      Effect.as(Message.Completed()),
    ),
});
const Back = Command.define("VaultPanelBack", {
  args: {},
  messages: [Message.Completed],
  execute: () =>
    Port.emit(ports.outbound.back, null).pipe(Effect.as(Message.Completed())),
});
const ToggleSplitView = Command.define("ToggleVaultSplitView", {
  args: {},
  messages: [Message.Completed],
  execute: () =>
    Port.emit(ports.outbound.toggleSplitView, null).pipe(
      Effect.as(Message.Completed()),
    ),
});
const FiltersClosed = Command.define("VaultFiltersClosed", {
  messages: [Message.Completed],
  execute: Render.afterCommit.pipe(
    Effect.andThen(Port.emit(ports.outbound.filtersClosed, null)),
    Effect.as(Message.Completed()),
  ),
});
const filterTriggerId = "vault-filters-button";
const newItemMenu = DropdownMenu.create<`${ItemType}`>();
const foldMenu = Update.foldChild({
  update: newItemMenu.update,
  read: (model: Model) => Option.some(model.menu),
  write: (model, menu) => ({ ...model, menu }),
  toParentMessage: toMenu,
  foldOutMessage:
    ({ value }) =>
    (model) => {
      const type = vaultItemTypeOrder.find((type) => String(type) === value);
      return type && model.state.showNew && !model.state.busy
        ? { model, commands: [StartItem({ type })] }
        : { model };
    },
});
const foldFilters = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.filters),
  write: (model, filters) => ({ ...model, filters }),
  toParentMessage: toFilters,
  foldOutMessage: () => (model) => ({ model }),
});
const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    Changed: ({ state }) => ({ model: { ...model, state } }),
    Menu: ({ message }) => foldMenu(model, message),
    Filters: ({ message }) =>
      Dialog.Message.match(message, {
        RequestedOpen: () =>
          model.filtersClosing ? { model } : foldFilters(model, message),
        RequestedClose: () =>
          model.filters.isOpen
            ? foldFilters({ ...model, filtersClosing: true }, message)
            : { model },
        CompletedCloseDialog: () =>
          model.filtersClosing
            ? {
                model: { ...model, filtersClosing: false },
                commands: [FiltersClosed()],
              }
            : { model },
        Unmounted: () =>
          foldFilters({ ...model, filtersClosing: false }, message),
      }),
    ChangedSwitcherOpen: ({ open }) => ({
      model: { ...model, switcherOpen: open },
    }),
    ChangedViewport: ({ drawer }) => ({
      model: { ...model, drawer, switcherOpen: false },
    }),
    Back: () => ({ model, commands: [Back({})] }),
    ToggledSplitView: () => ({ model, commands: [ToggleSplitView({})] }),
    Completed: () => ({ model }),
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
  // Only navigation state and item type constants cross into Foldkit.
  const MountFilters = Mount.define("MountVaultFilters", {
    messages: [Message.Completed],
    execute: ({ element }) =>
      Effect.acquireRelease(
        Effect.sync(() => element.append(navigation)),
        () => Effect.sync(() => sidebar.append(navigation)),
      ).pipe(Effect.as(Message.Completed())),
  });
  const view = (
    { state, menu, filters, filtersClosing, switcherOpen, drawer }: Model,
    h: HtmlBuilder<Message>,
  ) => {
    const screenSwitcher: ScreenSwitcherSlot = (placement) =>
      (placement === "compact") === drawer
        ? screenSwitcherView(
            "vault",
            switcherOpen,
            true,
            true,
            (open) => Message.ChangedSwitcherOpen({ open }),
            h,
          )
        : h.empty;
    const split = state.layout?.wide && state.layout.split;
    const back = state.showBack
      ? button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Back",
            disabled: state.busy,
            onClick: Message.Back(),
            children: [backIcon(h)],
          },
          h,
        )
      : h.empty;
    return h.div(
      [h.Class("vault-header-mount")],
      [
        workspaceSidebarHeader(screenSwitcher, h),
        screenHeader(
          {
            title: state.title,
            titleIsScreenName: state.title === "Vault",
            screenSwitcher,
            navigation: [
              ...(split ? [] : [back]),
              ...(state.showFilters
                ? [
                    h.div(
                      [h.Class("workspace-drawer-trigger")],
                      [
                        button(
                          {
                            variant: "ghost",
                            size: "icon-sm",
                            ariaLabel: "Filters",
                            dialogId: filters.id,
                            attributes: [
                              h.Id(filterTriggerId),
                              h.AriaExpanded(filters.isOpen),
                            ],
                            disabled: state.busy,
                            onClick: toFilters(Dialog.Message.RequestedOpen()),
                            children: [
                              outlineIcon(h, ["M4 7h16M7 12h10m-7 5h4"]),
                            ],
                          },
                          h,
                        ),
                      ],
                    ),
                  ]
                : []),
            ],
            endControls: state.layout
              ? [
                  workspaceLayoutButton(
                    state.layout,
                    Message.ToggledSplitView(),
                    h,
                    !state.canToggleLayout,
                  ),
                ]
              : undefined,
            primaryAction: state.showNew
              ? newItemMenu.view(
                  {
                    model: menu,
                    label: "Add item",
                    triggerVariant: "primary",
                    placement: "bottom-end",
                    trigger: { text: "Item", iconPaths: plusIconPaths },
                    disabled: state.busy,
                    toParentMessage: toMenu,
                    items: vaultItemTypeOrder.map((type) => ({
                      action: `${type}` as const,
                      label: itemTypes[type].label,
                      iconPaths: vaultItemPaths[type],
                    })),
                  },
                  h,
                )
              : undefined,
          },
          h,
        ),
        split
          ? screenHeader({ pane: "detail", endControls: [back] }, h)
          : h.empty,
        navigationDrawer(
          {
            model: filters,
            triggerId: filterTriggerId,
            title: "Vault filters",
            // Keep the live navigation in the drawer until its exit transition ends.
            content:
              filters.isOpen || filtersClosing
                ? h.div([h.OnMount(MountFilters())], [])
                : h.empty,
            toParentMessage: toFilters,
          },
          h,
        ),
      ],
    );
  };
  const handle = Runtime.embed(
    Runtime.makeElement({
      Model,
      container,
      ports,
      subscriptions,
      init: () => ({
        model: {
          state: {
            title: "Vault",
            layout: null,
            canToggleLayout: false,
            showNew: false,
            showFilters: false,
            showBack: false,
            busy: false,
          },
          menu: DropdownMenu.init({ id: "vault-new-item" }),
          filters: Dialog.init({ id: "vault-filters" }),
          filtersClosing: false,
          switcherOpen: false,
          drawer: matchMedia(workspaceDrawerMedia).matches,
        },
      }),
      view,
      update,
    }),
  );
  handle.ports.newItem.subscribe(handlers.newItem);
  handle.ports.back.subscribe(handlers.back);
  handle.ports.toggleSplitView.subscribe(handlers.toggleSplitView);
  let afterFiltersClose: (() => void) | undefined;
  handle.ports.filtersClosed.subscribe(() => {
    const run = afterFiltersClose;
    afterFiltersClose = undefined;
    run?.();
  });
  const media = matchMedia(workspaceDrawerMedia);
  const splitMedia = matchMedia(workspaceSplitMedia);
  const closeFilters = () => handle.ports.closeFilters.send(null);
  const updateViewport = (event: MediaQueryListEvent) => {
    handle.ports.viewport.send(event.matches);
    if (!event.matches) closeFilters();
  };
  const updateWidth = ({ matches }: MediaQueryListEvent) =>
    handlers.changedWidth(matches);
  media.addEventListener("change", updateViewport);
  splitMedia.addEventListener("change", updateWidth);
  return {
    update: (state: HeaderState) => handle.ports.header.send(state),
    afterClosingFilters: (run: () => void) => {
      if (!sidebar.contains(navigation)) {
        afterFiltersClose = run;
        closeFilters();
      } else run();
    },
    dispose: () => {
      afterFiltersClose = undefined;
      media.removeEventListener("change", updateViewport);
      splitMedia.removeEventListener("change", updateWidth);
      handle.dispose();
    },
  };
};
