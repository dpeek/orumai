import { buttonElement as button, nativeSelect, outlineIcon } from "@orumai/ui";
import { Schema, Struct } from "effect";
import * as Tools from "./inbox-message-tools.ts";
import {
  messageTools,
  messageToolFeedback,
} from "./inbox-message-tools-view.ts";
import * as Compose from "./inbox-compose.ts";
import {
  type ConversationMessage,
  InboxEntry,
  MailEntry,
  MailInvitation,
  type InvitationEventDetails,
} from "./inbox-contract.ts";
import { collapsibleMiddleCount, conversationPeople } from "./inbox-display.ts";
import * as QuickReply from "./inbox-inline-reply.ts";
import {
  findProfiles,
  mailReader,
  messageBody,
  readerMessages,
} from "./inbox-reader.ts";
import { senderOptions } from "./inbox-send.ts";
import * as Inbox from "./inbox.ts";
import {
  interact,
  participantAvatars,
  profileAvatar,
  type H,
} from "./inbox-view-shared.ts";
import { mailEditor } from "./mail-editor-contract.ts";
import { groupParticipants } from "./mail-avatar.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import { calendarEventPath, defaultCalendarId } from "./calendar-contract.ts";
import { calendarDays } from "./calendar-time.ts";
import {
  ConversationActions,
  conversationDetailToolbar,
} from "./conversation-toolbar.ts";

export { ConversationActions };

const { Message } = Inbox;

export const conversationActionsProjection = (
  model: Inbox.Model,
): typeof ConversationActions.Type => ({
  menu: model.conversationMenu,
  archived: Inbox.conversationArchiveTarget(model)
    ? Boolean(model.thread?.archived)
    : null,
  busy: model.archiveRequest !== null,
  items: Inbox.conversationActionItems(
    Inbox.mailConversationCapabilities(model),
    model,
  ),
});

export const conversationToolbar = (
  screen: typeof ConversationActions.Type,
  split: boolean,
  h: H,
) =>
  conversationDetailToolbar(
    {
      actions: screen,
      split,
      backLabel: "Back to messages",
      back: interact(Message.RequestedBack()),
      archive: interact(Message.RequestedConversationArchive()),
      emit: (message) => interact(Inbox.toConversationMenuMessage(message)),
    },
    h,
  );

export const Reader = Schema.Struct({
  ...Inbox.Model.mapFields(
    Struct.pick([
      "folder",
      "readOnly",
      "thread",
      "threadRequest",
      "threadFailed",
      "active",
      "selected",
      "middleRevealed",
      "entry",
      "messageTools",
      "entryRequest",
      "entryError",
      "readFailed",
      "invitationControls",
      "quickReply",
      "senders",
    ]),
  ).fields,
  composeReplyId: Inbox.Model.fields.selected,
  toolOptions: Schema.NullOr(Tools.ViewOptions),
  indexing: Schema.Boolean,
  canReply: Schema.Boolean,
  canForward: Schema.Boolean,
});
type Reader = typeof Reader.Type;

export const readerProjection = (model: Inbox.Model): Reader => ({
  folder: model.folder,
  readOnly: model.readOnly,
  thread: model.thread,
  threadRequest: model.threadRequest,
  threadFailed: model.threadFailed,
  active: model.active,
  selected: model.selected,
  middleRevealed: model.middleRevealed,
  entry: model.entry,
  messageTools: model.messageTools,
  toolOptions: Inbox.messageToolOptions(model),
  entryRequest: model.entryRequest,
  entryError: model.entryError,
  readFailed: model.readFailed,
  invitationControls: model.invitationControls,
  quickReply: model.quickReply,
  senders: model.senders,
  composeReplyId: model.compose.reply?.originalId ?? null,
  indexing: model.list?.indexing ?? false,
  canReply: Inbox.replyTarget(model) !== null,
  canForward: Boolean(
    Inbox.ownerComposeSender(model) &&
    model.entry &&
    model.entry.id === model.active?.id,
  ),
});

const composeTools = (model: Reader, h: H) => {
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

  return [
    ...(model.canReply
      ? [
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
        ]
      : []),
    ...(model.folder !== "trash" && model.canForward
      ? [
          compose(
            "forward",
            "Forward",
            ["m14 7 5 5-5 5", "M19 12h-9a5 5 0 0 0-5 5v2"],
            Message.RequestedForward(),
          ),
        ]
      : []),
  ];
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
                  interact(
                    Message.ChoseInvitationCalendar({ part, calendarId }),
                  ),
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
    entry && messageBody(entry, h, model.messageTools),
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
            onChange: (from) =>
              emit(QuickReply.Message.ChangedSender({ from })),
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

export const readerView = (model: Reader, h: H) => {
  const { active, selected, entry, toolOptions } = model;
  if (!selected) return undefined;
  const messages = readerMessages(model.thread?.messages, model.entry);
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
  const options = entry && toolOptions && { ...toolOptions, entry };
  const emit = (message: Tools.Message) =>
    interact(
      Message.GotMessageTools({
        key: options ? Tools.targetKey(options.target) : "",
        message,
      }),
    );
  return mailReader(
    {
      key: selected,
      label: "Message",
      messages,
      participants: participantAvatars(
        h,
        "conversation",
        participants,
        model.readOnly,
        noiseSender,
      ),
      before: [
        !model.thread &&
          Boolean(model.threadRequest) &&
          !model.entryRequest &&
          !model.entry &&
          h.p.attr("role", "status").children("Opening conversation…"),
        ...(model.threadFailed
          ? [
              h.p
                .attr("role", "alert")
                .children("Could not load the conversation."),
              h.button
                .attr("type", "button")
                .on("click", () => interact(Message.RetriedThread()))
                .children("Retry conversation"),
            ]
          : []),
      ],
      active: active && {
        id: active.id,
        content: [
          ...(options
            ? messageToolFeedback(model.messageTools, options, emit, h)
            : []),
          entryContent(model, h),
        ],
        actions:
          options &&
          messageTools(
            model.messageTools,
            options,
            emit,
            h,
            composeTools(model, h),
          ),
      },
      sender: ({ id, folder, people }, address) => {
        const person = profiles.get(normalizePersonEmail(address));
        const name = person?.name || people?.sender?.name || "";
        return {
          name,
          picture: profileAvatar(h, {
            key: `sender/${id}`,
            address,
            person,
            name,
            appearance: people?.sender?.appearance,
            editLabel: model.readOnly
              ? undefined
              : `Edit profile for ${address}`,
            canLinkSender: model.folder === "noise" && folder === "inbox",
          }),
        };
      },
      onToggle: ({ id, folder }) =>
        interact(Message.ToggledMessage({ id, folder })),
      hidden: firstHidden
        ? {
            count: middle,
            reveal: interact(
              Message.RevealedMiddle({ firstMessageId: firstHidden }),
            ),
          }
        : undefined,
      after: [quickReply(model, selected, messages, h)],
    },
    h,
  );
};
