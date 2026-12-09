import { vaultPath, workspacePath } from "@orumai/core";
import {
  button,
  calendarIconPaths,
  ellipsisIcon,
  filesIconPaths,
  kbd,
  linkIconPaths,
  lockIconPaths,
  mailIconPaths,
  messageCircleIconPaths,
  navigationLinks,
  outlineIcon,
  peopleIconPaths,
  plusIcon,
  Popover,
  taskIconPaths,
  Tooltip,
  unreadBadge,
} from "@orumai/ui";
import { Option, Schema, Stream } from "effect";
import { Mount, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { mapMessage } from "foldkit/mount";
import { calendarPath } from "./calendar-contract.ts";
import { chatPath } from "./chat-contract.ts";
import { filesPath } from "./files-contract.ts";
import { homeIconPaths } from "./home.ts";
import { mailPath } from "./inbox-contract.ts";
import { linksPage } from "./links-client.ts";
import { contactsPath } from "./people-contract.ts";
import { searchPath } from "./search-contract.ts";
import { settingsPath } from "./settings-route.ts";
import { tasksPath } from "./tasks-contract.ts";
import { workspaceDrawerMedia } from "./workspace.ts";
import type { Page } from "./workspace-route.ts";

const mainDestinations = [
  {
    page: "home",
    href: workspacePath,
    label: "Home",
    paths: homeIconPaths,
  },
  {
    page: "mail",
    href: mailPath,
    label: "Mail",
    paths: mailIconPaths,
  },
  {
    page: "chat",
    href: chatPath,
    label: "Chat",
    paths: messageCircleIconPaths,
  },
  {
    page: "calendar",
    href: calendarPath,
    label: "Calendar",
    paths: calendarIconPaths,
  },
  {
    page: "tasks",
    href: tasksPath,
    label: "Tasks",
    paths: taskIconPaths,
  },
  {
    page: "files",
    href: filesPath,
    label: "Files",
    paths: filesIconPaths,
  },
  {
    page: "vault",
    href: vaultPath,
    label: "Vault",
    paths: lockIconPaths,
  },
  {
    page: "contacts",
    href: contactsPath,
    label: "Contacts",
    paths: peopleIconPaths,
  },
] as const;

const linksDestination = {
  page: "links",
  href: linksPage,
  label: "Links",
  paths: linkIconPaths,
} as const;

const searchDestination = {
  page: "search",
  href: searchPath,
  label: "Search",
  paths: ["M21 21l-5-5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z"],
} as const;

const settingsDestination = {
  page: "settings",
  href: settingsPath,
  label: "Settings",
  paths: [
    "M12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5Z",
    "M10 3h4l.6 2.3 1.6.9 2.3-.6 2 3.5-1.7 1.7v2.4l1.7 1.7-2 3.5-2.3-.6-1.6.9L14 21h-4l-.6-2.3-1.6-.9-2.3.6-2-3.5 1.7-1.7v-2.4L3.5 9.1l2-3.5 2.3.6 1.6-.9L10 3Z",
  ],
} as const;

const desktopDestinations = [
  searchDestination,
  ...mainDestinations,
  linksDestination,
  settingsDestination,
];
const [homeDestination, ...otherMainDestinations] = mainDestinations;
const mobileDestinations = [
  searchDestination,
  homeDestination,
  linksDestination,
  ...otherMainDestinations,
  settingsDestination,
];

const primaryPages = new Set<Page>([
  "search",
  "home",
  "mail",
  "chat",
  "calendar",
  "tasks",
  "files",
]);
export const pilotPages = new Set<Page>([
  "home",
  "search",
  "chat",
  "calendar",
  "links",
  "tasks",
  "files",
  "contacts",
  "settings",
  "components",
]);
const canAccessDestination = (
  page: Page,
  isOwner: boolean,
  canReadMail: boolean,
) => isOwner || pilotPages.has(page) || (page === "mail" && canReadMail);

export const screenSwitcherDestinations = (
  currentPage: Page,
  isOwner: boolean,
  canReadMail: boolean,
) =>
  desktopDestinations.filter(
    ({ page }) =>
      page !== currentPage && canAccessDestination(page, isOwner, canReadMail),
  );

const pilotCreation = new Set([
  "task",
  "document",
  "link",
  "upload",
  "event",
  "contact",
]);
export const canCreate = (
  action: string,
  isOwner: boolean,
  canCompose: boolean,
) => (action === "email" ? canCompose : isOwner || pilotCreation.has(action));
const overflowDestinations = mobileDestinations.filter(
  ({ page }) => !primaryPages.has(page),
);
const mobileNavMedia = "(max-width: 40rem)";
const TooltipTarget = Schema.Literals([
  ...desktopDestinations.map(({ page }) => page),
  "create",
]);
type TooltipTarget = typeof TooltipTarget.Type;

export const creationShortcut = "C";

export const Model = Schema.Struct({
  mobile: Schema.Boolean,
  drawer: Schema.Boolean,
  tooltips: Schema.Record(TooltipTarget, Tooltip.Model),
  overflow: Popover.Model,
  switcher: Popover.Model,
});
type Model = typeof Model.Type;

export const init = (): Model => ({
  mobile: matchMedia(mobileNavMedia).matches,
  drawer: matchMedia(workspaceDrawerMedia).matches,
  tooltips: {
    search: Tooltip.init({ id: "nav-search" }),
    home: Tooltip.init({ id: "nav-home" }),
    links: Tooltip.init({ id: "nav-links" }),
    mail: Tooltip.init({ id: "nav-mail" }),
    chat: Tooltip.init({ id: "nav-chat" }),
    calendar: Tooltip.init({ id: "nav-calendar" }),
    tasks: Tooltip.init({ id: "nav-tasks" }),
    files: Tooltip.init({ id: "nav-files" }),
    vault: Tooltip.init({ id: "nav-vault" }),
    contacts: Tooltip.init({ id: "nav-contacts" }),
    settings: Tooltip.init({ id: "nav-settings" }),
    create: Tooltip.init({ id: "nav-create" }),
  },
  overflow: Popover.init({ id: "nav-more" }),
  switcher: Popover.init({ id: "screen-switcher" }),
});

export const Message = defineMessageUnion({
  ChangedLayout: { mobile: Schema.Boolean, drawer: Schema.Boolean },
  GotTooltipMessage: { target: TooltipTarget, message: Tooltip.Message },
  GotOverflowMessage: { message: Popover.Message },
  GotSwitcherMessage: { message: Popover.Message },
});
type Message = typeof Message.Type;

const foldTooltip = Update.foldChildAt({
  update: (model, message: typeof Tooltip.Message.Type) => {
    const { model: next, commands } = Tooltip.update(model, message);
    return { model: next, commands };
  },
  readAt: (model: Model, target: TooltipTarget) =>
    Option.some(model.tooltips[target]),
  writeAt: (model, target, tooltip) => ({
    ...model,
    tooltips: { ...model.tooltips, [target]: tooltip },
  }),
  toParentMessage: (target, message) =>
    Message.GotTooltipMessage({ target, message }),
});

const toOverflowMessage = (message: typeof Popover.Message.Type) =>
  Message.GotOverflowMessage({ message });

export const closeOverflow = () =>
  toOverflowMessage(Popover.Message.RequestedClose());

const foldOverflow = Update.foldChild({
  update: Popover.update,
  read: (model: Model) => Option.some(model.overflow),
  write: (model, overflow) => ({ ...model, overflow }),
  toParentMessage: toOverflowMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const toSwitcherMessage = (message: typeof Popover.Message.Type) =>
  Message.GotSwitcherMessage({ message });

export const closeSwitcher = () =>
  toSwitcherMessage(Popover.Message.RequestedClose());

export const updateScreenSwitcher = (
  model: typeof Popover.Model.Type,
  message: typeof Popover.Message.Type,
) =>
  Popover.update(
    model,
    // A backdrop press can blur the focused link before its click fires.
    message._tag === "BlurredPanel"
      ? Popover.Message.RequestedClose()
      : message,
  );

const foldSwitcher = Update.foldChild({
  update: updateScreenSwitcher,
  read: (model: Model) => Option.some(model.switcher),
  write: (model, switcher) => ({ ...model, switcher }),
  toParentMessage: toSwitcherMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    ChangedLayout: ({ mobile, drawer }) => {
      if (model.mobile === mobile && model.drawer === drawer) return { model };
      return Update.combine<Model, Message>({ ...model, mobile, drawer }, [
        (next) =>
          !mobile && next.overflow.isOpen
            ? foldOverflow(next, Popover.Message.RequestedClose())
            : { model: next },
        (next) =>
          next.switcher.isOpen
            ? foldSwitcher(next, Popover.Message.RequestedClose())
            : { model: next },
      ]);
    },
    GotTooltipMessage: ({ target, message }) =>
      foldTooltip(model, target, message),
    GotOverflowMessage: ({ message }) => foldOverflow(model, message),
    GotSwitcherMessage: ({ message }) => foldSwitcher(model, message),
  });

const WatchNavigationLayout = Mount.defineStream("WatchNavigationLayout", {
  messages: [Message.ChangedLayout],
  execute: () => {
    const mobile = matchMedia(mobileNavMedia);
    const drawer = matchMedia(workspaceDrawerMedia);
    const layout = () =>
      Message.ChangedLayout({ mobile: mobile.matches, drawer: drawer.matches });
    return Stream.merge(
      Stream.fromEventListener<MediaQueryListEvent>(mobile, "change"),
      Stream.fromEventListener<MediaQueryListEvent>(drawer, "change"),
    ).pipe(Stream.map(layout), Stream.prepend([layout()]));
  },
});

export const screenSwitcherView = <ParentMessage>(
  page: Page,
  model: typeof Popover.Model.Type,
  isOwner: boolean,
  canReadMail: boolean,
  toParentMessage: (message: typeof Popover.Message.Type) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const current = desktopDestinations.find(
    (destination) => destination.page === page,
  )!;
  return Popover.view(
    {
      model,
      label: "Switch screen",
      triggerLabel: `${current.label}, switch screen`,
      trigger: h.span(
        [h.Class("workspace-switcher-label")],
        [current.label, outlineIcon(h, ["m6 9 6 6 6-6"])],
      ),
      triggerButton: { variant: "ghost", size: "sm" },
      triggerAttributes: [h.DataAttribute("screen-switcher", "")],
      panelClassName: "workspace-switcher-panel",
      placement: "bottom-start",
      focusSelector: '[data-slot="navigation-link"]',
      content: navigationLinks(
        {
          label: "Screens",
          variant: "sidebar",
          destinations: screenSwitcherDestinations(
            page,
            isOwner,
            canReadMail,
          ).map(({ href, label, paths }) => ({
            href,
            label,
            icon: outlineIcon(h, paths),
          })),
        },
        h,
      ),
      toParentMessage,
    },
    h,
  );
};

const overflowNavigation = <ParentMessage>(
  page: Page,
  model: Model,
  toParentMessage: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const current = overflowDestinations.find(
    (destination) => destination.page === page,
  );
  return h.div(
    [
      h.Class("app-nav-more"),
      h.DataAttribute("current", String(current !== undefined)),
    ],
    [
      Popover.view(
        {
          model: model.overflow,
          label: "More destinations",
          triggerLabel: current
            ? `More destinations, current page: ${current.label}`
            : "More destinations",
          trigger: ellipsisIcon(h),
          triggerClassName: "app-nav-link",
          placement: "top-end",
          focusSelector: '[data-slot="navigation-link"]',
          content: navigationLinks(
            {
              label: "Additional destinations",
              variant: "sidebar",
              destinations: overflowDestinations.map((destination) => ({
                href: destination.href,
                label: destination.label,
                icon: outlineIcon(h, destination.paths),
                current: page === destination.page,
              })),
            },
            h,
          ),
          toParentMessage: (message) =>
            toParentMessage(toOverflowMessage(message)),
        },
        h,
      ),
    ],
  );
};

export const navigationView = <ParentMessage>(
  page: Page,
  unreadCount: number,
  isOwner: boolean,
  canReadMail: boolean,
  model: Model,
  create: { dialogId: string; onClick: ParentMessage },
  toParentMessage: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const [search, ...links] = (
    model.mobile ? mobileDestinations : desktopDestinations
  )
    .filter(({ page }) => canAccessDestination(page, isOwner, canReadMail))
    .map((destination) => {
      const count = destination.page === "mail" ? unreadCount : 0;
      const link = Tooltip.tooltip(
        {
          model: model.tooltips[destination.page],
          content: destination.label,
          toParentMessage: (message) =>
            toParentMessage(
              Message.GotTooltipMessage({
                target: destination.page,
                message,
              }),
            ),
          renderTrigger: (attributes) =>
            h.a(
              [
                ...attributes,
                h.Class("app-nav-link"),
                h.Href(destination.href),
                h.AriaLabel(
                  count
                    ? `${destination.label}, ${count} unread`
                    : destination.label,
                ),
                ...(page === destination.page ? [h.AriaCurrent("page")] : []),
              ],
              [
                h.svg(
                  [
                    h.ViewBox("0 0 24 24"),
                    h.Fill("none"),
                    h.Stroke("currentColor"),
                    h.StrokeWidth("1.75"),
                    h.StrokeLinecap("round"),
                    h.StrokeLinejoin("round"),
                    h.AriaHidden(true),
                  ],
                  destination.paths.map((path) => h.path([h.D(path)], [])),
                ),
                ...(count ? [unreadBadge(h, count)] : []),
              ],
            ),
        },
        h,
      );
      return h.div(
        [
          h.Key(destination.page),
          h.Class(
            destination.page === "settings"
              ? "app-nav-destination app-nav-settings"
              : "app-nav-destination",
          ),
          ...(isOwner && !primaryPages.has(destination.page)
            ? [h.DataAttribute("overflow", "")]
            : []),
        ],
        [link],
      );
    });
  const createButton = h.div(
    [h.Key("create"), h.Class("app-nav-create")],
    [
      Tooltip.tooltip(
        {
          model: model.tooltips.create,
          content: ["Create", kbd(creationShortcut, h)],
          toParentMessage: (message) =>
            toParentMessage(
              Message.GotTooltipMessage({ target: "create", message }),
            ),
          renderTrigger: (attributes) =>
            button(
              {
                variant: "ghost",
                size: "icon",
                ariaLabel: "Create",
                dialogId: create.dialogId,
                onClick: create.onClick,
                attributes: [
                  ...attributes,
                  h.Attribute("aria-keyshortcuts", creationShortcut),
                ],
                children: [plusIcon(h, "22")],
              },
              h,
            ),
        },
        h,
      ),
    ],
  );

  return h.nav(
    [
      h.Class("app-nav"),
      h.AriaLabel("Main navigation"),
      h.OnMount(mapMessage(WatchNavigationLayout(), toParentMessage)),
    ],
    [
      search ?? h.empty,
      ...(model.mobile ? [...links, createButton] : [createButton, ...links]),
      ...(isOwner ? [overflowNavigation(page, model, toParentMessage, h)] : []),
    ],
  );
};
