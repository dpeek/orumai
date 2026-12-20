import {
  DropdownMenu,
  ellipsisIconPaths,
  Popover,
  trashIconPaths,
  buttonElement as button,
  buttonClassName,
  itemDisclosure,
  nativeSelect,
  outlineIcon,
  PopoverPanel,
  timestamp,
} from "@orumai/ui";
import { Effect, Schema, Struct } from "effect";
import { Component, Mount } from "effect/ui";
import * as Attachments from "./inbox-attachments.ts";
import * as Compose from "./inbox-compose.ts";
import {
  inboxAttachmentApi,
  type ConversationMessage,
  type InboxAttachment,
  InboxEntry,
  MailEntry,
  MailInvitation,
  type InvitationEventDetails,
  SenderRule,
} from "./inbox-contract.ts";
import {
  collapsibleMiddleCount,
  conversationPeople,
  conversationSubject,
  formatMailTimestamp,
  splitMailQuote,
} from "./inbox-display.ts";
import { mailHtmlDocument, mailHtmlSandbox } from "./inbox-html.ts";
import * as QuickReply from "./inbox-inline-reply.ts";
import { messageFromEntry } from "./inbox-reader.ts";
import { senderOptions } from "./inbox-send.ts";
import * as Inbox from "./inbox.ts";
import {
  actionMenu,
  findProfiles,
  groupParticipants,
  interact,
  participantAvatars,
  profileAvatar,
  type H,
} from "./inbox-view-shared.ts";
import { mailEditor } from "./mail-editor-contract.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import { calendarEventPath, defaultCalendarId } from "./calendar-contract.ts";
import { calendarDays } from "./calendar-time.ts";
import { fileSize } from "./file-display.ts";
import { isWorkspaceSplit } from "./workspace.ts";

const { Message } = Inbox;

export const ConversationActions = Schema.Struct({
  menu: Inbox.Model.fields.conversationMenu,
  archived: Schema.NullOr(Schema.Boolean),
  busy: Schema.Boolean,
  senderRule: Schema.NullOr(SenderRule),
  senderRuleBusy: Schema.Boolean,
});

export const conversationActionsProjection = (
  model: Inbox.Model,
): typeof ConversationActions.Type => ({
  menu: model.conversationMenu,
  archived: Inbox.conversationArchiveTarget(model)
    ? Boolean(model.thread?.archived)
    : null,
  busy: model.archiveRequest !== null,
  senderRule: model.readOnly ? null : (model.thread?.senderRule ?? null),
  senderRuleBusy: model.senderRuleRequest !== null,
});

export const conversationActions = (
  screen: typeof ConversationActions.Type,
  h: H,
) =>
  actionMenu(h, {
    id: screen.menu.id,
    open: screen.menu.isOpen,
    label: "Conversation actions",
    disabled: screen.busy,
    items: [
      ...(screen.archived === null
        ? []
        : [Inbox.archiveItem(screen.archived, false)]),
      ...Inbox.senderPriorityItems(
        screen.senderRule ?? undefined,
        screen.senderRuleBusy,
      ),
    ],
    emit: Inbox.toConversationMenuMessage,
  });

export const Reader = Schema.Struct({
  ...Inbox.Model.mapFields(
    Struct.pick([
      "mailboxId",
      "folder",
      "readOnly",
      "thread",
      "threadRequest",
      "threadFailed",
      "active",
      "selected",
      "middleRevealed",
      "entry",
      "entryRequest",
      "entryError",
      "readFailed",
      "imageRequest",
      "imageError",
      "showPlainText",
      "invitationControls",
      "attachmentPopover",
      "messageMenu",
      "quickReply",
      "senders",
    ]),
  ).fields,
  composeReplyId: Inbox.Model.fields.selected,
  actions: Schema.NullOr(ConversationActions),
  unread: Schema.Boolean,
  readPending: Schema.Boolean,
  deletePending: Schema.Boolean,
  restorePending: Schema.Boolean,
  restoring: Schema.Boolean,
  indexing: Schema.Boolean,
  canReply: Schema.Boolean,
  canForward: Schema.Boolean,
});
type Reader = typeof Reader.Type;

