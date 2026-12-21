import { DropdownMenu } from "@orumai/ui";
import * as Inbox from "./inbox.ts";
import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import { attribute } from "@orumai/ui/view-attributes";
import { MailboxId } from "@orumai/core/mail-import";
import { Effect, Schema } from "effect";
import { Component, Mount, UiSchema as MessageSchema } from "effect/ui";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { readSessionChange } from "./browser-session-change.ts";
import { workspaceRetryButton } from "./workspace.ts";
import {
  Conversation,
  InboxEntry,
  MailEntry,
  MailFolder,
  MailMessageId,
  SentEntry,
  SentMessageId,
  SenderPriority,
  TrashedConversation,
  mailMessageApi,
  mailMessageLink,
} from "./inbox-contract.ts";
import {
  collapsibleMiddleCount,
  conversationPeople,
  conversationSubject,
} from "./inbox-display.ts";
import {
  findProfiles,
  mailReader,
  messageBody,
  readerMessages,
} from "./inbox-reader.ts";
import { loadMailConversation } from "./inbox-thread.ts";
import {
  groupParticipants,
  mailAvatar,
  mailParticipantAvatars,
} from "./mail-avatar.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import { focus } from "./route-dom.ts";
import { RestoreSearchScroll, searchScroll } from "./search-scroll.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const messageRef = { id: MailMessageId, mailboxId: MailboxId };
const MessageLocation = Schema.Struct({
  id: MailMessageId,
  folder: MailFolder,
});
const Access = Schema.Struct({
  allowed: Schema.Boolean,
  manage: Schema.Boolean,
  readOnly: Schema.Boolean,
});
type Access = typeof Access.Type;
const Action = Schema.Union([
  SenderPriority,
  Schema.Literals(["archive", "toggleUnread", "delete"]),
]);

export const Model = Schema.Struct({
  ...messageRef,
  epoch: Schema.NullOr(Schema.String),
  request: Schema.NullOr(Schema.String),
  entry: Schema.NullOr(MailEntry),
  active: Schema.NullOr(MessageLocation),
  thread: Schema.NullOr(Conversation),
  threadRequest: Schema.NullOr(Schema.String),
  threadFailed: Schema.Boolean,
  middleRevealed: Schema.Boolean,
  access: Access,
  menu: DropdownMenu.Model,
  mutation: Schema.NullOr(
    Schema.Struct({
      request: Schema.String,
      action: Action,
      subject: Schema.String,
    }),
  ),
});
export type Model = typeof Model.Type;

export const Message = MessageSchema.TaggedEnum({
  Completed: { request: Schema.String, entry: Schema.NullOr(MailEntry) },
  CompletedThread: {
    request: Schema.String,
    thread: Schema.NullOr(Conversation),
  },
  SessionExpired: { request: Schema.String },
  Retry: {},
  RetryThread: {},
  ToggledMessage: { id: MailMessageId },
  RevealedMiddle: {},
  FocusUpdated: {},
  Archive: {},
  Menu: { message: DropdownMenu.Message },
  Mutated: { request: Schema.String, completion: Inbox.Message },
});
export type Message = typeof Message.Type;

const available = (epoch: Model["epoch"]) =>
  epoch === readSessionChange() &&
  (typeof navigator === "undefined" || navigator.onLine !== false);

const requestArgs = {
  ...messageRef,
  epoch: Model.fields.epoch,
  request: Schema.String,
};
const requestSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(15_000)]);

