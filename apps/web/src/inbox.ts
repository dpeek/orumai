import { matchMessage } from "@orumai/ui/match-message";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { MailboxId } from "@orumai/core/mail-import";
import {
  mailFetch,
  selectedMailbox,
  selectedMailboxUrl,
} from "./mailbox-client.ts";
import {
  Dialog,
  DropdownMenu,
  ItemActionMenu,
  noiseIconPath,
  Popover,
  trashIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Render from "./route-dom.ts";
import * as Update from "./route-update.ts";
import { focus } from "./route-dom.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import {
  CalendarEventId,
  CalendarId,
  defaultCalendarId,
} from "./calendar-contract.ts";
import * as Attachments from "./inbox-attachments.ts";
import * as Filters from "./inbox-filters.ts";
import * as Recovery from "./inbox-recovery.ts";
import * as Compose from "./inbox-compose.ts";
import * as QuickReply from "./inbox-inline-reply.ts";
import { Action, Notification } from "./notifications.ts";
import { sentNotice } from "./inbox-send.ts";
import { loadMailConversation } from "./inbox-thread.ts";
import { conversationSubject } from "./inbox-display.ts";
import {
  allMailApiPath,
  archiveApiPath,
  CalendarInvitationWrite,
  Conversation,
  conversationApi,
  conversationArchiveApi,
  ConversationPage,
  type ConversationSummary,
  type ConversationMessage,
  conversationsApiPath,
  inboxComposeLimits,
  inboxInvitationApi,
  InboxEntry,
  MailRemoteImages,
  InboxMessageId,
  inboxOriginalApi,
  inboxReadApi,
  InboxReadStatus,
  InboxSenders,
  InboxUnread,
  InboxUnreadSummary,
  inboxUnreadPath,
  isInboxView,
  InvitationStatus,
  mailFilterCount,
  MailEntry,
  MailFolder,
  MailFilters,
  MailboxView,
  MailMessageId,
  MailPage,
  MailRoute,
  mailMessageApi,
  noiseApiPath,
  trashApiPath,
  TrashedConversation,
  replySubject,
  SentEntry,
  sentApiPath,
  SentMessageId,
  SentPage,
  SenderPriority,
  SenderRule,
  senderRuleApiPath,
  supportsMailFilters,
} from "./inbox-contract.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  workspaceDrawerMedia,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

const MessageLocation = Schema.Struct({
  folder: MailFolder,
  id: MailMessageId,
});

const isSentMessageId = Schema.is(SentMessageId);
export const mailboxLabels = {
  inbox: "Inbox",
  noise: "Inbox",
  sent: "Sent",
  all: "All mail",
  archive: "Archive",
  trash: "Trash",
} satisfies Record<MailboxView, string>;
export const emptyFolderTitles = {
  inbox: "No inbox conversations",
  noise: "No noise conversations",
  sent: "No sent messages",
  all: "No conversations yet",
  archive: "No archived conversations",
  trash: "Trash is empty",
} satisfies Record<MailboxView, string>;
const mailboxApiPaths = {
  inbox: conversationsApiPath,
  noise: noiseApiPath,
  sent: sentApiPath,
  all: allMailApiPath,
  archive: archiveApiPath,
  trash: trashApiPath,
};

const ArchiveChange = Schema.Struct({
  id: InboxMessageId,
  mailboxId: Schema.optionalKey(MailboxId),
  archived: Schema.Boolean,
});

const ArchiveRequest = Schema.Struct({
  ...ArchiveChange.fields,
  subject: Schema.optional(Schema.String),
  request: Schema.String,
  folder: MailboxView,
  selected: Schema.NullOr(MailMessageId),
});

const SenderRuleRequest = Schema.Struct({
  ...SenderRule.fields,
  request: Schema.String,
});

const messageFolder = (id: string): MailFolder =>
  isSentMessageId(id) ? "sent" : "inbox";

type RowAction =
  | typeof SenderPriority.Type
  | "archive"
  | "toggleUnread"
  | "delete"
  | "restore";
type MessageAction =
  | "toggleUnread"
  | "download"
  | "restore"
  | "loadBlockedImages"
  | "retryImages"
  | "togglePlainText";
type ConversationAction =
  typeof SenderPriority.Type | "toggleUnread" | "delete";
export const conversationMenu = DropdownMenu.create<ConversationAction>();
const messageMenu = DropdownMenu.create<MessageAction>();
const rowMenu = ItemActionMenu.create<RowAction>();
const rowActions = ItemActionMenu.init("mail-row-actions");
export const emptyTrashDialogId = "mail-empty-trash";
export const emptyTrashButtonId = "mail-empty-trash-button";
const splitViewKey = "orumai.mail.splitView";

const LiveChange = Schema.Struct({
  version: Schema.NullOr(Schema.Number),
  refreshView: Schema.Boolean,
});

export const Model = Schema.Struct({
  mailboxId: Schema.NullOr(Schema.String),
  readOnly: Schema.Boolean,
  manageableMailboxIds: Schema.Array(MailboxId),
  folder: MailboxView,
  layout: WorkspaceLayout,
  filters: Filters.Model,
  folderSheet: Dialog.Model,
  conversationMenu: DropdownMenu.Model,
  messageMenu: DropdownMenu.Model,
  rowActions: ItemActionMenu.Model,
  list: Schema.NullOr(MailPage),
  listRequest: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      cursor: Schema.NullOr(Schema.String),
      background: Schema.Boolean,
    }),
  ),
  listRefreshQueued: Schema.Boolean,
  listError: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      cursor: Schema.NullOr(Schema.String),
      background: Schema.Boolean,
    }),
  ),
  sender: Schema.NullOr(Schema.String),
  senders: Schema.Array(Schema.String),
  senderIdentities: InboxSenders.fields.senderIdentities,
  unreadSummary: InboxUnreadSummary,
  unreadRequest: Schema.NullOr(Schema.String),
  unreadRefreshQueued: Schema.Boolean,
  liveVersion: Schema.Number,
  localReadVersions: Schema.Array(Schema.Number),
  liveChangeQueued: Schema.NullOr(LiveChange),
  readRequests: Schema.Record(
    Schema.String,
    Schema.Struct({
      request: Schema.String,
      userInitiated: Schema.Boolean,
      unread: Schema.Boolean,
      previousUnread: Schema.Boolean,
      countsInInbox: Schema.Boolean,
      latestIncomingId: Schema.NullOr(InboxMessageId),
      subject: Schema.optional(Schema.String),
    }),
  ),
  readFailed: Schema.NullOr(InboxMessageId),
  selected: Schema.NullOr(MailMessageId),
  focusMessage: Schema.Boolean,
  middleRevealed: Schema.Boolean,
  active: Schema.NullOr(MessageLocation),
  thread: Schema.NullOr(Conversation),
  threadRequest: Schema.NullOr(Schema.String),
  threadRefreshQueued: Schema.Boolean,
  threadFailed: Schema.Boolean,
  entry: Schema.NullOr(MailEntry),
  invitationControls: Schema.Record(
    Schema.String,
    Schema.Struct({
      calendarId: CalendarId,
      request: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
      notice: Schema.optionalKey(Schema.String),
      toggledReviewRevision: Schema.optionalKey(CalendarEventId),
    }),
  ),
  entryRequest: Schema.NullOr(Schema.String),
  entryError: Schema.NullOr(Schema.String),
  imageRequest: Schema.NullOr(Schema.String),
  imageError: Schema.Boolean,
  showPlainText: Schema.Boolean,
  attachmentPreview: Attachments.Model,
  attachmentPopover: Popover.Model,
  deleteRequest: Schema.NullOr(
    Schema.Struct({
      id: MailMessageId,
      subject: Schema.optional(Schema.String),
      request: Schema.String,
      folder: MailFolder,
      conversationView: Schema.optionalKey(MailboxView),
      mailboxId: Schema.optionalKey(MailboxId),
    }),
  ),
  emptyTrashDialogOpen: Schema.Boolean,
  emptyTrashRequest: Schema.NullOr(Schema.String),
  emptyTrashError: Schema.NullOr(Schema.String),
  archiveRequest: Schema.NullOr(ArchiveRequest),
  senderRuleRequest: Schema.NullOr(SenderRuleRequest),
  compose: Compose.Model,
  recovery: Recovery.Model,
  quickReply: QuickReply.Model,
});
export type Model = typeof Model.Type;

export const initial: Model = {
  mailboxId: null,
  readOnly: false,
  manageableMailboxIds: [],
  folder: "inbox",
  layout: { wide: false, split: false },
  filters: Filters.initial,
  folderSheet: Dialog.init({ id: "mail-folders" }),
  conversationMenu: DropdownMenu.init({ id: "mail-conversation-actions" }),
  messageMenu: DropdownMenu.init({ id: "mail-message-actions" }),
  rowActions,
  list: null,
  listRequest: null,
  listRefreshQueued: false,
  listError: null,
  sender: null,
  senders: [],
  unreadSummary: { unreadCount: 0, version: -1 },
  unreadRequest: null,
  unreadRefreshQueued: false,
  liveVersion: -1,
  localReadVersions: [],
  liveChangeQueued: null,
  readRequests: {},
  readFailed: null,
  selected: null,
  focusMessage: false,
  middleRevealed: false,
  active: null,
  thread: null,
  threadRequest: null,
  threadRefreshQueued: false,
  threadFailed: false,
  entry: null,
  invitationControls: {},
  entryRequest: null,
  entryError: null,
  imageRequest: null,
  imageError: false,
  showPlainText: false,
  attachmentPreview: Attachments.initial,
  attachmentPopover: Popover.init({ id: "mail-attachments" }),
  deleteRequest: null,
  emptyTrashDialogOpen: false,
  emptyTrashRequest: null,
  emptyTrashError: null,
  archiveRequest: null,
  senderRuleRequest: null,
  compose: Compose.initial,
  recovery: Recovery.initial,
  quickReply: QuickReply.initial,
};

export const init = (readOnly = false): Model => ({
  ...initial,
  readOnly,
  layout: readWorkspaceLayout(splitViewKey),
});

export const isListVisible = (model: Model) =>
  model.selected === null || isWorkspaceSplit(model.layout);