export const readerProjection = (model: Inbox.Model): Reader => ({
  mailboxId: model.mailboxId,
  folder: model.folder,
  readOnly: model.readOnly,
  thread: model.thread,
  threadRequest: model.threadRequest,
  threadFailed: model.threadFailed,
  active: model.active,
  selected: model.selected,
  middleRevealed: model.middleRevealed,
  entry: model.entry,
  entryRequest: model.entryRequest,
  entryError: model.entryError,
  readFailed: model.readFailed,
  imageRequest: model.imageRequest,
  imageError: model.imageError,
  showPlainText: model.showPlainText,
  invitationControls: model.invitationControls,
  attachmentPopover: model.attachmentPopover,
  messageMenu: model.messageMenu,
  quickReply: model.quickReply,
  senders: model.senders,
  composeReplyId: model.compose.reply?.originalId ?? null,
  actions:
    model.folder === "trash" || isWorkspaceSplit(model.layout)
      ? null
      : conversationActionsProjection(model),
  unread: Inbox.entryUnread(model),
  readPending: Boolean(model.entry && model.readRequests[model.entry.id]),
  deletePending: model.deleteRequest !== null,
  restorePending: model.recovery.request !== null,
  restoring: Boolean(
    model.active && model.recovery.restoring === model.active.id,
  ),
  indexing: model.list?.indexing ?? false,
  canReply: Inbox.replyTarget(model) !== null,
  canForward: Boolean(
    Inbox.ownerComposeSender(model) &&
    model.entry &&
    model.entry.id === model.active?.id,
  ),
});

const FocusReader = Mount.make("FocusMailReader", {}, (element: HTMLElement) =>
  Effect.sync(() => {
    element.focus({ preventScroll: true });
    return Component.noop;
  }),
);

const messageDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const previewNotice = {
  truncated: "This preview is shortened.",
  tooLarge: "This message is too large to preview.",
  unreadable: "This message could not be previewed.",
};

const messageBody = (entry: typeof MailEntry.Type, model: Reader, h: H) => {
  const html = model.showPlainText ? undefined : entry.html;
  return [
    html &&
      h.iframe
        .key(entry.id)
        .class("inbox-html")
        .attrs({
          title: "Email message",
          sandbox: mailHtmlSandbox,
          referrerpolicy: "no-referrer",
          srcdoc: mailHtmlDocument(html),
        }),
    html &&
      (model.imageRequest
        ? h.p
            .class("inbox-preview")
            .attr("role", "status")
            .children("Loading images…")
        : Boolean(model.imageError || entry.remoteImages?.unavailable) &&
          h.p
            .class("inbox-preview")
            .children("Some images could not be loaded.")),
    !html &&
      entry.text &&
      h.div.class("inbox-body").children(
        splitMailQuote(entry.text).map(({ text, quoted }, index) =>
          quoted
            ? h.details
                .key(String(index))
                .class("inbox-quote")
                .children(
                  h.summary
                    .class(
                      buttonClassName({ variant: "ghost", size: "icon-sm" }),
                    )
                    .attrs({
                      "data-slot": "button",
                      "aria-label": "Quoted text",
                      title: "Quoted text",
                    })
                    .children(outlineIcon(h, ellipsisIconPaths)),
                  h.blockquote.children(text),
                )
            : h.div.key(String(index)).class("inbox-body-part").children(text),
        ),
      ),
    (entry.preview !== "complete" || (!entry.text && !html)) &&
      h.p
        .class("inbox-preview")
        .children(
          entry.preview === "complete"
            ? "This message has no text body."
            : previewNotice[entry.preview],
        ),
  ];
};