const Load = Command.define("LoadSearchMailDetail", {
  args: { ...requestArgs, folder: MailFolder },
  messages: [Message.Completed, Message.SessionExpired],
  execute: ({ id, folder, mailboxId, epoch, request }) => {
    const failed = Message.Completed({ request, entry: null });
    return Effect.tryPromise(async (signal) => {
      if (!available(epoch)) return failed;
      const response = await fetch(
        mailboxUrl(mailMessageApi(folder, id), mailboxId),
        { cache: "no-store", signal: requestSignal(signal) },
      );
      if (!available(epoch)) return failed;
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return failed;
      const payload = await response.json();
      const entry =
        folder === "sent"
          ? Schema.decodeUnknownSync(SentEntry)(payload)
          : Schema.decodeUnknownSync(InboxEntry)(payload);
      if (
        !available(epoch) ||
        entry.id !== id ||
        ("mailboxId" in entry &&
          entry.mailboxId !== undefined &&
          entry.mailboxId !== mailboxId)
      )
        return failed;
      return Message.Completed({ request, entry });
    }).pipe(Effect.orElseSucceed(() => failed));
  },
});

const LoadThread = Command.define("LoadSearchMailConversation", {
  args: requestArgs,
  messages: [Message.CompletedThread, Message.SessionExpired],
  execute: ({ id, mailboxId, epoch, request }) => {
    const failed = Message.CompletedThread({ request, thread: null });
    return Effect.tryPromise(async (signal) => {
      if (!available(epoch)) return failed;
      const { status, thread } = await loadMailConversation(
        id,
        mailboxId,
        requestSignal(signal),
      );
      if (!available(epoch)) return failed;
      if (status === 401) return Message.SessionExpired({ request });
      if (
        !thread?.messages.some((message) => message.id === id) ||
        thread.messages.some(
          (message) =>
            message.mailboxId !== undefined && message.mailboxId !== mailboxId,
        )
      )
        return failed;
      return Message.CompletedThread({ request, thread });
    }).pipe(Effect.orElseSucceed(() => failed));
  },
});

const readerKey = ({ mailboxId, id }: Pick<Model, "mailboxId" | "id">) =>
  `${mailboxId}/${id}`;
const summarySelector = (id: string) =>
  `[data-thread-message-id="${CSS.escape(id)}"]`;

const FocusSummary = Command.define("FocusSearchMailMessage", {
  args: { key: Schema.String, id: MailMessageId, epoch: Model.fields.epoch },
  messages: [Message.FocusUpdated],
  execute: ({ key, id, epoch }) =>
    Effect.suspend(() =>
      available(epoch)
        ? focus(
            `[data-search-mail-reader="${CSS.escape(key)}"] ${summarySelector(id)}`,
            {
              preventScroll: true,
            },
          )
        : Effect.void,
    ).pipe(Effect.as(Message.FocusUpdated())),
});

const ShowMatch = Mount.make(
  "ShowSearchMailMatch",
  { args: { id: MailMessageId } },
  (node: HTMLElement, { id }) =>
    Effect.sync(() => {
      if (searchScroll()) return Component.noop;
      node
        .closest(".inbox-reader")
        ?.querySelector(`${summarySelector(id)}[aria-expanded="true"]`)
        ?.scrollIntoView({ block: "nearest" });
      return Component.noop;
    }),
);

const loadEntry = (model: Model): Update.Return<Model, Message> => {
  if (!model.active) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, entry: null },
    commands: [
      Load({
        ...model.active,
        mailboxId: model.mailboxId,
        epoch: model.epoch,
        request,
      }),
    ],
  };
};

const loadThread = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  const { id, mailboxId, epoch } = model;
  return {
    model: { ...model, threadRequest: request, threadFailed: false },
    commands: [LoadThread({ id, mailboxId, epoch, request })],
  };
};

export const open = (
  { id, mailboxId }: Pick<Model, "id" | "mailboxId">,
  access: Access = { allowed: true, manage: false, readOnly: true },
): Update.Return<Model, Message> => {
  const model: Model = {
    id,
    mailboxId,
    epoch: readSessionChange(),
    request: null,
    entry: null,
    active: { id, folder: Schema.is(SentMessageId)(id) ? "sent" : "inbox" },
    thread: null,
    threadRequest: null,
    threadFailed: false,
    middleRevealed: false,
    menu: DropdownMenu.init({ id: "search-mail-conversation-actions" }),
    mutation: null,
    access,
  };
  return access.allowed
    ? Update.combine(model, [loadEntry, loadThread])
    : { model };
};

