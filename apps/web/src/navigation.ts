import { Html as BrowserHtml } from "effect/ui/html";
import { vaultPath } from "@orumai/core";
import {
  buttonClassName,
  calendarIconPaths,
  ellipsisIconPaths,
  filesIconPaths,
  linkIconPaths,
  lockIconPaths,
  mailIconPaths,
  messageCircleIconPaths,
  peopleIconPaths,
  plusIconPaths,
  Popover,
  taskIconPaths,
  ActionMenu as DropdownMenu,
  TooltipGroup,
  type TooltipGroupItem,
} from "@orumai/ui";
import { Schema, Stream } from "effect";
import type { Html } from "effect/ui/html";
import type * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { calendarPath } from "./calendar-contract.ts";
import { chatPath } from "./chat-contract.ts";
import { filesPath } from "./files-contract.ts";
import { mailPath } from "./inbox-contract.ts";
import { linksPage } from "./links-client.ts";
import { profileInitials } from "./people.ts";
import { contactsPath, selfProfilePhotoPath } from "./people-contract.ts";
import { searchPath } from "./search-contract.ts";
import { settingsPath, settingsSectionPath } from "./settings-route.ts";
import { tasksPath } from "./tasks-contract.ts";
import { workspaceDrawerMedia, workspaceSourceLabel } from "./workspace.ts";
import type { Page } from "./workspace-route.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const createButtonId = "app-nav-create";