const downloadAttachment = (
  attachment: InboxAttachment,
  id: string,
  model: Reader,
  h: H,
) =>
  h.a
    .class(buttonClassName({ variant: "ghost", size: "icon-sm" }))
    .attrs({
      href: mailboxUrl(
        inboxAttachmentApi(id, attachment.part, model.folder === "trash"),
        model.mailboxId,
      ),
      download: attachment.name,
      "data-slot": "button",
      "aria-label": `Download ${attachment.name}`,
      title: `Download ${attachment.name}`,
    })
    .children(outlineIcon(h, ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"]));

const attachmentActions = (model: Reader, h: H) => {
  const entry = model.entry;
  if (!entry?.attachments?.length || entry.id !== model.active?.id)
    return undefined;
  const popover = model.attachmentPopover;
  const label = `Attachments (${entry.attachments.length})`;
  const buttonId = Popover.buttonId(popover.id);
  const emit = (message: typeof Popover.Message.Type) =>
    interact(Inbox.toAttachmentPopoverMessage(message));
  return h.div.children(
    button(h, {
      variant: "ghost",
      size: "icon-sm",
      onPress: emit(
        popover.isOpen
          ? Popover.Message.RequestedClose()
          : Popover.Message.RequestedOpen(),
      ),
    })
      .attrs({
        id: buttonId,
        "aria-label": label,
        "aria-expanded": popover.isOpen ? "true" : "false",
        "aria-controls": popover.id,
      })
      .children(
        outlineIcon(h, [
          "m21 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.5-8.5",
        ]),
      ),
    PopoverPanel(h, {
      props: {
        panelId: popover.id,
        anchorId: buttonId,
        label,
        labelledBy: "",
        open: popover.isOpen,
        placement: "bottom-end",
        topLayer: true,
        backdrop: false,
        panelClassName: "",
        compact: false,
        focusSelector: "",
        focusPanel: true,
        sideOffset: 6,
      },
      slots: {
        content: h.section
          .class("inbox-attachments")
          .attr("aria-label", "Attachments")
          .children(
            h.ul.children(
              entry.attachments.map((attachment) =>
                h.li.key(String(attachment.part)).children(
                  h.div
                    .class("inbox-attachment-details")
                    .children(
                      h.strong.children(attachment.name),
                      h.span.children(fileSize(attachment.size)),
                    ),
                  button(h, {
                    variant: "ghost",
                    size: "icon-sm",
                    props: { disabled: !attachment.preview },
                    onPress: interact(
                      Inbox.toAttachmentMessage(
                        Attachments.Message.Opened({
                          id: entry.id,
                          part: attachment.part,
                        }),
                      ),
                    ),
                  })
                    .attrs({
                      "aria-label": `Preview ${attachment.name}`,
                      title: attachment.preview
                        ? `Preview ${attachment.name}`
                        : "Preview unavailable for this file type",
                      "aria-haspopup": "dialog",
                      "aria-controls": Attachments.initial.dialog.id,
                    })
                    .children(
                      outlineIcon(h, [
                        "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z",
                        "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
                      ]),
                    ),
                  downloadAttachment(attachment, entry.id, model, h),
                ),
              ),
            ),
          ),
      },
      onEmit: {
        CloseRequested: ({ focusLeft }) =>
          emit(
            focusLeft
              ? Popover.Message.BlurredPanel()
              : Popover.Message.RequestedClose(),
          ),
      },
    }),
  );
};

type MessageAction =
  | "toggleUnread"
  | "download"
  | "restore"
  | "loadBlockedImages"
  | "retryImages"
  | "togglePlainText";

const messageTools = (model: Reader, h: H) => {
  const { active, entry } = model;
  if (!active) return undefined;
  const trash = model.folder === "trash";
  const items: DropdownMenu.Item<MessageAction>[] = [];
  if (entry?.id === active.id && entry.html) {
    items.push({
      action: "togglePlainText",
      label: model.showPlainText ? "Show formatted email" : "Show plain text",
      iconPaths: ["M4 5h16M4 10h16M4 15h10M4 20h10"],
    });
    if (entry.remoteImages?.blocked)
      items.push({
        action: "loadBlockedImages",
        label: "Load blocked images",
        iconPaths: ["M3 3h18v18H3zM3 16l5-5 4 4 4-6 5 7M7 7h.01"],
        disabled: model.imageRequest !== null,
      });
    if (model.imageError)
      items.push({
        action: "retryImages",
        label: "Retry loading images",
        iconPaths: ["M3 12a9 9 0 1 1 2.7 6.4M3 12V5m0 7h7"],
        disabled: model.imageRequest !== null,
      });
  }
  if (active.folder === "inbox") {
    if (!trash && entry?.id === active.id && "receivedAt" in entry)
      items.push({
        action: "toggleUnread",
        label: model.unread ? "Mark read" : "Mark unread",
        disabled: model.readPending,
        iconPaths: [Inbox.readIconPath],
      });
    items.push({
      action: "download",
      label: "Download .eml",
      iconPaths: [
        "M12 3v12m-5-5 5 5 5-5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
      ],
    });
  }
  if (trash)
    items.push({
      action: "restore",
      label: model.restoring ? "Restoring…" : "Restore message",
      disabled: model.restorePending,
      iconPaths: [Inbox.restoreIconPath],
    });

  const compose = (
    mode: Parameters<typeof Compose.composeTriggerId>[0],
    label: string,
    paths: readonly string[],
    message: Inbox.Message,
  ) =>
    button(h, { variant: "ghost", size: "icon-sm", onPress: interact(message) })
      .attrs({
        id: Compose.composeTriggerId(mode),
        title: label,
        "aria-label": label,
        "aria-haspopup": "dialog",
        "aria-controls": Compose.dialogId,
      })
      .children(outlineIcon(h, paths));

  return h.div.class("inbox-message-tools").children(
    attachmentActions(model, h),
    model.canReply && [
      compose(
        "reply",
        "Reply",
        ["m10 7-5 5 5 5", "M5 12h9a5 5 0 0 1 5 5v2"],
        Message.RequestedReply(),
      ),
      compose(
        "reply-all",
        "Reply all",
        ["M7 7l-5 5 5 5", "m12 7-5 5 5 5", "M7 12h9a5 5 0 0 1 5 5v2"],
        Message.RequestedReplyAll(),
      ),
    ],
    !trash &&
      model.canForward &&
      compose(
        "forward",
        "Forward",
        ["m14 7 5 5-5 5", "M19 12h-9a5 5 0 0 0-5 5v2"],
        Message.RequestedForward(),
      ),
    !trash &&
      !model.readOnly &&
      button(h, {
        variant: "ghost",
        size: "icon-sm",
        props: { disabled: model.deletePending },
        onPress: interact(Message.RequestedMessageDelete({ id: active.id })),
      })
        .attrs({
          "aria-label": "Delete message",
          title: "Delete message",
          "data-message-delete": "",
        })
        .children(outlineIcon(h, trashIconPaths)),
    actionMenu(h, {
      id: model.messageMenu.id,
      open: model.messageMenu.isOpen,
      label: "Message actions",
      items,
      emit: Inbox.toMessageMenuMessage,
    }),
  );
};

const invitationDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeZone: "UTC",
});
const invitationTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const invitationSecondsFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