export const unavailable = (model: Model): Model => ({
  ...model,
  request: null,
  entry: null,
  thread: null,
  threadRequest: null,
  threadFailed: false,
  mutation: null,
  menu: { ...model.menu, isOpen: false },
});

export const sessionExpired = (model: Model, request: string) =>
  available(model.epoch) &&
  model.access.allowed &&
  (model.request === request ||
    model.threadRequest === request ||
    model.mutation?.request === request);

export const refresh = (model: Model): Result =>
  !available(model.epoch) || !model.access.allowed || !model.access.allowed
    ? { model: unavailable(model) }
    : model.mutation || model.threadRequest
      ? { model }
      : model.thread || model.threadFailed
        ? loadThread(model)
        : Update.combine(model, [loadEntry, loadThread]);

export const setAccess = (
  model: Model,
  access: Access,
): Update.Return<Model, Message> => {
  const previous = model.access;
  if (
    access.allowed === previous.allowed &&
    access.manage === previous.manage &&
    access.readOnly === previous.readOnly
  )
    return { model };
  const next = {
    ...model,
    access,
    mutation: null,
    menu: { ...model.menu, isOpen: false },
  };
  if (!access.allowed) return { model: unavailable(next) };
  return refresh(next);
};

const targets = (model: Model) =>
  Inbox.conversationCapabilities(
    model.access.allowed && !model.threadFailed ? model.thread : null,
    model.id,
    model.mailboxId,
    model.thread?.messages.some(({ folder }) => folder === "inbox")
      ? "all"
      : "sent",
    {
      readOnly: model.access.readOnly,
      manageableMailboxIds: model.access.manage ? [model.mailboxId] : [],
    },
  );

const menuItems = Inbox.conversationActionItems;

export const actions = (model: Model) => {
  const capabilities = targets(model);
  return {
    menu: model.menu,
    archived: capabilities.archive ? !capabilities.archive.archived : null,
    busy: !!model.mutation,
    disabled: !!model.threadRequest,
    items: menuItems(capabilities),
  };
};

type Result = Update.Return<Model, Message> & {
  feedback?: Inbox.OutMessage;
  refreshMail?: true;
  deleted?: typeof TrashedConversation.Type;
};

const mutate = (model: Model, action: typeof Action.Type): Result => {
  if (model.mutation || model.threadRequest || !model.thread) return { model };
  const capabilities = targets(model);
  const { archive, read, anchor, sender } = capabilities;
  if (
    action !== "archive" &&
    !menuItems(capabilities).some(
      (item) => item.action === action && !item.disabled,
    )
  )
    return { model };
  const request = crypto.randomUUID();
  const { mailboxId, epoch } = model;
  const subject = conversationSubject(model.thread.messages);
  let command: Command.Command<Inbox.Message> | undefined;
  if (action === "archive" && archive)
    command = Inbox.SaveArchive({ ...archive, request });
  if (action === "delete" && anchor)
    command = Inbox.DeleteEntry({
      id: anchor.id,
      folder: anchor.folder,
      mailboxId,
      request,
      conversationView: "all",
    });
  if (Schema.is(SenderPriority)(action) && sender)
    command = Inbox.SaveSenderRule({
      ...sender,
      priority: action,
      mailboxId,
      request,
    });
  if (action === "toggleUnread" && read)
    command = Inbox.SetUnread({
      id: read.latestIncomingId,
      unread: read.unread,
      request,
      mailboxId,
      ...(!read.unread && { conversation: true }),
    });
  if (!command) return { model };
  return {
    model: {
      ...model,
      mutation: { request, action, subject },
      menu: { ...model.menu, isOpen: false },
    },
    commands: [
      Command.mapMessage(
        {
          ...command,
          effect: Effect.suspend(() =>
            available(epoch)
              ? command.effect
              : Effect.succeed(Inbox.Message.FocusUpdated()),
          ).pipe(
            Effect.timeoutOrElse({
              duration: "15 seconds",
              orElse: () => Effect.succeed(Inbox.Message.FocusUpdated()),
            }),
          ),
        },
        (completion) => Message.Mutated({ request, completion }),
      ),
    ],
  };
};