export const Message = MessageSchema.TaggedEnum({
  Opened: {
    ...MailRoute.fields,
    refresh: Schema.optionalKey(Schema.Boolean),
  },
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  GotFolderSheetMessage: { message: Dialog.Message },
  GotFiltersMessage: { message: Filters.Message },
  RetriedList: {},
  RefreshedUnread: {},
  RefreshedComposeSenders: InboxSenders.fields,
  GotRecoveryMessage: { message: Recovery.Message },
  OpenedCompose: {
    mailboxId: Schema.optionalKey(Schema.String),
    triggerId: Schema.optionalKey(Schema.String),
  },
  GotComposeMessage: { message: Compose.Message },
  GotQuickReplyMessage: { message: QuickReply.Message },
  GotAttachmentMessage: { message: Attachments.Message },
  GotAttachmentPopoverMessage: { message: Popover.Message },
  LiveChanged: LiveChange.fields,
  RequestedMore: { folder: MailboxView, cursor: Schema.String },
  RetriedEntry: {},
  RetriedThread: {},
  UpdatedProfiles: {},
  ToggledMessage: MessageLocation.fields,
  RevealedMiddle: { firstMessageId: MailMessageId },
  RequestedBack: {},
  RequestedConversationArchive: {},
  RequestedPerson: {
    address: Schema.String,
    name: Schema.String,
    suggestedCompany: Schema.optionalKey(Schema.Boolean),
    suggestedDomain: Schema.optionalKey(Schema.String),
    canLinkSender: Schema.optionalKey(Schema.Boolean),
  },
  RequestedReply: {},
  RequestedReplyAll: {},
  RequestedForward: {},
  DownloadStarted: {},
  RequestedMessageDelete: { id: MailMessageId },
  DeletedEntry: {
    id: MailMessageId,
    request: Schema.String,
    conversation: Schema.optionalKey(TrashedConversation),
  },
  DeleteFailed: { request: Schema.String },
  OpenedEmptyTrashDialog: {},
  DismissedEmptyTrashDialog: {},
  ClosedEmptyTrashDialog: {},
  ConfirmedEmptyTrash: {},
  EmptiedTrash: { request: Schema.String },
  EmptyTrashFailed: { request: Schema.String },
  GotConversationMenuMessage: { message: DropdownMenu.Message },
  GotMessageMenuMessage: { message: DropdownMenu.Message },
  GotRowMenuMessage: { message: ItemActionMenu.Message },
  UnmountedList: {},
  ActivatedNotification: { action: Action },
  ArchiveChanged: { request: Schema.String },
  ArchiveFailed: { request: Schema.String, error: Schema.String },
  SenderRuleSaved: { request: Schema.String },
  SenderRuleFailed: { request: Schema.String },
  LoadedList: {
    request: Schema.String,
    page: MailPage,
  },
  ListFailed: { request: Schema.String },
  LoadedUnread: { request: Schema.String, ...InboxUnread.fields },
  UnreadFailed: { request: Schema.String },
  UpdatedReadStatus: {
    request: Schema.String,
    id: InboxMessageId,
    status: InboxReadStatus,
  },
  ReadStatusFailed: { request: Schema.String, id: InboxMessageId },
  LoadedThread: { request: Schema.String, thread: Conversation },
  ThreadFailed: { request: Schema.String },
  LoadedEntry: { request: Schema.String, entry: MailEntry },
  ChoseInvitationCalendar: { part: Schema.Number, calendarId: CalendarId },
  SavedInvitation: { part: Schema.Number },
  ToggledInvitationReview: { part: Schema.Number, revision: CalendarEventId },
  InvitationSaved: {
    part: Schema.Number,
    request: Schema.String,
    status: InvitationStatus,
    notice: Schema.optionalKey(Schema.String),
  },
  InvitationFailed: {
    part: Schema.Number,
    request: Schema.String,
    error: Schema.String,
  },
  LoadedImages: {
    request: Schema.String,
    id: MailMessageId,
    html: Schema.String,
    remoteImages: MailRemoteImages,
  },
  ImagesFailed: { request: Schema.String },
  EntryFailed: { request: Schema.String, missing: Schema.Boolean },
  SessionExpired: { request: Schema.String },
  FocusUpdated: {},
});
export type Message = typeof Message.Type;
export const toFiltersMessage = (message: typeof Filters.Message.Type) =>
  message._tag === "SessionExpired"
    ? Message.SessionExpired({ request: message.request })
    : Message.GotFiltersMessage({ message });