const invitationWhen = ({
  allDay,
  start,
  end,
  timeZone,
}: InvitationEventDetails) => {
  const format = (value: string) =>
    allDay
      ? invitationDateFormat.format(new Date(value))
      : (value.endsWith(":00")
          ? invitationTimeFormat
          : invitationSecondsFormat
        ).format(new Date(`${value}Z`));
  const last = allDay ? calendarDays(end, -1) : end;
  const when =
    start === last ? format(start) : `${format(start)} – ${format(last)}`;
  return `${when} · ${allDay ? "All day" : (timeZone ?? "Local time")}`;
};

const invitationChanges = (
  current: InvitationEventDetails,
  incoming: InvitationEventDetails,
  h: H,
) => {
  const differences = [
    ["Title", current.title, incoming.title],
    ["Date and time", invitationWhen(current), invitationWhen(incoming)],
    ["Location", current.location, incoming.location],
    ["Description", current.description, incoming.description],
  ].filter(([, before, after]) => before !== after);
  return differences.length
    ? h.table
        .class("inbox-invitation-comparison")
        .attr("aria-label", "Invitation changes")
        .children(
          h.thead.children(
            h.tr.children(
              ["Field", "Saved event", "Invitation"].map((title) =>
                h.th.key(title).attr("scope", "col").children(title),
              ),
            ),
          ),
          h.tbody.children(
            differences.map(([field, before, after]) =>
              h.tr
                .key(field!)
                .children(
                  h.th.attr("scope", "row").children(field),
                  h.td.children(before || "None"),
                  h.td.children(after || "None"),
                ),
            ),
          ),
        )
    : h.p.children(
        "The invitation and your saved event have the same details.",
      );
};