const completeMutation = (
  model: Model,
  { request, completion }: Extract<Message, { _tag: "Mutated" }>,
): Result => {
  const mutation = model.mutation;
  if (mutation?.request !== request || !model.thread) return { model };
  const { action, subject } = mutation;
  const { archive, read, sender } = targets(model);
  const next = { ...model, mutation: null };
  const refresh = (
    feedback: Inbox.OutMessage,
    refreshMail = false,
  ): Result => ({
    ...loadThread(next),
    feedback,
    ...(refreshMail ? { refreshMail: true } : {}),
  });
  const key =
    action === "archive"
      ? Inbox.archiveKey(archive?.id ?? model.id)
      : action === "delete"
        ? Inbox.deleteKey(model.id, true)
        : action === "toggleUnread"
          ? `mail-conversation-read:${model.id}`
          : Inbox.priorityKey(sender?.address ?? model.id);
  if (
    completion._tag === "DeletedEntry" &&
    completion.conversation?.ids.includes(model.id)
  )
    return {
      model: next,
      refreshMail: true,
      deleted: completion.conversation,
      feedback: Inbox.OutMessage.Notify({
        notification: Inbox.deletionNotice(
          model.id,
          subject,
          completion.conversation,
          model.mailboxId,
        ),
      }),
    };

  const dismiss = Inbox.OutMessage.DismissNotification({ key });
  if (completion._tag === "ArchiveChanged" && archive) {
    next.thread = { ...model.thread, archived: archive.archived };
    return refresh(dismiss, true);
  }
  if (
    completion._tag === "SenderRuleSaved" &&
    sender &&
    Schema.is(SenderPriority)(action)
  ) {
    next.thread = {
      ...model.thread,
      senderRule: { ...sender, priority: action },
    };
    return refresh(dismiss, true);
  }
  if (completion._tag === "UpdatedReadStatus") {
    const unread = new Set(completion.status.unreadIncomingIds);
    next.thread = {
      ...model.thread,
      messages: model.thread.messages.map((message) =>
        message.folder === "inbox"
          ? { ...message, unread: unread.has(message.id) }
          : message,
      ),
    };
    return refresh(dismiss, true);
  }
  const title =
    action === "archive"
      ? completion._tag === "ArchiveFailed"
        ? completion.error
        : "Could not update Archive. Try again."
      : action === "delete"
        ? "Could not confirm the deletion. Check Trash before trying again."
        : action === "toggleUnread"
          ? `Could not mark conversation ${read?.unread ? "unread" : "read"}. Try again.`
          : "Could not update sender priority. Try again.";
  // A timeout or partial read change can leave the server ahead of the last snapshot.
  return refresh(
    Inbox.OutMessage.Notify({
      notification: {
        key,
        variant: "Error",
        title,
        description:
          sender && Schema.is(SenderPriority)(action)
            ? sender.address
            : subject,
      },
    }),
    true,
  );
};

