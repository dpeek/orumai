import { Dialog } from "@orumai/ui";
import {
  AlertDialog,
  backIconPaths,
  button,
  NavigationDrawer,
  pillLinks,
  sidebarLinks,
  outlineIcon,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { mapMessage } from "foldkit/mount";
import * as Attachments from "./inbox-attachments.ts";
import { composeView } from "./inbox-compose-view.ts";
import {
  conversationActions,
  ConversationActions,
  conversationActionsProjection,
  Reader,
  readerProjection,
  readerView,
} from "./inbox-conversation-view.ts";
import { view as filterView } from "./inbox-filter-view.ts";
import {
  folderPath,
  isInboxView,
  mailPath,
  supportsMailFilters,
} from "./inbox-contract.ts";
import { List, listProjection, listView } from "./inbox-list-view.ts";
import * as Inbox from "./inbox.ts";
import { Event, interact, type H } from "./inbox-view-shared.ts";
import { Mailbox, mailboxUrl } from "./mail-settings-contract.ts";
import {
  isWorkspaceSplit,
  screenHeader,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutAction,
  type ScreenSwitcherInputs,
} from "./workspace.ts";

const { Message } = Inbox;
const model = Inbox.Model.fields;

const Navigation = Schema.Struct({
  mailboxId: model.mailboxId,
  folder: model.folder,
  drawer: model.folderSheet,
  readOnly: model.readOnly,
  mailboxes: Schema.Array(Mailbox),
  unread: Schema.Number,
});
type Navigation = typeof Navigation.Type;

const Trash = Schema.Struct({
  open: Schema.Boolean,
  disabled: Schema.Boolean,
  pending: Schema.Boolean,
  error: model.emptyTrashError,
});
const Screen = UiSchema.TaggedEnum({
  Sidebar: { navigation: Navigation },
  Drawer: { navigation: Navigation },
  NavigationControls: { visible: Schema.Boolean, drawer: model.folderSheet },
  ListControls: {
    filters: Schema.NullOr(model.filters),
    readOnly: model.readOnly,
    trash: Schema.NullOr(Trash),
  },
  Priority: {
    folder: model.folder,
    mailboxId: model.mailboxId,
    counts: model.unreadSummary.fields.unreadByPriority,
  },
  Loading: { label: Schema.String },
  Layout: { split: Schema.Boolean },
  ConversationActions: { actions: ConversationActions },
  Messages: { list: List },
  Reader: { reader: Reader },
  Composer: { compose: model.compose },
  EmptyTrash: { trash: Trash },
});

const element = CustomElement.define({
  tag: "orumai-inbox-view",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Event.cases.Interacted },
});
const mailboxIcons = {
  inbox:
    "M4 12l2.5-7h11l2.5 7v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6Zm0 0h4l2 3h4l2-3h4",
  sent: "m21 3-6 18-4-8-8-4 18-6Zm0 0L11 13",
  all: "M5 8h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Zm0 1 7 6 7-6M7 4h10",
  archive: "M4 8h16v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8Zm-1-4h18v4H3zM10 12h4",
  trash: "M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
};
const folderNavigation = (
  { mailboxId, folder, mailboxes, unread, readOnly }: Navigation,
  h: H,
) => {
  const showMailboxes = mailboxes.length > 1 || mailboxId !== null;
  return h.div.class("inbox-folder-navigation").children(
    showMailboxes && [
      sidebarLinks(
        "Mailboxes",
        [
          {
            href: mailPath,
            label: "All mailboxes",
            icon: outlineIcon(h, [mailboxIcons.all]),
            current: mailboxId === null,
          },
          ...mailboxes.map(({ id, name }) => ({
            href: mailboxUrl(mailPath, id),
            label: name,
            icon: outlineIcon(h, [mailboxIcons.inbox]),
            current: mailboxId === id,
          })),
        ],
        h,
      ),
      h.hr.class("mailbox-nav-divider"),
    ],
    sidebarLinks(
      "Mailbox navigation",
      (["inbox", "sent", "all", "archive", "trash"] as const)
        .filter((candidate) => !readOnly || candidate !== "trash")
        .map((candidate) => ({
          href: mailboxUrl(folderPath(candidate), mailboxId),
          label: Inbox.mailboxLabels[candidate],
          icon: outlineIcon(h, [mailboxIcons[candidate]]),
          current:
            candidate === folder ||
            (candidate === "inbox" && isInboxView(folder)),
          unread: candidate === "inbox" ? unread : 0,
        })),
      h,
    ),
  );
};