const invitationCard = (
  invitation: typeof MailInvitation.Type,
  calendars: NonNullable<typeof InboxEntry.Type.invitationCalendars>,
  model: Reader,
  h: H,
) => {
  const { part, organizer, organizerName, status } = invitation;
  const control = model.invitationControls[part];
  const busy = Boolean(control?.request);
  const organizerText = `Organizer · ${organizerName ? `${organizerName} <${organizer}>` : organizer}`;
  const notice =
    control?.notice && h.p.attr("role", "status").children(control.notice);
  const error =
    control?.error && h.p.attr("role", "alert").children(control.error);
  const section = h.section.key(`calendar-${part}`).class("inbox-invitation");
  const calendarLink = (id: string) =>
    h.a.attr("href", calendarEventPath(id)).children("Open in Calendar");
  const save = (
    label: string,
    variant?: "outline" | "destructive",
    focusableWhenDisabled = false,
  ) =>
    button(h, {
      size: "sm",
      variant,
      props: { disabled: busy, focusableWhenDisabled },
      onPress: interact(Message.SavedInvitation({ part })),
    }).children(label);
  const reviewButton = (label: string, revision: string) =>
    button(h, {
      size: "sm",
      variant: "outline",
      props: { disabled: busy },
      onPress: interact(Message.ToggledInvitationReview({ part, revision })),
    }).children(label);
  if ("kind" in invitation) {
    const saved = status.state === "cancellation" ? status : undefined;
    const review = saved && control?.toggledReviewRevision === saved.revision;
    return section.children(
      h.h2.children(saved?.current.title ?? "Meeting cancelled"),
      saved && h.p.children("Meeting cancelled by the organizer."),
      h.p.children(organizerText),
      saved && [
        h.p.children(invitationWhen(saved.current)),
        h.p.children(`Calendar · ${saved.calendar}`),
      ],
      notice,
      saved?.eligibility === "unknown" &&
        h.p.children("Invitation order is unknown for this saved event."),
      saved?.eligibility === "stale" &&
        h.p.children(
          "Your saved event has the same or a newer organizer sequence.",
        ),
      saved?.eligibility === "remove" &&
        h.div
          .class("inbox-invitation-actions")
          .children(
            reviewButton(
              review ? "Keep saved event" : "Review cancellation",
              saved.revision,
            ),
            review &&
              save(
                busy ? "Removing…" : "Remove from Calendar",
                "destructive",
                true,
              ),
          ),
      status.state === "cancellation" || status.state === "saved"
        ? calendarLink(status.eventId)
        : status.state === "removed"
          ? h.p
              .attr("role", "status")
              .children("This event was removed from your calendar.")
          : h.p.children("You don’t have a saved copy of this event."),
      error,
    );
  }
  const review =
    status.state === "update" &&
    control?.toggledReviewRevision !== status.revision;
  return section.children(
    h.h2.children(invitation.title),
    h.p.children(organizerText),
    h.p.children(
      invitation.recurring
        ? `Repeats · First occurrence ${invitationWhen(invitation)}`
        : invitationWhen(invitation),
    ),
    notice,
    (status.state === "saved" || status.state === "update") &&
      status.orderingUnknown &&
      h.p.children("Invitation order is unknown for this saved event."),
    status.state === "update" &&
      review &&
      invitationChanges(status.current, invitation, h),
    status.state === "update" &&
      h.div
        .class("inbox-invitation-actions")
        .children(
          reviewButton(
            review ? "Keep current event" : "Review update",
            status.revision,
          ),
          review && save(busy ? "Applying…" : "Apply update", undefined, true),
        ),
    status.state === "saved" || status.state === "update"
      ? calendarLink(status.eventId)
      : status.state === "removed"
        ? h.p
            .attr("role", "status")
            .children("This event was removed from your calendar.")
        : h.div.class("inbox-invitation-actions").children(
            nativeSelect(
              {
                label: "Calendar",
                showLabel: false,
                value: control?.calendarId ?? defaultCalendarId,
                disabled: busy,
                options: calendars.map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
                onChange: (calendarId) =>
                  interact(Message.ChoseInvitationCalendar({ part, calendarId })),
              },
              h,
            ),
            save(busy ? "Adding…" : "Add to Calendar", "outline"),
          ),
    error,
  );
};