export const update = (model: Model, message: Message): Result =>
  !available(model.epoch) || !model.access.allowed
    ? { model: unavailable(model) }
    : matchMessage<Result>()(message, {
        Completed: ({ request, entry }) =>
          request === model.request
            ? { model: { ...model, request: null, entry } }
            : { model },
        CompletedThread: ({ request, thread }) =>
          request === model.threadRequest
            ? {
                model: {
                  ...model,
                  thread,
                  threadRequest: null,
                  threadFailed: !thread,
                },
              }
            : { model },
        SessionExpired: () => ({ model }),
        Retry: () =>
          model.request || model.entry ? { model } : loadEntry(model),
        RetryThread: () => (model.threadFailed ? loadThread(model) : { model }),
        ToggledMessage: ({ id }) => {
          const message = model.thread?.messages.find(
            (message) => message.id === id,
          );
          if (!message) return { model };
          return model.active?.id === id
            ? { model: { ...model, active: null, entry: null, request: null } }
            : loadEntry({ ...model, active: { id, folder: message.folder } });
        },
        RevealedMiddle: () => {
          const firstHidden = model.thread?.messages[1];
          return firstHidden
            ? {
                model: { ...model, middleRevealed: true },
                commands: [
                  FocusSummary({
                    key: readerKey(model),
                    id: firstHidden.id,
                    epoch: model.epoch,
                  }),
                ],
              }
            : { model };
        },
        FocusUpdated: () => ({ model }),
        Archive: () => mutate(model, "archive"),
        Menu: ({ message }) => {
          if (model.mutation) return { model };
          const menu = Inbox.conversationMenu.update(model.menu, message);
          const next = { ...model, menu: menu.model };
          return menu.outMessage
            ? mutate(next, menu.outMessage.value)
            : { model: next };
        },
        Mutated: (message) => completeMutation(model, message),
      });

const content = <ParentMessage>(
  { request, entry }: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  if (entry)
    return [
      h.p.class("inbox-preview").children([`To ${entry.to}`]),
      ...messageBody(entry, h),
    ];
  if (request)
    return [h.p.attr("role", "status").children(["Opening message…"])];
  return [
    h.p.attr("role", "alert").children(["This message is unavailable."]),
    h.div.children([workspaceRetryButton(toParent(Message.Retry()), h)]),
  ];
};

export const pane = <ParentMessage>(
  model: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  const { active, entry, thread } = model;
  const messages = readerMessages(thread?.messages, entry);
  const profiles = findProfiles(thread?.profiles);
  const middle = model.middleRevealed
    ? 0
    : collapsibleMiddleCount(messages, [model.id, active?.id]);
  return {
    key: readerKey(model),
    openInMail:
      thread || entry
        ? mailboxUrl(mailMessageLink(model.id), model.mailboxId)
        : null,
    detail: mailReader(
      {
        key: readerKey(model),
        label: "Mail details",
        attributes: [attribute("data-search-mail-reader", readerKey(model))],
        mount: RestoreSearchScroll({ pane: "detail" }),
        messages,
        participants: mailParticipantAvatars(
          h,
          "conversation",
          groupParticipants(conversationPeople(messages), profiles),
        ),
        before: [
          thread &&
            h.span
              .key("match")
              .attr("hidden", "")
              .onMount(ShowMatch({ id: model.id })),
          Boolean(entry && model.threadRequest) &&
            h.p.attr("role", "status").children("Opening conversation…"),
          ...(model.threadFailed
            ? [
                h.p
                  .attr("role", "alert")
                  .children("Could not load the conversation."),
                h.button
                  .attr("type", "button")
                  .on("click", () => toParent(Message.RetryThread()))
                  .children("Retry conversation"),
              ]
            : []),
        ],
        active: active && {
          id: active.id,
          content: content(model, toParent, h),
        },
        sender: ({ people }, address) => {
          const sender = people?.sender ?? { address, name: "" };
          const person = profiles.get(normalizePersonEmail(address));
          return {
            name: person?.name || sender.name,
            picture: h.span
              .class("inbox-profile-avatar")
              .attr("title", address)
              .children([mailAvatar(h, person, sender)]),
          };
        },
        onToggle: ({ id }) => toParent(Message.ToggledMessage({ id })),
        hidden:
          middle > 0
            ? { count: middle, reveal: toParent(Message.RevealedMiddle()) }
            : undefined,
      },
      h,
    ),
  };
};