const mainDestinations = [
  {
    page: "search",
    href: searchPath,
    label: "Search",
    paths: ["m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z", "M9 21v-7h6v7"],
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
  ...mainDestinations,
  linksDestination,
  settingsDestination,
];
const [searchDestination, ...otherMainDestinations] = mainDestinations;
const mobileDestinations = [
  searchDestination,
  linksDestination,
  ...otherMainDestinations,
];

const primaryPages = new Set<Page>([
  "search",
  "mail",
  "chat",
  "calendar",
  "tasks",
  "files",
]);
export const pilotPages = new Set<Page>([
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
export const creationShortcut = "C";

export const Model = Schema.Struct({
  mobile: Schema.Boolean,
  drawer: Schema.Boolean,
  overflowOpen: Schema.Boolean,
  switcherOpen: Schema.Boolean,
});
type Model = typeof Model.Type;

export const init = (): Model => ({
  mobile: matchMedia(mobileNavMedia).matches,
  drawer: matchMedia(workspaceDrawerMedia).matches,
  overflowOpen: false,
  switcherOpen: false,
});

export const Message = MessageSchema.TaggedEnum({
  ChangedLayout: { mobile: Schema.Boolean, drawer: Schema.Boolean },
  ChangedOverflowOpen: { open: Schema.Boolean },
  ChangedSwitcherOpen: { open: Schema.Boolean },
});
type Message = typeof Message.Type;

export const closeOverflow = () => Message.ChangedOverflowOpen({ open: false });
export const closeSwitcher = () => Message.ChangedSwitcherOpen({ open: false });

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    ChangedLayout: ({ mobile, drawer }) => {
      if (model.mobile === mobile && model.drawer === drawer) return { model };
      return {
        model: {
          ...model,
          mobile,
          drawer,
          switcherOpen: false,
          overflowOpen: mobile === model.mobile && model.overflowOpen,
        },
      };
    },
    ChangedOverflowOpen: ({ open }) => ({
      model: { ...model, overflowOpen: open },
    }),
    ChangedSwitcherOpen: ({ open }) => ({
      model: { ...model, switcherOpen: open },
    }),
  });

export const watchNavigationLayout = () =>
  Stream.suspend(() => {
    const mobile = matchMedia(mobileNavMedia);
    const drawer = matchMedia(workspaceDrawerMedia);
    const layout = () =>
      Message.ChangedLayout({
        mobile: mobile.matches,
        drawer: drawer.matches,
      });
    return Stream.merge(
      Stream.fromEventListener<MediaQueryListEvent>(mobile, "change"),
      Stream.fromEventListener<MediaQueryListEvent>(drawer, "change"),
    ).pipe(Stream.map(layout), Stream.prepend([layout()]));
  });

export const screenSwitcherView = <ParentMessage>(
  page: Page,
  open: boolean,
  isOwner: boolean,
  canReadMail: boolean,
  onOpenChange: (open: boolean) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  id = "screen-switcher",
) => {
  const current = desktopDestinations.find(
    (destination) => destination.page === page,
  )!;
  return Popover.navigation(
    {
      id,
      open,
      label: "Switch screen",
      triggerText: current.label,
      triggerLabel: `${current.label}, switch screen`,
      links: screenSwitcherDestinations(page, isOwner, canReadMail).map(
        ({ href, label, paths }) => ({ href, label, iconPaths: paths }),
      ),
      onOpenChange,
    },
    h,
  );
};

export type AccountMenuInputs<ParentMessage> = {
  email: string;
  name?: string;
  photo?: string | null;
  invitationLabel?: string | undefined;
  workspaces: readonly {
    id: string;
    name: string;
    initial: boolean;
    writable?: boolean;
  }[];
  activeIds: readonly string[];
  toggle: (id: string) => ParentMessage;
  signOut: ParentMessage;
  signOutDisabled?: boolean;
};

const accountMenu = <ParentMessage>(
  page: Page,
  model: Model,
  isOwner: boolean,
  canReadMail: boolean,
  account: AccountMenuInputs<ParentMessage>,
  toParentMessage: (message: Message) => ParentMessage,
  h: Html.H<ParentMessage>,
) => {
  const { mobile } = model;
  const { email, name, photo } = account;
  const extra = mobile
    ? overflowDestinations.filter(({ page }) =>
        canAccessDestination(page, isOwner, canReadMail),
      )
    : [];
  const current = [...extra, settingsDestination].find(
    ({ page: key }) => key === page,
  );
  const label = mobile
    ? "More destinations, account and workspaces"
    : "Account and workspaces";
  return h.div
    .class(mobile ? "app-nav-more" : "app-nav-settings")
    .attr("data-current", String(current !== undefined))
    .children(
      DropdownMenu(h, {
        key: "nav-more",
        props: {
          menuId: "nav-more",
          label,
          open: model.overflowOpen,
          triggerSize: "icon",
          contextLabel: null,
          rowLinkId: null,
          hideRowTrigger: false,
          triggers: [
            {
              label: current
                ? `${label}, current page: ${current.label}`
                : label,
              className: "app-nav-link account-trigger",
              ...(mobile
                ? { iconPaths: ellipsisIconPaths }
                : {
                    avatar: {
                      fallback: profileInitials(name ?? "", email),
                      src: photo ? selfProfilePhotoPath(photo) : null,
                    },
                  }),
            },
          ],
          content: {
            options: { side: "top", align: mobile ? "end" : "start" },
            header: name
              ? { title: name, description: email }
              : { title: email },
            groups: [{ id: "workspaces", label: "Workspaces" }],
            items: [
              ...extra.map(({ page: destination, href, label, paths }) => ({
                action: href,
                label,
                href,
                iconPaths: paths,
                current: page === destination,
                closeOnClick: true,
              })),
              ...account.workspaces.map((workspace, index) => {
                const checked = account.activeIds.includes(workspace.id);
                return {
                  action: workspace.id,
                  group: "workspaces",
                  label: workspaceSourceLabel(workspace, account.workspaces),
                  ...(workspace.writable === false
                    ? { detail: "Read-only" }
                    : {}),
                  selection: "checkbox" as const,
                  checked,
                  disabled: checked && account.activeIds.length === 1,
                  closeOnClick: false,
                  separatorBefore: index === 0,
                };
              }),
              {
                action: settingsSectionPath("workspaces"),
                label: account.invitationLabel ?? "Manage workspaces",
                href: settingsSectionPath("workspaces"),
                iconPaths: peopleIconPaths,
                separatorBefore: true,
                closeOnClick: true,
              },
              {
                action: settingsPath,
                label: "Account settings",
                href: settingsPath,
                iconPaths: settingsDestination.paths,
                closeOnClick: true,
              },
              {
                action: "sign-out",
                label: "Sign out",
                iconPaths: ["M9 4H4v16h5", "M9 12h12m-5-5 5 5-5 5"],
                disabled: account.signOutDisabled ?? false,
              },
            ],
          },
        },
        onEmit: {
          Opened: () =>
            toParentMessage(Message.ChangedOverflowOpen({ open: true })),
          Closed: () => toParentMessage(closeOverflow()),
          Submenu: () => undefined,
          Picked: ({ action, checked }) =>
            checked !== undefined
              ? account.toggle(action)
              : action === "sign-out"
                ? account.signOut
                : toParentMessage(closeOverflow()),
        },
      }),
    );
};

export const navigationView = <ParentMessage>(
  page: Page,
  unreadCount: number,
  isOwner: boolean,
  canReadMail: boolean,
  model: Model,
  syncing: boolean,
  create: { dialogId: string; onClick: ParentMessage },
  toParentMessage: (message: Message) => ParentMessage,
  h: Html.H<ParentMessage>,
  account: AccountMenuInputs<ParentMessage>,
) => {
  const [search, ...links] = (
    model.mobile ? mobileDestinations : desktopDestinations
  )
    .filter(
      ({ page }) =>
        page !== "settings" && canAccessDestination(page, isOwner, canReadMail),
    )
    .map((destination): TooltipGroupItem => {
      const count = destination.page === "mail" ? unreadCount : 0;
      return {
        id: destination.page,
        rootClassName: primaryPages.has(destination.page)
          ? "app-nav-destination"
          : "app-nav-destination app-nav-overflow",
        label: destination.label,
        ...(count
          ? { ariaLabel: `${destination.label}, ${count} unread` }
          : {}),
        iconPaths: destination.page === "search" ? [] : destination.paths,
        ...(destination.page === "search" && {
          iconSize: 22,
          logo: { id: "primary-search-logo", loading: syncing },
        }),
        disabled: model.mobile,
        trigger: {
          _tag: "Link",
          href: destination.href,
          current: page === destination.page,
          className: "app-nav-link",
          unreadCount: count,
        },
      };
    });
  const createButton: TooltipGroupItem = {
    id: "create",
    rootClassName: "app-nav-create",
    label: "Create",
    iconPaths: plusIconPaths,
    iconSize: 22,
    disabled: model.mobile,
    shortcut: { keys: creationShortcut, keycaps: [creationShortcut] },
    trigger: {
      _tag: "Button",
      activates: true,
      className: buttonClassName({ variant: "ghost", size: "icon" }),
      id: createButtonId,
      dialogId: create.dialogId,
    },
  };

  return h.nav
    .class("app-nav")
    .attr("aria-label", "Main navigation")
    .children(
      TooltipGroup(h, {
        props: {
          items: [
            ...(search ? [search] : []),
            ...(model.mobile
              ? [...links, createButton]
              : [createButton, ...links]),
          ],
        },
        onEmit: { Activated: () => create.onClick },
      }),
      accountMenu(
        page,
        model,
        isOwner,
        canReadMail,
        account,
        toParentMessage,
        h,
      ),
    );
};