const entryContent = (model: Reader, h: H) => {
  const { entry } = model;
  return h.div.children(
    entry &&
      model.readFailed === entry.id &&
      h.p
        .attr("role", "alert")
        .children("Could not update read status. Try again."),
    model.entryRequest &&
      h.p.attr("role", "status").children("Opening message…"),
    model.entryError && [
      h.p.attr("role", "alert").children(model.entryError),
      h.button
        .attr("type", "button")
        .on("click", () => interact(Message.RetriedEntry()))
        .children("Retry"),
    ],
    entry && messageBody(entry, model, h),
    entry && "receivedAt" in entry && entry.invitationCalendars
      ? (entry.invitations ?? []).map((invitation) =>
          invitationCard(invitation, entry.invitationCalendars!, model, h),
        )
      : undefined,
  );
};

const quickReply = (
  model: Reader,
  anchor: string,
  messages: readonly ConversationMessage[],
  h: H,
) => {
  const latest = messages.at(-1);
  const draft =
    model.quickReply.anchor === anchor ? model.quickReply : QuickReply.initial;
  if (
    model.readOnly ||
    model.folder === "trash" ||
    !latest ||
    model.indexing ||
    (!model.senders.length && !draft.target)
  )
    return undefined;
  const preferredSender =
    normalizePersonEmail(
      (latest.folder === "sent"
        ? latest.people?.sender?.address
        : latest.deliveryAddress) ?? "",
    ) ||
    model.senders[0] ||
    null;
  const latestIncoming =
    messages.findLast(({ folder }) => folder === "inbox")?.id ?? null;
  const sending = draft.request !== null;
  const from = draft.from ?? "";
  const senderReady = model.senders.includes(from);
  const emit = (message: typeof QuickReply.Message.Type) =>
    interact(Inbox.toQuickReplyMessage(message));
  return h.form
    .class("inbox-inline-reply")
    .attr("aria-label", "Quick reply")
    .on("submit", () => emit(QuickReply.Message.Submitted({ anchor })), {
      preventDefault: "always",
    })
    .children(
      draft.target && [
        nativeSelect(
          {
            label: "From",
            value: senderReady ? from : "",
            options: senderOptions(model.senders, draft.from),
            disabled: sending || !model.senders.length,
            onChange: (from) => emit(QuickReply.Message.ChangedSender({ from })),
          },
          h,
        ),
        !senderReady &&
          h.p.children(
            model.senders.length
              ? "Choose another From address."
              : "No From addresses are available.",
          ),
      ],
      h.div.class("inbox-inline-reply-row").children(
        mailEditor(h)
          .key(anchor)
          .attr("name", "body")
          .label("Reply")
          .compact(true)
          .readOnly(sending)
          .prop("value", {
            text: draft.text,
            ...(draft.html !== undefined ? { html: draft.html } : {}),
          })
          .on("body-edited", (body) =>
            emit(
              QuickReply.Message.Edited({
                anchor,
                latest: latest.id,
                latestIncoming,
                preferredSender,
                ...body,
              }),
            ),
          ),
        draft.text.trim() &&
          button(h, {
            size: "sm",
            props: { type: "submit", disabled: sending || !senderReady },
          }).children(sending ? "Sending…" : "Send"),
      ),
      draft.target &&
        draft.target !== latest.id &&
        h.p.children("Replying to the message you started with."),
    );
};

const readerMessages = (model: Reader): readonly ConversationMessage[] => {
  const messages = model.thread?.messages ?? [];
  const { entry, active } = model;
  if (!entry || !active) return messages;
  if (messages.some(({ id }) => id === entry.id))
    return messages.map((message) =>
      message.id === entry.id && entry.people
        ? { ...message, people: entry.people }
        : message,
    );
  return [...messages, messageFromEntry(entry)].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
};