const foldFilters = Update.foldChild({
  update: Filters.update,
  read: (model: Model) =>
    supportsMailFilters(model.folder) && isListVisible(model)
      ? Option.some(model.filters)
      : Option.none(),
  write: (model, filters) => ({ ...model, filters }),
  toParentMessage: toFiltersMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const canEmptyTrash = (model: Model) =>
  model.folder === "trash" &&
  model.selected === null &&
  Boolean(model.list?.messages.length || model.emptyTrashError);

export const OutMessage = MessageSchema.TaggedEnum({
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
});
export type OutMessage = typeof OutMessage.Type;
type Result = Update.ReturnWithOutMessage<Model, Message, OutMessage>;
const notify = (
  result: Update.Return<Model, Message>,
  notification: Notification,
): Result => ({
  ...result,
  outMessage: OutMessage.Notify({ notification }),
});
const dismissNotification = (
  result: Update.Return<Model, Message>,
  key: string,
): Result => ({
  ...result,
  outMessage: OutMessage.DismissNotification({ key }),
});
export const archiveKey = (id: string) => `mail-archive:${id}`;
export const deleteKey = (id: string, conversation = false) =>
  conversation ? `mail-conversation-delete:${id}` : `mail-delete:${id}`;
const restoreKey = (id: string, batchId?: string) =>
  batchId ? `mail-trash-batch:${batchId}` : deleteKey(id);
export const deletionNotice = (
  id: string,
  subject: string | undefined,
  conversation?: typeof TrashedConversation.Type,
  mailboxId?: string,
): typeof Notification.Type => ({
  key: restoreKey(id, conversation?.batchId),
  variant: "Success",
  title: conversation ? "Conversation deleted." : "Email deleted.",
  description: subject,
  durationMs: 10_000,
  action: Action.RestoreMail({
    id,
    subject,
    ...(conversation && { batchId: conversation.batchId }),
    ...(mailboxId && { mailboxId }),
  }),
});
const readKey = (id: string) => `mail-read:${id}`;
export const priorityKey = (address: string) =>
  `mail-sender-priority:${address}`;
const sent = (
  result: Update.Return<Model, Message>,
  key: string,
  message: typeof Compose.Message.Type & { _tag: "Sent" },
): Result =>
  notify(result, {
    key,
    variant:
      !message.saved || message.completion === "failed"
        ? "Warning"
        : message.completion === "new-mail"
          ? "Info"
          : "Success",
    title: sentNotice(message.saved, message.completion),
  });

export const toAttachmentMessage = (
  message: typeof Attachments.Message.Type,
) =>
  message._tag === "SessionExpired"
    ? Message.SessionExpired({ request: message.request })
    : Message.GotAttachmentMessage({ message });

const foldAttachments = Update.foldChild({
  update: Attachments.update,
  read: (model: Model) => Option.some(model.attachmentPreview),
  write: (model, attachmentPreview) => ({ ...model, attachmentPreview }),
  toParentMessage: toAttachmentMessage,
});

export const toAttachmentPopoverMessage = (
  message: typeof Popover.Message.Type,
) => Message.GotAttachmentPopoverMessage({ message });
const foldAttachmentPopover = Update.foldChild({
  update: Popover.update,
  read: (model: Model) => Option.some(model.attachmentPopover),
  write: (model, attachmentPopover) => ({ ...model, attachmentPopover }),
  toParentMessage: toAttachmentPopoverMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const toRecoveryMessage = (message: typeof Recovery.Message.Type) =>
  message._tag === "SessionExpired"
    ? Message.SessionExpired({ request: message.request })
    : Message.GotRecoveryMessage({ message });
const foldRecovery = Update.foldChild({
  update: Recovery.update,
  read: (model: Model) => Option.some(model.recovery),
  write: (model, recovery) => ({ ...model, recovery }),
  toParentMessage: toRecoveryMessage,
});

export const toComposeMessage = (message: typeof Compose.Message.Type) =>
  message._tag === "SessionExpired"
    ? Message.SessionExpired({ request: message.request })
    : Message.GotComposeMessage({ message });

const foldCompose = Update.foldChild({
  update: Compose.update,
  read: (model: Model) => Option.some(model.compose),
  write: (model, compose) => ({ ...model, compose }),
  toParentMessage: toComposeMessage,
});

export const composeSender = (model: Model) =>
  model.readOnly ? model.senders[0] : (model.sender ?? model.list?.sender);

export const ownerComposeSender = (model: Model) =>
  !model.readOnly && composeSender(model);

export const replyTarget = (model: Model) => {
  const { active, entry } = model;
  if (
    model.folder === "trash" ||
    !entry ||
    entry.id !== active?.id ||
    !("receivedAt" in entry) ||
    !entry.reply
  )
    return null;
  const delivery = normalizePersonEmail(entry.reply.deliveryAddress ?? "");
  if (!model.readOnly)
    return ownerComposeSender(model)
      ? { entry, reply: entry.reply, from: delivery || null }
      : null;
  const mailboxId = entry.mailboxId;
  if (!mailboxId) return null;
  const senders = Compose.replySenders(model.senderIdentities, mailboxId);
  return senders.length
    ? {
        entry,
        reply: entry.reply,
        from: senders.includes(delivery) ? delivery : null,
        mailboxId,
      }
    : null;
};

export const toQuickReplyMessage = (message: typeof QuickReply.Message.Type) =>
  message._tag === "SessionExpired"
    ? Message.SessionExpired({ request: message.request })
    : Message.GotQuickReplyMessage({ message });

const foldQuickReply = Update.foldChild({
  update: QuickReply.update,
  read: (model: Model) => Option.some(model.quickReply),
  write: (model, quickReply) => ({ ...model, quickReply }),
  toParentMessage: toQuickReplyMessage,
});

export const closeFolderSheet = () =>
  Message.GotFolderSheetMessage({ message: Dialog.Message.RequestedClose() });

const foldFolderSheet = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.folderSheet),
  write: (model, folderSheet) => ({ ...model, folderSheet }),
  toParentMessage: (message) => Message.GotFolderSheetMessage({ message }),
  foldOutMessage: () => (model) => ({ model }),
});

const FocusAttachmentButton = Command.define("FocusMailAttachments", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${Popover.buttonId(initial.attachmentPopover.id)}`, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const FocusList = Command.define("FocusInboxConversationList", {
  args: { id: MailMessageId },
  messages: [Message.FocusUpdated],
  execute: ({ id }) => {
    const list = ".inbox:not([data-panel]) .inbox-list";
    return Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          const panel = document.querySelector<HTMLElement>(list);
          const row = panel?.querySelector<HTMLElement>(
            `[data-message-id="${CSS.escape(id)}"]`,
          );
          (row ?? panel)?.focus({ preventScroll: true });
        }),
      ),
      Effect.as(Message.FocusUpdated()),
    );
  },
});

const RecoverRowFocus = Command.define("RecoverMailRowFocus", {
  args: { folder: MailboxView, neighborId: Schema.NullOr(MailMessageId) },
  messages: [Message.FocusUpdated],
  execute: ({ folder, neighborId }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          const list = document.querySelector<HTMLElement>(
            `.inbox-list[data-folder="${folder}"]`,
          );
          if (
            list &&
            !list.closest("[inert]") &&
            document.activeElement === document.body
          ) {
            const trigger = neighborId
              ? document.getElementById(
                  ItemActionMenu.triggerId(rowActions.id, neighborId),
                )
              : null;
            const link = neighborId
              ? document.getElementById(
                  ItemActionMenu.rowLinkId(rowActions.id, neighborId),
                )
              : null;
            const target = trigger?.getClientRects().length
              ? trigger
              : (link ?? list);
            target.focus({ preventScroll: true });
          }
          return Message.FocusUpdated();
        }),
      ),
    ),
});

const FocusMessageSummary = Command.define("FocusInboxMessageSummary", {
  args: { id: MailMessageId },
  messages: [Message.FocusUpdated],
  execute: ({ id }) =>
    focus(`.inbox-reader [data-thread-message-id="${CSS.escape(id)}"]`, {
      preventScroll: true,
    }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const LoadList = Command.define("LoadInboxList", {
  args: {
    request: Schema.String,
    cursor: Schema.NullOr(Schema.String),
    folder: MailboxView,
    minimum: Schema.Number,
    filters: MailFilters,
  },
  messages: [Message.LoadedList, Message.ListFailed, Message.SessionExpired],
  execute: ({ request, cursor, folder, minimum, filters }) =>
    Effect.tryPromise(async (signal) => {
      const path = mailboxApiPaths[folder];
      const params = new URLSearchParams();
      if (supportsMailFilters(folder) && mailFilterCount(filters))
        params.set("filters", JSON.stringify(filters));
      let nextCursor = cursor;
      let page: typeof MailPage.Type | null = null;
      do {
        if (nextCursor !== null) params.set("cursor", nextCursor);
        const response = await mailFetch(
          params.size ? path + "?" + params : path,
          {
            cache: "no-store",
            signal,
          },
        );
        if (response.status === 401) return Message.SessionExpired({ request });
        if (!response.ok) return Message.ListFailed({ request });
        const payload = await response.json();
        const next =
          folder === "sent"
            ? Schema.decodeUnknownSync(SentPage)(payload)
            : Schema.decodeUnknownSync(ConversationPage)(payload);
        page = page
          ? { ...next, messages: [...page.messages, ...next.messages] }
          : next;
        nextCursor = page.cursor;
      } while (nextCursor && !page.indexing && page.messages.length < minimum);
      return Message.LoadedList({ request, page });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.ListFailed({ request }))),
    ),
});

const LoadUnread = Command.define("LoadInboxUnread", {
  args: { request: Schema.String },
  messages: [
    Message.LoadedUnread,
    Message.UnreadFailed,
    Message.SessionExpired,
  ],
  execute: ({ request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await mailFetch(inboxUnreadPath, {
        cache: "no-store",
        signal,
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.UnreadFailed({ request });
      const status = Schema.decodeUnknownSync(InboxUnread)(
        await response.json(),
      );
      return Message.LoadedUnread({ request, ...status });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.UnreadFailed({ request }))),
    ),
});

export const SetUnread = Command.define("SetInboxUnread", {
  args: {
    request: Schema.String,
    id: InboxMessageId,
    unread: Schema.Boolean,
    conversation: Schema.optionalKey(Schema.Literal(true)),
    mailboxId: Schema.optionalKey(MailboxId),
  },
  messages: [
    Message.UpdatedReadStatus,
    Message.ReadStatusFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, id, unread, mailboxId, conversation }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        mailboxUrl(inboxReadApi(id), mailboxId ?? selectedMailbox()),
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify({
            unread,
            ...(conversation && { conversation }),
          }),
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.ReadStatusFailed({ request, id });
      const status = Schema.decodeUnknownSync(InboxReadStatus)(
        await response.json(),
      );
      return Message.UpdatedReadStatus({ request, id, status });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(Message.ReadStatusFailed({ request, id })),
      ),
    ),
});

const LoadThread = Command.define("LoadMailConversation", {
  args: {
    request: Schema.String,
    id: MailMessageId,
    folder: MailboxView,
    filters: MailFilters,
  },
  messages: [
    Message.LoadedThread,
    Message.ThreadFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, id, folder, filters }) =>
    Effect.tryPromise(async (signal) => {
      const { thread, status } = await loadMailConversation(
        id,
        selectedMailbox(),
        signal,
        { folder, filters },
      );
      if (status === 401) return Message.SessionExpired({ request });
      if (status === 404)
        return Message.LoadedThread({ request, thread: { messages: [] } });
      return thread
        ? Message.LoadedThread({ request, thread })
        : Message.ThreadFailed({ request });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.ThreadFailed({ request }))),
    ),
});

const LoadEntry = Command.define("LoadInboxEntry", {
  args: {
    request: Schema.String,
    id: MailMessageId,
    folder: MailFolder,
    trash: Schema.Boolean,
  },
  messages: [Message.LoadedEntry, Message.EntryFailed, Message.SessionExpired],
  execute: ({ request, id, folder, trash }) =>
    Effect.tryPromise(async (signal) => {
      const response = await mailFetch(
        trash ? `${trashApiPath}/${id}` : mailMessageApi(folder, id),
        {
          cache: "no-store",
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok)
        return Message.EntryFailed({
          request,
          missing: response.status === 404,
        });
      const payload = await response.json();
      const entry =
        folder === "sent"
          ? Schema.decodeUnknownSync(SentEntry)(payload)
          : Schema.decodeUnknownSync(InboxEntry)(payload);
      return Message.LoadedEntry({ request, entry });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(Message.EntryFailed({ request, missing: false })),
      ),
    ),
});

const LoadImages = Command.define("LoadMailImages", {
  args: {
    request: Schema.String,
    ...MessageLocation.fields,
    includeBlocked: Schema.Boolean,
    trash: Schema.Boolean,
  },
  messages: [
    Message.LoadedImages,
    Message.ImagesFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, id, folder, includeBlocked, trash }) =>
    Effect.tryPromise(async (signal) => {
      const response = await mailFetch(
        `${trash ? `${trashApiPath}/${id}` : mailMessageApi(folder, id)}?images=${includeBlocked ? "all" : "safe"}`,
        { cache: "no-store", signal, headers: { "x-effect-auth-csrf": "1" } },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.ImagesFailed({ request });
      const preview = Schema.decodeUnknownSync(
        Schema.Struct({ html: Schema.String, remoteImages: MailRemoteImages }),
      )(await response.json());
      return Message.LoadedImages({ request, id, ...preview });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.ImagesFailed({ request }))),
    ),
});

const SaveInvitation = Command.define("SaveMailInvitation", {
  args: {
    id: InboxMessageId,
    part: Schema.Number,
    write: CalendarInvitationWrite,
    request: Schema.String,
  },
  messages: [
    Message.InvitationSaved,
    Message.InvitationFailed,
    Message.SessionExpired,
  ],
  execute: ({ id, part, write, request }) => {
    const failure =
      "removeRevision" in write
        ? "Could not remove this event. Try again."
        : "Could not save this invitation. Try again.";
    return Effect.tryPromise(async (signal) => {
      const response = await mailFetch(inboxInvitationApi(id, part), {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(write),
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok && response.status !== 409)
        return Message.InvitationFailed({
          part,
          request,
          error:
            response.status === 403 || response.status === 404
              ? "The invitation or calendar is unavailable."
              : failure,
        });
      const status = Schema.decodeUnknownSync(InvitationStatus)(
        await response.json(),
      );
      const notice =
        response.status === 409 && status.state !== "removed"
          ? "The saved event changed. Review its current details."
          : response.ok && "revision" in write
            ? "Calendar event updated."
            : undefined;
      return Message.InvitationSaved({
        part,
        request,
        status,
        ...(notice ? { notice } : {}),
      });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.InvitationFailed({
            part,
            request,
            error: failure,
          }),
        ),
      ),
    );
  },
});

export const DeleteEntry = Command.define("DeleteInboxEntry", {
  args: {
    request: Schema.String,
    ...MessageLocation.fields,
    conversationView: Schema.optionalKey(MailboxView),
    mailboxId: Schema.optionalKey(MailboxId),
  },
  messages: [
    Message.DeletedEntry,
    Message.DeleteFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, id, folder, conversationView, mailboxId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        mailboxUrl(
          conversationView ? conversationApi(id) : mailMessageApi(folder, id),
          mailboxId ?? selectedMailbox(),
        ),
        {
          method: "DELETE",
          headers: { "x-effect-auth-csrf": "1" },
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (conversationView && response.ok) {
        const conversation = Schema.decodeUnknownSync(TrashedConversation)(
          await response.json(),
        );
        return Message.DeletedEntry({ id, request, conversation });
      }
      return response.status === 204
        ? Message.DeletedEntry({ id, request })
        : Message.DeleteFailed({ request });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.DeleteFailed({ request }))),
    ),
});

const EmptyTrash = Command.define("EmptyMailTrash", {
  args: { request: Schema.String },
  messages: [
    Message.EmptiedTrash,
    Message.EmptyTrashFailed,
    Message.SessionExpired,
  ],
  execute: ({ request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await mailFetch(trashApiPath, {
        method: "DELETE",
        headers: { "x-effect-auth-csrf": "1" },
        signal,
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      return response.status === 204
        ? Message.EmptiedTrash({ request })
        : Message.EmptyTrashFailed({ request });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.EmptyTrashFailed({ request }))),
    ),
});

export const SaveArchive = Command.define("SaveConversationArchive", {
  args: { ...ArchiveChange.fields, request: Schema.String },
  messages: [
    Message.ArchiveChanged,
    Message.ArchiveFailed,
    Message.SessionExpired,
  ],
  execute: ({ id, mailboxId, archived, request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        mailboxUrl(conversationArchiveApi(id), mailboxId ?? selectedMailbox()),
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify({ archived }),
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (response.status === 204) return Message.ArchiveChanged({ request });
      return Message.ArchiveFailed({
        request,
        error:
          response.status === 409
            ? "A new reply arrived. Review it before archiving."
            : "Could not update Archive. Try again.",
      });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.ArchiveFailed({
            request,
            error: "Could not update Archive. Try again.",
          }),
        ),
      ),
    ),
});

export const SaveSenderRule = Command.define("SaveMailSenderRule", {
  args: {
    ...SenderRuleRequest.fields,
    mailboxId: Schema.optionalKey(MailboxId),
  },
  messages: [
    Message.SenderRuleSaved,
    Message.SenderRuleFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, address, priority, mailboxId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        mailboxUrl(senderRuleApiPath, mailboxId ?? selectedMailbox()),
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify({ address, priority }),
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      return response.status === 204
        ? Message.SenderRuleSaved({ request })
        : Message.SenderRuleFailed({ request });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.SenderRuleFailed({ request }))),
    ),
});

const DownloadOriginal = Command.define("DownloadInboxOriginal", {
  args: { id: InboxMessageId, trash: Schema.Boolean },
  messages: [Message.DownloadStarted],
  execute: ({ id, trash }) =>
    Effect.sync(() => {
      const link = document.createElement("a");
      link.href = selectedMailboxUrl(
        trash ? `${trashApiPath}/${id}/original` : inboxOriginalApi(id),
      );
      link.download = id;
      document.body.append(link);
      link.click();
      link.remove();
      return Message.DownloadStarted();
    }),
});

const loadList = (
  model: Model,
  cursor: string | null,
): Update.Return<Model, Message> => {
  if (model.listRequest !== null) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      listRequest: {
        id: request,
        cursor,
        background: cursor === null && model.list !== null,
      },
      listRefreshQueued: false,
      listError: null,
    },
    commands: [
      LoadList({
        request,
        cursor,
        folder: model.folder,
        filters: model.filters.selection,
        minimum:
          cursor === null ? (visibleList(model)?.messages.length ?? 0) : 0,
      }),
    ],
  };
};

const refreshList = (model: Model): Update.Return<Model, Message> =>
  model.listRequest
    ? { model: { ...model, listRefreshQueued: true } }
    : loadList(model, null);

const changeArchive = (
  model: Model,
  change: typeof ArchiveChange.Type,
  selected: Model["selected"],
  subject?: string,
): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      archiveRequest: {
        ...change,
        request,
        folder: model.folder,
        selected,
        subject,
      },
    },
    commands: [SaveArchive({ ...change, request })],
  };
};

const canArchiveIn = (
  model: Pick<Model, "manageableMailboxIds">,
  mailboxId: string | undefined,
) => mailboxId !== undefined && model.manageableMailboxIds.includes(mailboxId);

export const conversationArchiveTarget = (model: Model) => {
  if (model.folder === "sent" || model.folder === "trash") return undefined;
  const incoming = model.thread?.messages.findLast(
    ({ folder }) => folder === "inbox",
  );
  return incoming && canArchiveIn(model, incoming.mailboxId)
    ? incoming
    : undefined;
};

const loadEntry = (model: Model): Update.Return<Model, Message> => {
  if (!model.active || model.entryRequest !== null) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, entryRequest: request, entryError: null },
    commands: [
      LoadEntry({ request, ...model.active, trash: model.folder === "trash" }),
    ],
  };
};

const loadImages = (
  model: Model,
  includeBlocked = false,
): Update.Return<Model, Message> => {
  if (
    !model.active ||
    model.entry?.id !== model.active.id ||
    model.imageRequest
  )
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, imageRequest: request, imageError: false },
    commands: [
      LoadImages({
        request,
        ...model.active,
        includeBlocked,
        trash: model.folder === "trash",
      }),
    ],
  };
};

const selectMessage = (model: Model, active: Model["active"]) =>
  loadEntry({
    ...model,
    active,
    messageMenu: initial.messageMenu,
    entry: null,
    entryRequest: null,
    entryError: null,
    imageRequest: null,
    imageError: false,
    showPlainText: false,
    attachmentPreview: Attachments.initial,
    attachmentPopover: Popover.init({ id: "mail-attachments" }),
  });

const refreshThread = (model: Model): Update.Return<Model, Message> => {
  if (!model.selected) return { model };
  if (model.folder === "trash")
    return model.entry ? { model } : loadEntry(model);
  if (model.threadRequest)
    return { model: { ...model, threadRefreshQueued: true } };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      threadRequest: request,
      threadRefreshQueued: false,
      threadFailed: false,
    },
    commands: [
      LoadThread({
        id: model.selected,
        request,
        folder: model.folder,
        filters: model.filters.selection,
      }),
    ],
  };
};

const withThread = (result: Update.Return<Model, Message>) => {
  const thread = refreshThread(result.model);
  return {
    model: thread.model,
    commands: [...(result.commands ?? []), ...(thread.commands ?? [])],
  };
};

const refreshUnread = (model: Model): Update.Return<Model, Message> => {
  if (model.unreadRequest)
    return { model: { ...model, unreadRefreshQueued: true } };
  const request = crypto.randomUUID();
  return {
    model: { ...model, unreadRequest: request, unreadRefreshQueued: false },
    commands: [LoadUnread({ request })],
  };
};

const withUnread = (result: Update.Return<Model, Message>) => {
  const unread = refreshUnread(result.model);
  return {
    model: unread.model,
    commands: [...(result.commands ?? []), ...(unread.commands ?? [])],
  };
};

const afterSend = (
  result: Update.Return<Model, Message>,
  message: Extract<typeof Compose.Message.Type, { _tag: "Sent" }>,
  showReply: boolean,
): Update.Return<Model, Message> => {
  if (!message.saved && !message.completion) return result;
  const mailbox = result.model.mailboxId;
  const selected =
    showReply &&
    message.sentId &&
    (!mailbox || !message.sentMailboxId || mailbox === message.sentMailboxId)
      ? selectMessage(result.model, { id: message.sentId, folder: "sent" })
      : result;
  const list = refreshList(selected.model);
  return withUnread(
    withThread({
      model: list.model,
      commands: [...(selected.commands ?? []), ...(list.commands ?? [])],
    }),
  );
};

export const entryUnread = (model: Model) => {
  const entry = model.entry;
  if (!entry || !("receivedAt" in entry)) return false;
  return (
    model.thread?.messages.find(({ id }) => id === entry.id)?.unread ??
    entry.unread ??
    false
  );
};

type Summary = typeof ConversationSummary.Type;
type ReadStatus = typeof InboxReadStatus.Type;

const matchesReadFilter = (model: Model, row: Summary) => {
  const status = model.filters.selection.status;
  const unread = row.unreadCount > 0;
  return status === "all" || unread === (status === "unread");
};

const withUnreadIds = (row: Summary, unreadIncomingIds: readonly string[]) => ({
  ...row,
  unreadIncomingIds,
  unreadCount: unreadIncomingIds.length,
});

type ListRow = NonNullable<Model["list"]>["messages"][number];

const rowTime = (row: ListRow) =>
  "sentAt" in row ? row.sentAt : (row.receivedAt ?? row.lastMessageAt);

const compareRows = (left: ListRow, right: ListRow) =>
  rowTime(right) - rowTime(left) ||
  Number(left.id < right.id) - Number(left.id > right.id);

const retainThreadRow = (model: Model): Model["list"] => {
  const { list, thread } = model;
  const row = thread?.summary;
  // This row meets the mailbox and contact filters. Retain it across read-state changes.
  if (
    !list ||
    !row ||
    matchesReadFilter(model, row) ||
    list.messages.some(({ id }) => id === row.id)
  )
    return list;
  return { ...list, messages: [...list.messages, row].sort(compareRows) };
};

const visibleList = (model: Model): Model["list"] => {
  const { list, readRequests } = model;
  if (!list || !supportsMailFilters(model.folder)) return list;
  const pending = Object.entries(readRequests);
  if (!pending.length && model.filters.selection.status === "all") return list;
  const project = (row: Summary) => {
    const changes = pending.filter(
      ([id, change]) =>
        row.latestIncomingId === (change.latestIncomingId ?? id) ||
        row.unreadIncomingIds?.includes(id),
    );
    if (!changes.length) return row;
    const ids = new Set(row.unreadIncomingIds);
    for (const [id, { unread }] of changes) {
      if (unread) ids.add(id);
      else ids.delete(id);
    }
    return withUnreadIds(row, [...ids]);
  };
  const messages = list.messages.flatMap<ListRow>((row) => {
    if ("sentAt" in row) return [row];
    const projected = project(row);
    return matchesReadFilter(model, projected) ? [projected] : [];
  });
  return { ...list, messages };
};

export const visibleUnreadCount = (model: Model) => {
  let count = model.unreadSummary.unreadCount;
  // The three owner badges use the same confirmed snapshot. Readers have only
  // the aggregate badge and retain its optimistic read-state projection.
  if (!model.readOnly) return count;
  for (const { unread, previousUnread, countsInInbox } of Object.values(
    model.readRequests,
  ))
    if (countsInInbox) count += Number(unread) - Number(previousUnread);
  return Math.max(0, count);
};

const projectThread = (model: Model): Model["thread"] => {
  if (!model.thread || !Object.keys(model.readRequests).length)
    return model.thread;
  return {
    ...model.thread,
    messages: model.thread.messages.map((message) => {
      const change = model.readRequests[message.id];
      return change ? { ...message, unread: change.unread } : message;
    }),
  };
};

const nextReadCommand = (model: Model) => {
  const item = Object.entries(model.readRequests)[0];
  if (!item) return [];
  const [id, { request, unread }] = item;
  return [SetUnread({ id, request, unread })];
};

const setUnread = (
  model: Model,
  ids: readonly string[],
  unread: boolean,
  userInitiated = false,
  row?: Summary,
  conversation?: { latestIncomingId: string },
): Update.Return<Model, Message> => {
  const readRequests = { ...model.readRequests };
  const latestIncomingId =
    conversation?.latestIncomingId ??
    row?.latestIncomingId ??
    model.thread?.messages.findLast(({ folder }) => folder === "inbox")?.id ??
    null;
  let added = false;
  for (const id of ids) {
    if (readRequests[id]) continue;
    const message = model.thread?.messages.find((message) => message.id === id);
    const archived =
      message?.archived ??
      row?.archivedIncomingIds?.includes(id) ??
      row?.archived ??
      model.thread?.archived ??
      model.folder === "archive";
    added = true;
    readRequests[id] = {
      request: crypto.randomUUID(),
      userInitiated,
      unread,
      previousUnread: !unread,
      countsInInbox: !archived,
      latestIncomingId,
      subject:
        (conversation && model.thread
          ? conversationSubject(model.thread.messages)
          : undefined) ??
        (row ? conversationSubject([row]) : undefined) ??
        (model.entry?.id === id
          ? model.entry.subject || "(no subject)"
          : undefined),
    };
  }
  if (!added) return { model };
  const next = {
    ...model,
    list: retainThreadRow(model),
    readFailed: null,
    readRequests,
  };
  return {
    model: next,
    // Keep confirmed mailbox counts in write order.
    commands: Object.keys(model.readRequests).length
      ? []
      : nextReadCommand(next),
  };
};

const applyUnreadSummary = (
  model: Model,
  { unreadCount, unreadByPriority, version }: typeof InboxUnreadSummary.Type,
) =>
  !model.readOnly && version < model.unreadSummary.version
    ? model.unreadSummary
    : { unreadCount, version, ...(unreadByPriority && { unreadByPriority }) };

const finishUnread = (
  model: Model,
  request: string,
  status?: typeof InboxUnread.Type,
) => {
  if (request !== model.unreadRequest) return { model };
  const next = {
    ...model,
    ...(status && {
      unreadSummary: applyUnreadSummary(model, status),
      ...(model.readOnly
        ? {}
        : {
            sender: status.sender ?? null,
            senders: status.senders ?? [],
          }),
    }),
    unreadRequest: null,
  };
  return next.unreadRefreshQueued ? refreshUnread(next) : { model: next };
};

const finishReadStatus = (model: Model, id: string): Model => {
  const { [id]: _completed, ...readRequests } = model.readRequests;
  return {
    ...model,
    readRequests,
    readFailed: model.readFailed === id ? null : model.readFailed,
  };
};

const reconcileReadStatus = (
  model: Model,
  id: string,
  status: ReadStatus,
): Model => {
  const { latestIncomingId, unreadIncomingIds } = status;
  const unreadIds = new Set(unreadIncomingIds);
  const { list, thread, entry } = model;
  const summary = thread?.summary;
  const updatedSummary =
    summary?.latestIncomingId === latestIncomingId
      ? withUnreadIds(summary, unreadIncomingIds)
      : summary;
  const messages = list?.messages.map((row) =>
    "latestIncomingId" in row && row.latestIncomingId === latestIncomingId
      ? withUnreadIds(row, unreadIncomingIds)
      : row,
  );
  const related = thread?.messages.some(
    (message) => message.id === latestIncomingId || message.id === id,
  );
  const readRequests = { ...model.readRequests };
  for (const [pendingId, change] of Object.entries(readRequests)) {
    if (change.latestIncomingId === latestIncomingId)
      readRequests[pendingId] = {
        ...change,
        previousUnread: unreadIds.has(pendingId),
      };
  }
  return {
    ...model,
    unreadSummary: applyUnreadSummary(model, status),
    readRequests,
    list: list && messages ? { ...list, messages } : list,
    thread:
      thread && related
        ? {
            ...thread,
            ...(updatedSummary ? { summary: updatedSummary } : {}),
            messages: thread.messages.map((message) =>
              message.folder === "inbox"
                ? { ...message, unread: unreadIds.has(message.id) }
                : message,
            ),
          }
        : thread,
    entry:
      entry && "receivedAt" in entry && (entry.id === id || related)
        ? {
            ...entry,
            unread: entry.id === id ? status.unread : unreadIds.has(entry.id),
          }
        : entry,
  };
};

const advanceLiveVersion = (model: Model, version: number): Model => {
  const versions = new Set(
    model.localReadVersions.filter((local) => local > version),
  );
  while (versions.delete(version + 1)) version++;
  return { ...model, liveVersion: version, localReadVersions: [...versions] };
};

const catchUp = (
  model: Model,
  change: typeof LiveChange.Type,
): Update.Return<Model, Message> => {
  const { version, refreshView } = change;
  if (version !== null && version <= model.liveVersion) return { model };
  if (Object.keys(model.readRequests).length) {
    const previous = model.liveChangeQueued;
    return {
      model: {
        ...model,
        liveChangeQueued: {
          version:
            previous?.version === null || version === null
              ? null
              : Math.max(previous?.version ?? -1, version),
          refreshView: refreshView || Boolean(previous?.refreshView),
        },
      },
    };
  }
  const next = version === null ? model : advanceLiveVersion(model, version);
  return withUnread(
    refreshView ? withThread(refreshList(next)) : { model: next },
  );
};

const completeRead = (model: Model): Update.Return<Model, Message> => {
  const commands = nextReadCommand(model);
  if (commands.length) return { model, commands };
  if (!model.liveChangeQueued) return { model };
  return catchUp({ ...model, liveChangeQueued: null }, model.liveChangeQueued);
};

const restartOverlappingReads = (result: Update.Return<Model, Message>) => {
  // These requests may have captured data before the PATCH committed.
  const { listRequest, threadRequest, unreadRequest, entryRequest } =
    result.model;
  const append = (next: Update.Return<Model, Message>) => {
    result = {
      ...result,
      model: next.model,
      commands: [...(result.commands ?? []), ...(next.commands ?? [])],
    };
  };
  if (listRequest)
    append(
      loadList({ ...result.model, listRequest: null }, listRequest.cursor),
    );
  if (threadRequest)
    append(refreshThread({ ...result.model, threadRequest: null }));
  if (unreadRequest)
    append(refreshUnread({ ...result.model, unreadRequest: null }));
  if (entryRequest) append(loadEntry({ ...result.model, entryRequest: null }));
  return result;
};

const quoteMessage = (entry: typeof MailEntry.Type) => {
  const body = entry.text.trimEnd();
  if (!body) return "";
  const quote = body.replace(/\r\n?/gu, "\n").replace(/^/gmu, "> ");
  const limit = Math.floor(inboxComposeLimits.text / 2);
  const clipped = quote.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
  const from =
    (entry.people?.sender?.address || entry.from)
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 300)
      .replace(/[\uD800-\uDBFF]$/u, "") || "The sender";
  const truncated = quote.length > limit || entry.preview === "truncated";
  return `\n\n${from} wrote:\n${clipped}${truncated ? "\n> [Original message truncated]" : ""}`;
};

const openReply = (model: Model, all: boolean) => {
  const target = replyTarget(model);
  if (!target) return { model };
  const { entry, reply, from, mailboxId } = target;
  return foldCompose(
    model,
    Compose.Message.OpenedReply({
      from,
      scope: model.mailboxId,
      reply: {
        originalId: entry.id,
        threaded: reply.threaded,
        subject: replySubject(entry.subject),
        text: quoteMessage(entry),
        ...(mailboxId ? { mailboxId } : {}),
        ...(all
          ? {
              mode: "reply-all",
              to: reply.allTo || reply.cc || "",
              cc: reply.allTo ? (reply.cc ?? "") : "",
            }
          : { to: reply.to }),
      },
    }),
  );
};

export const toConversationMenuMessage = (
  message: typeof DropdownMenu.Message.Type,
) => Message.GotConversationMenuMessage({ message });

export const toMessageMenuMessage = (
  message: typeof DropdownMenu.Message.Type,
) => Message.GotMessageMenuMessage({ message });

const toRowMenuMessage = (message: ItemActionMenu.Message) =>
  Message.GotRowMenuMessage({ message });

const selectedMessage = (model: Model): Model["active"] =>
  model.active ??
  (model.selected
    ? { id: model.selected, folder: messageFolder(model.selected) }
    : null);

const changeSenderPriority = (
  model: Model,
  rule: typeof SenderRule.Type | undefined,
  priority: typeof SenderPriority.Type,
): Update.Return<Model, Message> => {
  if (!rule || model.senderRuleRequest || rule.priority === priority)
    return { model };
  const change = {
    address: rule.address,
    priority,
    request: crypto.randomUUID(),
  };
  return {
    model: { ...model, senderRuleRequest: change },
    commands: [SaveSenderRule(change)],
  };
};

const foldConversationMenu = Update.foldChild({
  update: conversationMenu.update,
  read: (model: Model) => Option.some(model.conversationMenu),
  write: (model, conversationMenu) => ({ ...model, conversationMenu }),
  toParentMessage: toConversationMenuMessage,
  foldOutMessage:
    ({ value }) =>
    (model) => {
      const capabilities = mailConversationCapabilities(model);
      if (
        !conversationActionItems(capabilities, model).some(
          ({ action, disabled }) => action === value && !disabled,
        )
      )
        return { model };
      const { anchor, read, sender, canDelete } = capabilities;
      if (value === "toggleUnread" && read)
        return setUnread(model, read.ids, read.unread, true, undefined, read);
      if (value === "delete" && anchor && canDelete && model.thread)
        return requestConversationDelete(
          model,
          anchor.id,
          conversationSubject(model.thread.messages),
          anchor.mailboxId,
        );
      return Schema.is(SenderPriority)(value) && sender
        ? changeSenderPriority(model, sender, value)
        : { model };
    },
});

const foldMessageMenu = Update.foldChild({
  update: messageMenu.update,
  read: (model: Model) => Option.some(model.messageMenu),
  write: (model, messageMenu) => ({ ...model, messageMenu }),
  toParentMessage: toMessageMenuMessage,
  foldOutMessage:
    ({ value }) =>
    (model) => {
      const { active, entry } = model;
      if (!active) return { model };
      if (value === "togglePlainText")
        return entry?.html
          ? { model: { ...model, showPlainText: !model.showPlainText } }
          : { model };
      if (value === "loadBlockedImages")
        return entry?.remoteImages?.blocked
          ? loadImages(model, true)
          : { model };
      if (value === "retryImages") return loadImages(model);
      if (value === "restore")
        return model.folder === "trash"
          ? foldRecovery(
              model,
              Recovery.Message.Restore({
                id: active.id,
                subject: entry?.subject,
              }),
            )
          : { model };
      if (model.folder === "trash" && value !== "download") return { model };
      if (active.folder !== "inbox") return { model };
      if (value === "download") {
        return {
          model,
          commands: [
            DownloadOriginal({
              id: active.id,
              trash: model.folder === "trash",
            }),
          ],
        };
      }
      return value === "toggleUnread" &&
        entry?.id === active.id &&
        "receivedAt" in entry
        ? setUnread(model, [entry.id], !entryUnread(model), true)
        : { model };
    },
});

const conversationReadIds = (
  latestIncomingId: string | undefined,
  unreadCount: number,
  unreadIncomingIds: readonly string[] = [],
) =>
  unreadCount > 0
    ? unreadIncomingIds
    : latestIncomingId
      ? [latestIncomingId]
      : [];

const rowReadTargets = (row: Summary) =>
  conversationReadIds(
    row.latestIncomingId ?? undefined,
    row.unreadCount,
    row.unreadIncomingIds,
  );

const requestConversationDelete = (
  model: Model,
  id: string,
  subject: string,
  mailboxId?: string,
): Update.Return<Model, Message> => {
  const deletion = {
    id,
    folder: messageFolder(id),
    conversationView: model.folder,
    subject,
    ...(mailboxId && { mailboxId }),
    request: crypto.randomUUID(),
  };
  return {
    model: { ...model, deleteRequest: deletion },
    commands: [DeleteEntry(deletion)],
  };
};

const foldRowMenu = Update.foldChild({
  update: rowMenu.update,
  read: (model: Model) =>
    isListVisible(model) ? Option.some(model.rowActions) : Option.none(),
  write: (model, rowActions) => ({ ...model, rowActions }),
  toParentMessage: toRowMenuMessage,
  foldOutMessage:
    ({ key, action }): Update.Step<Model, Message> =>
    (model) => {
      const row = visibleList(model)?.messages.find(({ id }) => id === key);
      if (
        !row ||
        "sentAt" in row ||
        !rowActionItems(model, row).some(
          (item) => item.action === action && !item.disabled,
        )
      )
        return { model };
      const subject = conversationSubject([row]);
      switch (action) {
        case "delete":
          return requestConversationDelete(
            model,
            row.id,
            subject,
            row.mailboxId,
          );
        case "restore":
          return foldRecovery(
            model,
            Recovery.Message.Restore({
              id: row.id,
              subject,
              ...(row.trashBatch ? { batchId: row.trashBatch } : {}),
            }),
          );
        case "archive":
          return row.latestIncomingId
            ? changeArchive(
                model,
                {
                  id: row.latestIncomingId,
                  ...(row.mailboxId ? { mailboxId: row.mailboxId } : {}),
                  archived: !row.archived,
                },
                null,
                subject,
              )
            : { model };
        case "toggleUnread":
          return setUnread(
            model,
            rowReadTargets(row),
            row.unreadCount === 0,
            true,
            row,
          );
        default:
          return changeSenderPriority(model, row.senderRule, action);
      }
    },
});

const withLayout = (model: Model, layout: Model["layout"]): Model => {
  const next = { ...model, layout };
  return isListVisible(model) && !isListVisible(next)
    ? { ...next, filters: Filters.resetMenu(next.filters), rowActions }
    : next;
};

const transition = (model: Model, message: Message): Result =>
  matchMessage<Result>()(message, {
    ChangedLayoutWidth: ({ wide }) => ({
      model:
        model.layout.wide === wide
          ? model
          : withLayout(model, { ...model.layout, wide }),
    }),
    ToggledSplitView: () => {
      if (!model.layout.wide) return { model };
      const split = !model.layout.split;
      return {
        model: withLayout(model, { ...model.layout, split }),
        commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
      };
    },
    FinishedSavingSplitView: () => ({ model }),
    GotFiltersMessage: ({ message }) => {
      const result = foldFilters(model, message);
      if (model.filters.selection === result.model.filters.selection)
        return result;
      const restarted = loadList(
        { ...result.model, rowActions, list: null, listRequest: null },
        null,
      );
      const before = model.filters.selection;
      const after = restarted.model.filters.selection;
      const updated =
        before.people === after.people && before.companies === after.companies
          ? restarted
          : withThread({
              ...restarted,
              model: {
                ...restarted.model,
                thread: model.thread && { ...model.thread, summary: undefined },
                threadRequest: null,
              },
            });
      return {
        model: updated.model,
        commands: [...(result.commands ?? []), ...(updated.commands ?? [])],
      };
    },
    GotFolderSheetMessage: ({ message }) =>
      message._tag === "RequestedOpen" &&
      !matchMedia(workspaceDrawerMedia).matches
        ? { model }
        : foldFolderSheet(model, message),
    GotConversationMenuMessage: ({ message }) => {
      const result = foldConversationMenu(model, message);
      const deletion = result.model.deleteRequest;
      return deletion && !model.deleteRequest
        ? dismissNotification(result, deleteKey(deletion.id, true))
        : result;
    },
    GotMessageMenuMessage: ({ message }) => foldMessageMenu(model, message),
    GotRowMenuMessage: ({ message }) => {
      const result = foldRowMenu(model, message);
      const deletion = result.model.deleteRequest;
      return deletion && !model.deleteRequest
        ? dismissNotification(result, deleteKey(deletion.id, true))
        : result;
    },
    UnmountedList: () => ({
      model: { ...model, rowActions, emptyTrashDialogOpen: false },
    }),
    Opened: ({
      id,
      folder,
      mailboxId = null,
      focusMessage = false,
      refresh,
    }) => {
      const base =
        folder === model.folder && mailboxId === model.mailboxId
          ? model
          : {
              ...initial,
              mailboxId,
              readOnly: model.readOnly,
              manageableMailboxIds: model.manageableMailboxIds,
              folder,
              layout: model.layout,
              filters: Filters.resetMenu(model.filters),
              folderSheet: model.folderSheet,
              compose: model.compose,
              recovery: model.recovery,
              quickReply: model.quickReply,
              deleteRequest: model.deleteRequest,
              emptyTrashRequest: model.emptyTrashRequest,
              emptyTrashError: model.emptyTrashError,
              archiveRequest: model.archiveRequest,
              senderRuleRequest: model.senderRuleRequest,
              sender: model.sender,
              senders: model.senders,
              senderIdentities: model.senderIdentities,
              unreadSummary: model.unreadSummary,
              unreadRequest: model.unreadRequest,
              unreadRefreshQueued: model.unreadRefreshQueued,
              readRequests: model.readRequests,
              liveVersion: model.liveVersion,
              localReadVersions: model.localReadVersions,
              liveChangeQueued: model.liveChangeQueued,
            };
      const next =
        base.selected === id && base.focusMessage === focusMessage
          ? base
          : {
              ...base,
              selected: id,
              focusMessage,
              filters: Filters.resetMenu(base.filters),
              conversationMenu: initial.conversationMenu,
              messageMenu: initial.messageMenu,
              rowActions,
              emptyTrashDialogOpen: false,
              middleRevealed: false,
              active: id ? { id, folder: messageFolder(id) } : null,
              thread: null,
              threadRequest: null,
              threadRefreshQueued: false,
              threadFailed: false,
              entry: null,
              entryRequest: null,
              entryError: null,
              imageRequest: null,
              imageError: false,
              showPlainText: false,
              attachmentPreview: Attachments.initial,
              attachmentPopover: Popover.init({ id: "mail-attachments" }),
            };
      const previous = id === null ? base.selected : null;
      const list = refresh
        ? refreshList(next)
        : next.list
          ? { model: next }
          : loadList(next, null);
      const result = next.thread && !refresh ? list : withThread(list);
      if (!previous) return result;
      const row = visibleList(base)?.messages.find(
        ({ id }) =>
          id === previous ||
          (folder !== "sent" &&
            base.thread?.messages.some((message) => message.id === id)),
      );
      return {
        ...result,
        commands: [
          ...(result.commands ?? []),
          FocusList({ id: row?.id ?? previous }),
        ],
      };
    },
    RetriedList: () =>
      model.listError?.cursor
        ? loadList(model, model.listError.cursor)
        : model.listError?.background
          ? loadList(model, null)
          : withUnread(withThread(loadList(model, null))),
    GotAttachmentPopoverMessage: ({ message }) =>
      foldAttachmentPopover(model, message),
    GotAttachmentMessage: ({ message }) => {
      if (
        message._tag === "Opened" &&
        (model.entry?.id !== message.id ||
          !model.entry.attachments?.some(
            ({ part, preview }) => part === message.part && preview !== null,
          ))
      )
        return { model };
      const result = foldAttachments(
        message._tag === "Opened"
          ? { ...model, attachmentPopover: initial.attachmentPopover }
          : model,
        message,
      );
      // The preview action is removed with the popover. Restore focus to its
      // trigger after the dialog releases modal isolation.
      return message._tag === "GotDialogMessage" &&
        message.message._tag === "CompletedCloseDialog" &&
        !result.model.attachmentPreview.dialog.isOpen &&
        !result.model.attachmentPopover.isOpen
        ? {
            ...result,
            commands: [...(result.commands ?? []), FocusAttachmentButton()],
          }
        : result;
    },
    RefreshedUnread: () => refreshUnread(model),
    RefreshedComposeSenders: ({ senders, senderIdentities }) => {
      const next = { ...model, senders, senderIdentities };
      return model.compose.open
        ? foldCompose(
            next,
            Compose.Message.RefreshedSenders({ senders, senderIdentities }),
          )
        : { model: next };
    },
    GotRecoveryMessage: ({ message }) => {
      const result = foldRecovery(model, message);
      if (
        message._tag === "Failed" &&
        message.request === model.recovery.request &&
        model.recovery.restoring
      )
        return notify(result, {
          key: restoreKey(model.recovery.restoring, model.recovery.batchId),
          variant: "Error",
          title: model.recovery.batchId
            ? "Could not restore this conversation. Try Undo again."
            : "Could not restore this message. Try Undo again.",
          description: model.recovery.subject,
          action: Action.RestoreMail({
            id: model.recovery.restoring,
            subject: model.recovery.subject,
            ...(model.recovery.batchId
              ? { batchId: model.recovery.batchId }
              : {}),
            ...(model.recovery.mailboxId
              ? { mailboxId: model.recovery.mailboxId }
              : {}),
          }),
        });
      if (
        message._tag !== "Restored" ||
        model.recovery.request !== message.request ||
        model.recovery.restoring !== message.id
      )
        return result;
      const restored = new Set(message.members?.ids ?? [message.id]);
      const restoredSelection =
        model.folder === "trash" &&
        model.active &&
        restored.has(model.active.id);
      const updated =
        model.folder === "trash" && result.model.list
          ? {
              ...result.model,
              list: {
                ...result.model.list,
                messages: result.model.list.messages.filter(
                  ({ id }) => !restored.has(id),
                ),
              },
              listRequest: null,
            }
          : result.model;
      const next = restoredSelection
        ? {
            ...updated,
            selected: null,
            active: null,
            entry: null,
            entryRequest: null,
            imageRequest: null,
            attachmentPreview: Attachments.initial,
            attachmentPopover: Popover.init({ id: "mail-attachments" }),
          }
        : updated;
      const refreshed = withUnread(withThread(refreshList(next)));
      return dismissNotification(
        {
          model: refreshed.model,
          commands: [...(result.commands ?? []), ...(refreshed.commands ?? [])],
        },
        restoreKey(message.id, model.recovery.batchId),
      );
    },
    OpenedCompose: ({ mailboxId, triggerId }) => {
      return composeSender(model)
        ? foldCompose(
            model,
            Compose.Message.Opened({
              mailboxId: mailboxId ?? null,
              ...(triggerId ? { triggerId } : {}),
            }),
          )
        : { model };
    },
    GotComposeMessage: ({ message }) => {
      const result = foldCompose(model, message);
      if (
        model.readOnly &&
        ((message._tag === "LoadedSenders" &&
          message.request === model.compose.loadingSenders) ||
          (message._tag === "SenderUnavailable" &&
            message.request === model.compose.request))
      )
        return {
          ...result,
          model: {
            ...result.model,
            senders: message.senders,
            senderIdentities: message.senderIdentities,
          },
        };
      if (
        message._tag === "SendFailed" &&
        model.compose.request === message.request
      )
        return notify(result, {
          key: "mail-compose",
          variant: "Error",
          title: message.error,
        });
      if (message._tag !== "Sent" || model.compose.request !== message.request)
        return result;
      const original = model.compose.reply?.originalId;
      const showReply = Boolean(
        original &&
        (original === model.selected ||
          model.thread?.messages.some(({ id }) => id === original)),
      );
      return sent(
        afterSend(result, message, showReply),
        "mail-compose",
        message,
      );
    },
    GotQuickReplyMessage: ({ message }) => {
      if (model.readOnly) return { model };
      if (
        message._tag === "Submitted" &&
        (!model.quickReply.from ||
          !model.senders.includes(model.quickReply.from))
      )
        return { model };
      const result = foldQuickReply(
        model,
        message._tag === "Submitted" && model.mailboxId !== null
          ? { ...message, mailboxId: model.mailboxId }
          : message,
      );
      if (
        (message._tag === "Failed" || message._tag === "SenderUnavailable") &&
        model.quickReply.request === message.request
      )
        return notify(
          message._tag === "SenderUnavailable"
            ? {
                ...result,
                model: {
                  ...result.model,
                  senders: message.senders,
                  sender: message.senders[0] ?? null,
                },
              }
            : result,
          {
            key: "mail-reply",
            variant: "Error",
            title: message.error,
          },
        );
      return message._tag === "Sent" &&
        message.request === model.quickReply.request
        ? sent(
            afterSend(
              result,
              message,
              model.quickReply.anchor === model.selected,
            ),
            "mail-reply",
            message,
          )
        : result;
    },
    LiveChanged: (change) => catchUp(model, change),
    RequestedMore: ({ folder, cursor }) =>
      isListVisible(model) &&
      model.folder === folder &&
      model.list?.cursor === cursor &&
      !model.list.indexing &&
      !model.listError
        ? loadList(model, cursor)
        : { model },
    RetriedEntry: () => loadEntry(model),
    RetriedThread: () => refreshThread(model),
    UpdatedProfiles: () =>
      withUnread(
        withThread(model.folder !== "sent" ? refreshList(model) : { model }),
      ),
    ActivatedNotification: ({ action }) => {
      if (action._tag !== "RestoreMail") return { model };
      if (model.recovery.request)
        return notify(
          { model },
          {
            key: restoreKey(action.id, action.batchId),
            variant: "Info",
            title:
              "Another restore is still running. Try Undo again when it finishes.",
            action,
            description: action.subject,
          },
        );
      return foldRecovery(
        model,
        Recovery.Message.Restore({
          id: action.id,
          subject: action.subject,
          ...(action.batchId ? { batchId: action.batchId } : {}),
          ...(action.mailboxId ? { mailboxId: action.mailboxId } : {}),
        }),
      );
    },
    ArchiveChanged: ({ request }) => {
      const change = model.archiveRequest;
      if (!change || request !== change.request) return { model };
      const removesRow = change.archived
        ? isInboxView(model.folder)
        : model.folder === "archive";
      const list =
        model.list && removesRow
          ? {
              ...model.list,
              messages: model.list.messages.filter(
                (row) =>
                  "sentAt" in row ||
                  row.latestIncomingId !== change.id ||
                  row.mailboxId !== change.mailboxId,
              ),
            }
          : model.list;
      const next = {
        ...model,
        list,
        listRequest: null,
        threadRequest: null,
        archiveRequest: null,
      };
      return dismissNotification(
        withUnread(
          withThread(
            model.folder !== "sent" ? loadList(next, null) : { model: next },
          ),
        ),
        archiveKey(change.id),
      );
    },
    ArchiveFailed: ({ request, error }) => {
      const change = model.archiveRequest;
      if (request !== change?.request) return { model };
      return notify(
        withThread(refreshList({ ...model, archiveRequest: null })),
        {
          key: archiveKey(change.id),
          description: change.subject,
          variant: "Error",
          title: error,
        },
      );
    },
    SenderRuleSaved: ({ request }) => {
      const change = model.senderRuleRequest;
      if (change?.request !== request) return { model };
      const thread =
        model.thread?.senderRule?.address === change.address
          ? {
              ...model.thread,
              senderRule: {
                address: change.address,
                priority: change.priority,
              },
            }
          : model.thread;
      return dismissNotification(
        withUnread(
          withThread(
            refreshList({ ...model, thread, senderRuleRequest: null }),
          ),
        ),
        priorityKey(change.address),
      );
    },
    SenderRuleFailed: ({ request }) => {
      const change = model.senderRuleRequest;
      if (change?.request !== request) return { model };
      return notify(
        withUnread({ model: { ...model, senderRuleRequest: null } }),
        {
          key: priorityKey(change.address),
          variant: "Error",
          title: "Could not update sender priority. Try again.",
          description: change.address,
        },
      );
    },
    ToggledMessage: ({ id, folder }) =>
      selectMessage(model, model.active?.id === id ? null : { id, folder }),
    RevealedMiddle: ({ firstMessageId }) => ({
      model: { ...model, middleRevealed: true },
      commands: [FocusMessageSummary({ id: firstMessageId })],
    }),
    RequestedBack: () => ({ model }),
    RequestedConversationArchive: () => {
      const newest = conversationArchiveTarget(model);
      return newest && model.thread && !model.archiveRequest
        ? changeArchive(
            model,
            {
              id: newest.id,
              ...(newest.mailboxId ? { mailboxId: newest.mailboxId } : {}),
              archived: !model.thread.archived,
            },
            model.selected,
            conversationSubject(model.thread.messages),
          )
        : { model };
    },
    RequestedPerson: () => ({ model }),
    RequestedReply: () => openReply(model, false),
    RequestedReplyAll: () => openReply(model, true),
    RequestedForward: () => {
      const entry = model.entry;
      if (!ownerComposeSender(model) || !entry) return { model };
      const subject = /^fwd?:/iu.test(entry.subject)
        ? entry.subject
        : `Fwd: ${entry.subject}`;
      return foldCompose(
        model,
        Compose.Message.OpenedReply({
          from: null,
          scope: model.mailboxId,
          reply: {
            originalId: entry.id,
            mode: "forward",
            threaded: false,
            to: "",
            subject: subject
              .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
              .slice(0, inboxComposeLimits.subject)
              .replace(/[\uD800-\uDBFF]$/u, ""),
            text: `\n\n---------- Forwarded message ----------\nFrom: ${entry.from}\nTo: ${entry.to}\nSubject: ${entry.subject}\nDate: ${new Date("receivedAt" in entry ? entry.receivedAt : entry.sentAt).toISOString()}${quoteMessage(entry)}`,
            forwarded: entry.attachments ?? [],
          },
        }),
      );
    },
    DownloadStarted: () => ({ model }),
    RequestedMessageDelete: ({ id }) => {
      const { active, entry } = model;
      if (active?.id !== id || model.deleteRequest || model.folder === "trash")
        return { model };
      const deletion = {
        ...active,
        subject:
          model.thread?.messages.find((message) => message.id === id)
            ?.subject ||
          (entry?.id === id ? entry.subject : undefined) ||
          "(no subject)",
        request: crypto.randomUUID(),
      };
      return {
        model: { ...model, deleteRequest: deletion },
        commands: [DeleteEntry(deletion)],
      };
    },
    DeletedEntry: ({ id, request, conversation }) => {
      const deletion = model.deleteRequest;
      if (
        request !== deletion?.request ||
        id !== deletion.id ||
        Boolean(deletion.conversationView) !== Boolean(conversation)
      )
        return { model };
      const removed = new Set(
        model.folder === "trash" ? [] : (conversation?.ids ?? [id]),
      );
      const selectedRemoved =
        model.selected !== null && removed.has(model.selected);
      const list = model.list && {
        ...model.list,
        messages: model.list.messages.filter(
          (message) => !removed.has(message.id),
        ),
      };
      const thread = model.thread && {
        ...model.thread,
        messages: model.thread.messages.filter(
          (message) => !removed.has(message.id),
        ),
      };
      const next: Model = {
        ...model,
        list,
        thread,
        threadRequest: null,
        listRequest: null,
        deleteRequest: null,
        ...(model.active && removed.has(model.active.id)
          ? {
              messageMenu: initial.messageMenu,
              active:
                model.selected && !selectedRemoved
                  ? {
                      id: model.selected,
                      folder: messageFolder(model.selected),
                    }
                  : null,
              entry: null,
              entryRequest: null,
              entryError: null,
              imageRequest: null,
              imageError: false,
              showPlainText: false,
              attachmentPreview: Attachments.initial,
              attachmentPopover: Popover.init({ id: "mail-attachments" }),
            }
          : {}),
      };
      const entry = next.entry ? { model: next } : loadEntry(next);
      const updatedList = loadList(entry.model, null);
      const command = {
        model: updatedList.model,
        commands: [...(entry.commands ?? []), ...(updatedList.commands ?? [])],
      };
      // Overlapping reads may have received a snapshot from before the deletion.
      return notify(
        withUnread(selectedRemoved ? command : withThread(command)),
        deletionNotice(id, deletion.subject, conversation, deletion.mailboxId),
      );
    },
    DeleteFailed: ({ request }) =>
      request !== model.deleteRequest?.request
        ? { model }
        : notify(
            { model: { ...model, deleteRequest: null } },
            {
              key: deleteKey(
                model.deleteRequest.id,
                Boolean(model.deleteRequest.conversationView),
              ),
              description: model.deleteRequest.subject,
              variant: "Error",
              title:
                "Could not confirm the deletion. Check Trash before trying again.",
            },
          ),
    OpenedEmptyTrashDialog: () => ({
      model:
        canEmptyTrash(model) && !model.emptyTrashRequest
          ? { ...model, emptyTrashDialogOpen: true }
          : model,
    }),
    DismissedEmptyTrashDialog: () => ({
      model: model.emptyTrashRequest
        ? model
        : { ...model, emptyTrashDialogOpen: false },
    }),
    ClosedEmptyTrashDialog: () =>
      !model.emptyTrashDialogOpen &&
      model.folder === "trash" &&
      !canEmptyTrash(model)
        ? {
            model,
            commands: [RecoverRowFocus({ folder: "trash", neighborId: null })],
          }
        : { model },
    ConfirmedEmptyTrash: () => {
      if (!model.emptyTrashDialogOpen || model.emptyTrashRequest)
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, emptyTrashRequest: request, emptyTrashError: null },
        commands: [EmptyTrash({ request })],
      };
    },
    EmptiedTrash: ({ request }) => {
      if (request !== model.emptyTrashRequest) return { model };
      const next = {
        ...model,
        emptyTrashRequest: null,
        emptyTrashError: null,
        emptyTrashDialogOpen: false,
      };
      const refreshed =
        model.folder === "trash"
          ? loadList(
              {
                ...next,
                rowActions,
                list: model.list && {
                  ...model.list,
                  messages: [],
                  cursor: null,
                },
                listRequest: null,
              },
              null,
            )
          : { model: next };
      return notify(
        {
          model: refreshed.model,
          commands: refreshed.commands,
        },
        {
          key: "mail-empty-trash",
          variant: "Success",
          title: "Trash emptied.",
        },
      );
    },
    EmptyTrashFailed: ({ request }) => {
      if (request !== model.emptyTrashRequest) return { model };
      const error = "Could not finish emptying Trash. Try again.";
      const result = {
        model: { ...model, emptyTrashRequest: null, emptyTrashError: error },
      };
      return model.emptyTrashDialogOpen
        ? result
        : notify(result, {
            key: "mail-empty-trash",
            variant: "Error",
            title: error,
          });
    },
    LoadedList: ({ request, page }) => {
      if (request !== model.listRequest?.id) return { model };
      const { cursor } = model.listRequest;
      let list = page;
      if (cursor !== null && model.list) {
        const loadedIds = new Set(page.messages.map(({ id }) => id));
        const messages = [
          ...model.list.messages.filter(({ id }) => !loadedIds.has(id)),
          ...page.messages,
        ];
        if (supportsMailFilters(model.folder)) messages.sort(compareRows);
        list = { ...page, messages };
      }
      const next = {
        ...model,
        listRequest: null,
        list: retainThreadRow({ ...model, list }),
      };
      const result =
        next.listRefreshQueued || page.indexing
          ? loadList(next, null)
          : { model: next };
      return page.indexing || model.list?.indexing
        ? withThread(result)
        : result;
    },
    ListFailed: ({ request }) => {
      if (request !== model.listRequest?.id) return { model };
      const { cursor, background } = model.listRequest;
      const next = {
        ...model,
        listRequest: null,
        listError: {
          cursor,
          background,
          message:
            cursor === null
              ? "Could not load messages. Try again."
              : "Could not load more messages. Try again.",
        },
      };
      return next.listRefreshQueued ? loadList(next, null) : { model: next };
    },
    LoadedUnread: (message) => finishUnread(model, message.request, message),
    UnreadFailed: ({ request }) => finishUnread(model, request),
    UpdatedReadStatus: ({ request, id, status }) => {
      const change = model.readRequests[id];
      if (change?.request !== request) return { model };
      const next = reconcileReadStatus(finishReadStatus(model, id), id, status);
      const updated =
        status.changed && status.version > next.liveVersion
          ? advanceLiveVersion(
              {
                ...next,
                localReadVersions: [...next.localReadVersions, status.version],
              },
              next.liveVersion,
            )
          : next;
      const overlapping = restartOverlappingReads({ model: updated });
      const result = completeRead(overlapping.model);
      // Reopening can resolve an earlier explicit failure without a manual retry.
      return dismissNotification(
        {
          ...result,
          commands: [
            ...(overlapping.commands ?? []),
            ...(result.commands ?? []),
          ],
        },
        readKey(id),
      );
    },
    ReadStatusFailed: ({ request, id }) => {
      const change = model.readRequests[id];
      if (change?.request !== request) return { model };
      const next = finishReadStatus(model, id);
      // Opening an unread message marks it read automatically; keep that failure in context.
      if (!change.userInitiated)
        return withUnread(completeRead({ ...next, readFailed: id }));
      return notify(withUnread(completeRead(next)), {
        key: readKey(id),
        variant: "Error",
        title: `Could not mark email ${change.unread ? "unread" : "read"}. Try again.`,
        description: change.subject,
      });
    },
    LoadedThread: ({ request, thread }) => {
      if (request !== model.threadRequest) return { model };
      const newestIncoming = thread.messages.findLast(
        ({ folder }) => folder === "inbox",
      );
      const latest =
        !model.thread &&
        !model.entry &&
        !model.entryRequest &&
        !model.focusMessage &&
        model.folder !== "sent" &&
        model.selected === newestIncoming?.id
          ? thread.messages.at(-1)
          : undefined;
      const next = {
        ...model,
        thread,
        threadRequest: null,
        ...(latest ? { active: { id: latest.id, folder: latest.folder } } : {}),
      };
      const entry =
        next.entry || next.entryError ? { model: next } : loadEntry(next);
      return next.threadRefreshQueued ? withThread(entry) : entry;
    },
    ThreadFailed: ({ request }) => {
      if (request !== model.threadRequest) return { model };
      const next = { ...model, threadRequest: null, threadFailed: true };
      const entry =
        next.entry || next.entryError ? { model: next } : loadEntry(next);
      return next.threadRefreshQueued ? withThread(entry) : entry;
    },
    LoadedEntry: ({ request, entry }) => {
      if (request !== model.entryRequest) return { model };
      const next = {
        ...model,
        entry,
        invitationControls:
          model.entry?.id === entry.id ? model.invitationControls : {},
        entryRequest: null,
        imageRequest: null,
        imageError: false,
      };
      const read =
        model.folder !== "trash" && "receivedAt" in entry && entry.unread
          ? setUnread(next, [entry.id], false)
          : { model: next };
      const images = entry.remoteImages?.available
        ? loadImages(read.model)
        : { model: read.model };
      return {
        model: images.model,
        commands: [...(read.commands ?? []), ...(images.commands ?? [])],
      };
    },
    ChoseInvitationCalendar: ({ part, calendarId }) => {
      const entry = model.entry;
      if (
        !entry ||
        !("receivedAt" in entry) ||
        !entry.invitationCalendars?.some(({ id }) => id === calendarId) ||
        model.invitationControls[part]?.request
      )
        return { model };
      return {
        model: {
          ...model,
          invitationControls: {
            ...model.invitationControls,
            [part]: { calendarId, request: null, error: null },
          },
        },
      };
    },
    ToggledInvitationReview: ({ part, revision }) => {
      const control = model.invitationControls[part];
      if (control?.request) return { model };
      return {
        model: {
          ...model,
          invitationControls: {
            ...model.invitationControls,
            [part]: {
              calendarId: defaultCalendarId,
              request: null,
              error: null,
              ...(control?.toggledReviewRevision === revision
                ? {}
                : { toggledReviewRevision: revision }),
            },
          },
        },
      };
    },
    SavedInvitation: ({ part }) => {
      const entry = model.entry;
      const control = model.invitationControls[part];
      if (
        !entry ||
        !("receivedAt" in entry) ||
        model.folder === "trash" ||
        control?.request
      )
        return { model };
      const invitation = entry.invitations?.find((item) => item.part === part);
      if (!invitation) return { model };
      const { status } = invitation;
      if (
        ("kind" in invitation && status.state !== "cancellation") ||
        status.state === "removed" ||
        status.state === "saved"
      )
        return { model };
      if (
        status.state === "cancellation" &&
        (status.eligibility !== "remove" ||
          control?.toggledReviewRevision !== status.revision)
      )
        return { model };
      if (
        status.state === "update" &&
        control?.toggledReviewRevision === status.revision
      )
        return { model };
      const calendarId = control?.calendarId ?? defaultCalendarId;
      const write =
        status.state === "cancellation"
          ? { removeRevision: status.revision }
          : status.state === "update"
            ? { revision: status.revision }
            : { calendarId };
      const request = crypto.randomUUID();
      return {
        model: {
          ...model,
          invitationControls: {
            ...model.invitationControls,
            [part]: { calendarId, request, error: null },
          },
        },
        commands: [SaveInvitation({ id: entry.id, part, write, request })],
      };
    },
    InvitationSaved: ({ part, request, status, notice }) => {
      const entry = model.entry;
      const control = model.invitationControls[part];
      if (control?.request !== request || !entry || !("receivedAt" in entry))
        return { model };
      return {
        model: {
          ...model,
          entry: {
            ...entry,
            invitations: entry.invitations?.map((item) =>
              item.part === part ? { ...item, status } : item,
            ),
          },
          invitationControls: {
            ...model.invitationControls,
            [part]: {
              ...control,
              request: null,
              ...(notice ? { notice } : {}),
            },
          },
        },
      };
    },
    InvitationFailed: ({ part, request, error }) => {
      const control = model.invitationControls[part];
      return control?.request !== request
        ? { model }
        : {
            model: {
              ...model,
              invitationControls: {
                ...model.invitationControls,
                [part]: { ...control, request: null, error },
              },
            },
          };
    },
    LoadedImages: ({ request, id, html, remoteImages }) =>
      request === model.imageRequest && model.entry?.id === id
        ? {
            model: {
              ...model,
              entry: { ...model.entry, html, remoteImages },
              imageRequest: null,
              imageError: false,
            },
          }
        : { model },
    ImagesFailed: ({ request }) =>
      request === model.imageRequest
        ? { model: { ...model, imageRequest: null, imageError: true } }
        : { model },
    EntryFailed: ({ request, missing }) =>
      request !== model.entryRequest
        ? { model }
        : {
            model: {
              ...model,
              entryRequest: null,
              entryError: missing
                ? "This message is unavailable."
                : "Could not open this message.",
            },
          },
    SessionExpired: () => ({ model }),
    FocusUpdated: () => ({ model }),
  });

export const update = (model: Model, message: Message): Result => {
  const result = transition(model, message);
  const next = result.model;
  const row = next.rowActions.row;
  if (!row || !model.list || !next.list) return result;
  const remaining = new Set(visibleList(next)?.messages.map(({ id }) => id));
  if (remaining.has(row.key)) return result;
  const previous = visibleList(model)?.messages ?? [];
  const index = previous.findIndex(({ id }) => id === row.key);
  if (index === -1) return result;
  const neighbor =
    previous.slice(index + 1).find(({ id }) => remaining.has(id)) ??
    previous.slice(0, index).findLast(({ id }) => remaining.has(id));
  return {
    ...result,
    model: { ...next, rowActions },
    commands: [
      ...(result.commands ?? []),
      RecoverRowFocus({
        folder: next.folder,
        neighborId: neighbor?.id ?? null,
      }),
    ],
  };
};

export const restoreIconPath = "M9 14 4 9l5-5M4 9h10a5 5 0 0 1 0 10";
export const readIconPath = "M3 5h18v14H3zM3 6l9 7 9-7";

export const archiveItem = (
  archived: boolean,
  disabled: boolean,
): DropdownMenu.Item<"archive"> => ({
  action: "archive",
  label: archived ? "Move to Inbox" : "Mark done",
  iconPaths: [archived ? restoreIconPath : "m5 12 4 4L19 6"],
  disabled,
});

export const senderPriorityItems = (
  rule: typeof SenderRule.Type | undefined,
  pending: boolean,
  senderLabel = "Sender",
): DropdownMenu.Item<typeof SenderPriority.Type>[] => {
  if (!rule) return [];
  const items: DropdownMenu.Item<typeof SenderPriority.Type>[] = [
    {
      action: "signal",
      label: `${senderLabel} → Signal`,
      disabled: pending || rule.priority === "signal",
      iconPaths: ["M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0"],
    },
    {
      action: "noise",
      label: `${senderLabel} → Noise`,
      disabled: pending || rule.priority === "noise",
      iconPaths: [noiseIconPath],
    },
  ];
  if (rule.priority !== "automatic")
    items.push({
      action: "automatic",
      label: `${senderLabel} → Automatic`,
      disabled: pending,
      iconPaths: ["M3 12a9 9 0 1 1 2.7 6.4M3 12V5m0 7h7"],
    });
  return items;
};

export const conversationCapabilities = (
  thread: Model["thread"],
  id: Model["selected"],
  mailboxId: string | null,
  folder: MailboxView,
  access: Pick<Model, "manageableMailboxIds" | "readOnly">,
) => {
  const messages = thread?.messages ?? [];
  const anchor = messages.find(
    (message): message is ConversationMessage & { mailboxId: string } =>
      message.id === id &&
      message.mailboxId !== undefined &&
      (mailboxId === null || message.mailboxId === mailboxId),
  );
  const incoming =
    folder === "sent" || folder === "trash" || !anchor
      ? []
      : messages.filter(
          ({ folder, mailboxId }) =>
            folder === "inbox" && mailboxId === anchor.mailboxId,
        );
  const latest = incoming.at(-1);
  const unreadIds = incoming.filter(({ unread }) => unread).map(({ id }) => id);
  const read =
    anchor && latest && incoming.every(({ unread }) => unread !== undefined)
      ? {
          mailboxId: anchor.mailboxId,
          latestIncomingId: latest.id,
          ids: conversationReadIds(latest.id, unreadIds.length, unreadIds),
          unread: unreadIds.length === 0,
        }
      : undefined;
  const manageable =
    !!anchor &&
    folder !== "sent" &&
    folder !== "trash" &&
    canArchiveIn(access, anchor.mailboxId);
  const rule = thread?.senderRule;
  const canDelete = manageable && !access.readOnly;
  const sender =
    canDelete &&
    anchor &&
    rule &&
    latest &&
    latest === messages.findLast(({ folder }) => folder === "inbox")
      ? rule
      : undefined;
  return {
    anchor,
    read,
    archive:
      manageable && latest
        ? {
            id: latest.id,
            mailboxId: anchor.mailboxId,
            archived: !thread?.archived,
          }
        : undefined,
    sender,
    canDelete,
  };
};

export const mailConversationCapabilities = (model: Model) =>
  conversationCapabilities(
    model.thread,
    model.selected,
    model.mailboxId,
    model.folder,
    model,
  );

export const conversationActionItems = (
  { read, sender, canDelete }: ReturnType<typeof conversationCapabilities>,
  pending?: Pick<Model, "readRequests" | "senderRuleRequest" | "deleteRequest">,
): DropdownMenu.Item<ConversationAction>[] => [
  ...(read
    ? [
        {
          action: "toggleUnread" as const,
          label: read.unread
            ? "Mark conversation unread"
            : "Mark conversation read",
          iconPaths: [readIconPath],
          disabled: Object.entries(pending?.readRequests ?? {}).some(
            ([id, change]) =>
              change.latestIncomingId === read.latestIncomingId ||
              read.ids.includes(id),
          ),
        },
      ]
    : []),
  ...senderPriorityItems(sender, !!pending?.senderRuleRequest, sender?.address),
  ...(canDelete
    ? [
        {
          action: "delete" as const,
          label: "Delete conversation",
          iconPaths: trashIconPaths,
          disabled: !!pending?.deleteRequest,
          destructive: true,
        },
      ]
    : []),
];

export const rowActionItems = (
  model: Model,
  row: typeof ConversationSummary.Type,
): DropdownMenu.Item<RowAction>[] => {
  if (model.folder === "sent") return [];
  if (model.folder === "trash")
    return [
      {
        action: "restore",
        label: row.trashBatch ? "Restore conversation" : "Restore message",
        iconPaths: [restoreIconPath],
        disabled: model.recovery.request !== null,
      },
    ];
  const items: DropdownMenu.Item<RowAction>[] = [];
  const readTargets = rowReadTargets(row);
  if (readTargets.length)
    items.push({
      action: "toggleUnread",
      label: row.unreadCount ? "Mark read" : "Mark unread",
      iconPaths: [readIconPath],
      disabled: Object.entries(model.readRequests).some(
        ([id, change]) =>
          change.latestIncomingId === row.latestIncomingId ||
          readTargets.includes(id),
      ),
    });
  if (row.latestIncomingId && canArchiveIn(model, row.mailboxId))
    items.push(archiveItem(row.archived, model.archiveRequest !== null));
  if (model.readOnly) return items;
  items.push(
    ...senderPriorityItems(row.senderRule, model.senderRuleRequest !== null),
    {
      action: "delete",
      label: "Delete conversation",
      iconPaths: trashIconPaths,
      disabled: model.deleteRequest !== null,
      destructive: true,
    },
  );
  return items;
};

export const readerModel = (snapshot: Model): Model => {
  const entry = snapshot.entry;
  const pending = entry && snapshot.readRequests[entry.id];
  return {
    ...snapshot,
    list: visibleList(snapshot),
    thread: projectThread(snapshot),
    entry:
      pending && entry && "receivedAt" in entry
        ? { ...entry, unread: pending.unread }
        : entry,
  };
};