const drawerView = (navigation: Navigation, h: H) =>
  NavigationDrawer(h, {
    props: {
      config: {
        id: navigation.drawer.id,
        title: "Mail folders",
        triggerId: `${navigation.drawer.id}-button`,
        open: navigation.drawer.isOpen,
        hasHeaderActions: false,
        contentInSlots: true,
      },
    },
    slots: { content: folderNavigation(navigation, h) },
    onEmit: {
      Dismissed: () => interact(Inbox.closeFolderSheet()),
      Closed: () =>
        interact(
          Message.GotFolderSheetMessage({
            message: Dialog.Message.CompletedCloseDialog(),
          }),
        ),
    },
  });

const InboxView = Html.component({
  name: "InboxView",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) =>
    h.div.class("inbox-view-content").children(
      h.props.screen &&
        Screen.match(h.props.screen, {
          Sidebar: ({ navigation }) => folderNavigation(navigation, h),
          Drawer: ({ navigation }) => drawerView(navigation, h),
          NavigationControls: ({ visible, drawer }) =>
            h.div.class("inbox-navigation-controls").children(
              !visible &&
                button(h, {
                  variant: "ghost",
                  size: "icon-sm",
                  onPress: interact(Message.RequestedBack()),
                })
                  .attr("aria-label", "Back")
                  .children(outlineIcon(h, backIconPaths)),
              h.div.class("workspace-drawer-trigger").children(
                button(h, {
                  variant: "ghost",
                  size: "icon-sm",
                  onPress: interact(
                    Message.GotFolderSheetMessage({
                      message: Dialog.Message.RequestedOpen(),
                    }),
                  ),
                })
                  .attrs({
                    id: `${drawer.id}-button`,
                    "aria-label": "Mail folders",
                    "aria-expanded": drawer.isOpen ? "true" : "false",
                    "aria-haspopup": "dialog",
                    "aria-controls": drawer.id,
                  })
                  .children(outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])),
              ),
            ),
          ListControls: ({ filters, readOnly, trash }) =>
            trash
              ? button(h, {
                  size: "sm",
                  variant: "outline",
                  props: { disabled: trash.disabled || trash.pending },
                  onPress: interact(Message.OpenedEmptyTrashDialog()),
                })
                  .attrs({
                    id: Inbox.emptyTrashButtonId,
                    "aria-expanded": trash.open ? "true" : "false",
                    "aria-haspopup": "dialog",
                    "aria-controls": Inbox.emptyTrashDialogId,
                  })
                  .children("Empty trash")
              : filters
                ? filterView(filters, readOnly, h, (message) =>
                    interact(Inbox.toFiltersMessage(message)),
                  )
                : undefined,
          Priority: ({ folder, mailboxId, counts }) =>
            pillLinks(
              "Inbox priority",
              (["signal", "noise"] as const).map((priority) => {
                const destination = priority === "signal" ? "inbox" : "noise";
                return {
                  href: mailboxUrl(folderPath(destination), mailboxId),
                  label: priority === "signal" ? "Signal" : "Noise",
                  current: destination === folder,
                  unread: counts?.[priority],
                };
              }),
              h,
            ),
          Loading: ({ label }) =>
            h.span.class("inbox-list-indicator").children(spinner(label, h)),
          Layout: ({ split }) => {
            const { label, paths } = workspaceLayoutAction(split);
            return button(h, {
              size: "icon-sm",
              variant: "ghost",
              onPress: interact(Message.ToggledSplitView()),
            })
              .attr("aria-label", label)
              .children(outlineIcon(h, paths));
          },
          ConversationActions: ({ actions }) => conversationActions(actions, h),
          Messages: ({ list }) => listView(list, h),
          Reader: ({ reader }) => readerView(reader, h),
          Composer: ({ compose }) =>
            composeView(compose, h, (message) =>
              interact(Inbox.toComposeMessage(message)),
            ),
          EmptyTrash: ({ trash }) =>
            AlertDialog(h, {
              props: {
                config: {
                  id: Inbox.emptyTrashDialogId,
                  triggerId: Inbox.emptyTrashButtonId,
                  open: trash.open,
                  title: "Empty Trash?",
                  description:
                    "All messages in Trash and their attachments will be permanently deleted.",
                  confirmLabel: "Empty trash",
                  pendingLabel: "Emptying Trash…",
                  pending: trash.pending,
                  disabled: false,
                  error: trash.error,
                },
              },
              onEmit: {
                Confirmed: () => interact(Message.ConfirmedEmptyTrash()),
                Dismissed: () => interact(Message.DismissedEmptyTrashDialog()),
                Closed: () => interact(Message.ClosedEmptyTrashDialog()),
              },
            }),
        }),
    ),
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, InboxView, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

const host = <Parent>(
  h: HtmlBuilder<Parent>,
  emit: (message: Inbox.Message) => NoInfer<Parent>,
  screen: typeof Screen.Type,
  inert = false,
  unmount?: Inbox.Message,
) => {
  const view = element.withMessage(h);
  return view([
    h.Key(screen._tag),
    view.Screen(screen),
    view.OnInteracted(({ message }) => emit(message)),
    ...(inert ? [h.Inert(true)] : []),
    ...(unmount ? [h.OnUnmount(emit(unmount))] : []),
  ]);
};