export const readerView = (model: Reader, h: H) => {
  const { active, selected } = model;
  if (!selected) return undefined;
  const messages = readerMessages(model);
  const profiles = findProfiles(model.thread?.profiles);
  const participants = groupParticipants(
    conversationPeople(messages),
    profiles,
  );
  const noiseSender =
    model.folder === "noise" ? model.thread?.senderRule?.address : undefined;
  const middle = model.middleRevealed
    ? 0
    : collapsibleMiddleCount(messages, [
        selected,
        active?.id,
        model.quickReply.target,
        model.composeReplyId,
      ]);
  const firstHidden = middle > 0 ? messages[1]?.id : undefined;
  const now = Date.now();
  return h.article
    .key(selected)
    .class("workspace-detail inbox-reader")
    .attrs({ "aria-label": "Message", tabindex: "-1" })
    .onMount(FocusReader())
    .children(
      h.div.class("inbox-reader-content").children(
        !model.thread &&
          model.threadRequest &&
          !model.entryRequest &&
          !model.entry &&
          h.p.attr("role", "status").children("Opening conversation…"),
        model.threadFailed && [
          h.p
            .attr("role", "alert")
            .children("Could not load the conversation."),
          h.button
            .attr("type", "button")
            .on("click", () => interact(Message.RetriedThread()))
            .children("Retry conversation"),
        ],
        messages.length > 0 && [
          h.header
            .class("inbox-conversation-heading")
            .children(
              h.div
                .class("inbox-conversation-title")
                .children(
                  h.h1.children(conversationSubject(messages)),
                  model.actions && conversationActions(model.actions, h),
                ),
              participants.length > 0 &&
                participantAvatars(
                  h,
                  "conversation",
                  participants,
                  model.readOnly,
                  noiseSender,
                ),
            ),
          h.ol
            .class("inbox-thread")
            .attr("aria-label", "Conversation messages")
            .children(
              messages.flatMap((message, index) => {
                if (firstHidden && index > 0 && index <= middle) return [];
                const { id, folder, from, timestamp: time, unread } = message;
                const address = message.people?.sender?.address || from;
                const person = profiles.get(normalizePersonEmail(address));
                const name = person?.name || message.people?.sender?.name || "";
                const expanded = active?.id === id;
                const preview = expanded ? undefined : message.bodyPreview;
                const previewId = `mail-preview-${id}`;
                const row = itemDisclosure(
                  {
                    key: id,
                    variant: "outline",
                    media: profileAvatar(h, {
                      key: `sender/${id}`,
                      address,
                      person,
                      name,
                      appearance: message.people?.sender?.appearance,
                      editLabel: model.readOnly
                        ? undefined
                        : `Edit profile for ${address}`,
                      canLinkSender:
                        model.folder === "noise" && folder === "inbox",
                    }),
                    summary: [
                      preview
                        ? h.span
                            .class("inbox-message-preview")
                            .attr("id", previewId)
                            .children(preview)
                        : h.span
                            .class("inbox-message-sender")
                            .children(name || address || "Unknown sender"),
                      unread &&
                        h.span.class("inbox-thread-unread").children("Unread"),
                    ],
                    trailing: [
                      expanded && messageTools(model, h),
                      timestamp(time, now, h, formatMailTimestamp),
                    ],
                    toggle:
                      messages.length > 1
                        ? {
                            label: `Message from ${address || "unknown sender"}, ${messageDateFormat.format(time)}${unread ? ", unread" : ""}`,
                            onClick: interact(Message.ToggledMessage({ id, folder })),
                            attributes: {
                              "data-thread-message-id": id,
                              "aria-describedby": preview
                                ? previewId
                                : undefined,
                            },
                          }
                        : undefined,
                    panel: expanded ? entryContent(model, h) : undefined,
                  },
                  h,
                );
                return index === 0 && firstHidden
                  ? [
                      row,
                      h.li.key("thread-middle").children(
                        button(h, {
                          variant: "ghost",
                          size: "sm",
                          onPress: interact(
                            Message.RevealedMiddle({
                              firstMessageId: firstHidden,
                            }),
                          ),
                        }).children(
                          `Show ${middle} hidden ${middle === 1 ? "message" : "messages"}`,
                        ),
                      ),
                    ]
                  : [row];
              }),
            ),
        ],
        active &&
          !messages.some(({ id }) => id === active.id) &&
          entryContent(model, h),
        quickReply(model, selected, messages, h),
      ),
    );
};