export const composer = <Parent>(
  compose: Inbox.Model["compose"],
  h: HtmlBuilder<Parent>,
  emit: (message: Inbox.Message) => NoInfer<Parent>,
) => host(h, emit, Screen.Composer({ compose }));

export const view = <Parent>(
  snapshot: Inbox.Model,
  {
    mailboxes,
    screenSwitcher,
  }: ScreenSwitcherInputs & { mailboxes: readonly Mailbox[] | null },
  h: HtmlBuilder<Parent>,
  emit: (message: Inbox.Message) => NoInfer<Parent>,
) => {
  const model = Inbox.readerModel(snapshot);
  const { mailboxId, folder, readOnly, selected, listRequest } = model;
  const mailbox = mailboxes?.find(({ id }) => id === mailboxId);
  const unavailable = mailboxId !== null && mailboxes !== null && !mailbox;
  const split = isWorkspaceSplit(model.layout);
  const visible = Inbox.isListVisible(model);
  const showPriority = !readOnly && visible && isInboxView(folder);
  const navigation: Navigation = {
    mailboxId,
    folder,
    readOnly,
    drawer: model.folderSheet,
    mailboxes: mailboxes ?? [],
    unread: Inbox.visibleUnreadCount(model),
  };
  const trash =
    !readOnly && folder === "trash" && selected === null
      ? {
          open: model.emptyTrashDialogOpen,
          disabled: !Inbox.canEmptyTrash(model),
          pending: model.emptyTrashRequest !== null,
          error: model.emptyTrashError,
        }
      : null;
  const hosted = (screen: typeof Screen.Type, unmount?: Inbox.Message) =>
    host(h, emit, screen, screen._tag === "Messages" && !visible, unmount);
  const indicator =
    visible && listRequest
      ? hosted(
          Screen.Loading({
            label:
              listRequest.cursor !== null
                ? "Loading more messages…"
                : model.list
                  ? "Refreshing messages…"
                  : "Loading messages…",
          }),
        )
      : h.empty;
  const entry = model.entry;
  return workspace(
    {
      className: "inbox",
      attributes: [
        h.Key("mail-workspace"),
        h.OnMount(mapMessage(WatchWorkspaceWidth(), emit)),
      ],
      layout: split ? "split" : "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          title: mailbox
            ? `${mailbox.name} · ${Inbox.mailboxLabels[folder]}`
            : Inbox.mailboxLabels[folder],
          navigation: [
            hosted(
              Screen.NavigationControls({ visible, drawer: model.folderSheet }),
            ),
          ],
          controls: [
            hosted(
              Screen.ListControls({
                filters:
                  visible && supportsMailFilters(folder) ? model.filters : null,
                readOnly,
                trash,
              }),
            ),
            ...(showPriority ? [] : [indicator]),
          ],
          viewControls: showPriority
            ? [
                hosted(
                  Screen.Priority({
                    mailboxId,
                    folder,
                    counts: model.unreadSummary.unreadByPriority,
                  }),
                ),
                indicator,
              ]
            : undefined,
          endControls: model.layout.wide
            ? [hosted(Screen.Layout({ split: model.layout.split }))]
            : [],
        },
        h,
      ),
      detailHeader: split
        ? screenHeader(
            {
              pane: "detail",
              endControls:
                selected && folder !== "trash"
                  ? [
                      hosted(
                        Screen.ConversationActions({
                          actions: conversationActionsProjection(model),
                        }),
                      ),
                    ]
                  : [],
            },
            h,
          )
        : h.empty,
      sidebar: {
        switcher: screenSwitcher,
        content: hosted(Screen.Sidebar({ navigation })),
      },
      list: hosted(
        Screen.Messages({ list: listProjection(model, unavailable) }),
        Message.UnmountedList(),
      ),
      detail: selected
        ? hosted(Screen.Reader({ reader: readerProjection(model) }))
        : undefined,
      hasSelection: selected !== null,
      sheet: hosted(
        Screen.Drawer({ navigation }),
        model.folderSheet.isOpen
          ? Message.GotFolderSheetMessage({
              message: Dialog.Message.Unmounted(),
            })
          : undefined,
      ),
      dialog: trash
        ? hosted(Screen.EmptyTrash({ trash }))
        : entry?.attachments?.length
          ? h.submodel({
              slotId: `inbox-attachments-${entry.id}`,
              view: Attachments.previewView,
              model: {
                id: entry.id,
                attachments: entry.attachments,
                state: model.attachmentPreview,
                trash: folder === "trash",
              },
              toParentMessage: (message) =>
                emit(Inbox.toAttachmentMessage(message)),
            })
          : undefined,
    },
    h,
  );
};
