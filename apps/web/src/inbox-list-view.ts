import { groupParticipants } from "./mail-avatar.ts";
import {
  ItemActionMenu,
  mailIconPaths,
  alert,
  buttonElement as button,
  empty,
  item,
  itemGroup,
  outlineIcon,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import * as Filters from "./inbox-filters.ts";
import {
  mailFilterCount,
  MailboxView,
  mailMessagePage,
  supportsMailFilters,
} from "./inbox-contract.ts";
import { conversationSubject, formatMailTimestamp } from "./inbox-display.ts";
import { findProfiles } from "./inbox-reader.ts";
import * as Inbox from "./inbox.ts";
import {
  actionMenu,
  interact,
  participantAvatars,
  profileAvatar,
  type H,
} from "./inbox-view-shared.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import { mailSettingsPath, mailboxUrl } from "./mail-settings-contract.ts";

const { Message } = Inbox;

const Action = Schema.Struct({
  action: Schema.String,
  label: Schema.String,
  iconPaths: Schema.optionalKey(Schema.Array(Schema.String)),
  disabled: Schema.optionalKey(Schema.Boolean),
  destructive: Schema.optionalKey(Schema.Boolean),
});
const model = Inbox.Model.fields;

export const List = Schema.Struct({
  mailboxId: model.mailboxId,
  folder: model.folder,
  readOnly: model.readOnly,
  list: model.list,
  listError: model.listError,
  cursor: Schema.NullOr(Schema.String),
  emptyTitle: Schema.NullOr(Schema.String),
  filtered: Schema.Boolean,
  unavailable: Schema.Boolean,
  current: Schema.Array(Schema.String),
  rowActions: model.rowActions,
  actions: Schema.Record(Schema.String, Schema.Array(Action)),
});
type List = typeof List.Type;

export const listProjection = (
  model: Inbox.Model,
  unavailable: boolean,
): List => {
  const {
    mailboxId,
    folder,
    list,
    listRequest,
    listError,
    selected,
    readOnly,
    rowActions,
  } = model;
  const visible = Inbox.isListVisible(model);
  const filtered =
    mailFilterCount(model.filters.selection) > 0 && supportsMailFilters(folder);
  const error = listError?.background ? null : listError;
  const ready = list && !list.indexing && !error;
  return {
    mailboxId,
    folder,
    readOnly,
    list,
    listError: error,
    cursor: ready && visible && !listRequest ? list.cursor : null,
    filtered,
    unavailable,
    emptyTitle:
      ready && !list.messages.length && list.cursor === null
        ? filtered
          ? "No conversations match your filters"
          : Inbox.emptyFolderTitles[folder]
        : null,
    current: [
      ...(selected ? [selected] : []),
      ...(folder === "sent"
        ? []
        : (model.thread?.messages.map(({ id }) => id) ?? [])),
    ],
    rowActions,
    actions: Object.fromEntries(
      (list?.messages ?? []).flatMap((row) =>
        "sentAt" in row ? [] : [[row.id, Inbox.rowActionItems(model, row)]],
      ),
    ),
  };
};

const messageItem = (
  screen: List,
  message: NonNullable<List["list"]>["messages"][number],
  now: number,
  h: H,
) => {
  const { mailboxId, folder, readOnly, rowActions } = screen;
  const { id } = message;
  const sent = "sentAt" in message;
  const subject = sent
    ? message.subject || "(No subject)"
    : conversationSubject([message]);
  const people = sent
    ? [{ address: message.to, name: "" }]
    : (message.senders ?? message.participants);
  const profiles = findProfiles(sent ? undefined : message.profiles);
  const participants = groupParticipants(
    people.length ? people : [{ address: message.from, name: "" }],
    profiles,
  );
  const lead = (!sent && message.avatarSender) ||
    people[0] || { address: message.from, name: "" };
  const leadProfile = profiles.get(normalizePersonEmail(lead.address));
  const unread = !sent && message.unreadCount > 0;
  const actions = screen.actions[id] ?? [];
  const rowLinkId = actions.length
    ? ItemActionMenu.rowLinkId(rowActions.id, id)
    : undefined;
  const date = timestamp(
    sent ? message.sentAt : message.lastMessageAt,
    now,
    h,
    formatMailTimestamp,
  );
  return item(
    {
      key: id,
      href: mailboxUrl(mailMessagePage(folder, id), mailboxId),
      linkTitleOnly: true,
      title: subject,
      attributes: { "data-item-action-row": rowLinkId ? "" : undefined },
      linkAttributes: {
        id: rowLinkId,
        "data-message-id": id,
        "aria-current": screen.current.includes(id) ? "page" : undefined,
        "data-unread": unread ? "" : undefined,
        ...(unread ? { "aria-label": `Unread: ${subject}` } : {}),
      },
      media: h.span.class("inbox-list-avatar").children(
        profileAvatar(h, {
          key: `lead/${id}`,
          address: lead.address,
          person: leadProfile,
          name: leadProfile?.name || lead.name,
          appearance: lead.appearance,
          editLabel: readOnly ? undefined : `Edit profile for ${lead.address}`,
          canLinkSender: folder === "noise",
        }),
      ),
      description: h.div
        .class("inbox-item-details")
        .children(
          sent &&
            message.from &&
            h.span.class("inbox-item-from").children(`From ${message.from}`),
          h.div
            .class("inbox-item-preview")
            .children(
              h.span
                .class("inbox-preview-text")
                .children(message.bodyPreview ?? ""),
            ),
          participants.length > 1 &&
            h.div
              .class("inbox-item-summary")
              .children(
                participantAvatars(
                  h,
                  `participants/${id}`,
                  participants,
                  readOnly,
                  undefined,
                  5,
                ),
              ),
        ),
      action: rowLinkId
        ? h.div.class("inbox-row-actions").children(
            date,
            actionMenu(h, {
              id: `${rowActions.id}-${encodeURIComponent(id)}`,
              label: `Actions for ${subject}`,
              open: rowActions.row?.key === id && rowActions.row.menu.isOpen,
              items: actions,
              rowLinkId,
              emit: (message) =>
                interact(
                  Message.GotRowMenuMessage({
                    message: ItemActionMenu.Message.GotMenu({
                      key: id,
                      message,
                    }),
                  }),
                ),
            }),
          )
        : date,
    },
    h,
  );
};

const ObserveListEnd = Mount.makeStream(
  "ObserveMailListEnd",
  { args: { folder: MailboxView, cursor: Schema.String } },
  (element: HTMLDivElement, location) =>
    Stream.callback<typeof import("./inbox-view-shared.ts").Event.Type>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new IntersectionObserver(
              (entries) => {
                if (entries.some((entry) => entry.isIntersecting))
                  Queue.offerUnsafe(
                    queue,
                    interact(Message.RequestedMore(location)),
                  );
              },
              { root: element.parentElement, rootMargin: "0px 0px 384px" },
            );
            observer.observe(element);
            return observer;
          }),
          (observer) => Effect.sync(() => observer.disconnect()),
        ).pipe(Effect.andThen(Effect.never)),
    ).pipe(Stream.take(1)),
);

export const listView = (screen: List, h: H) => {
  const { list, listError, emptyTitle, cursor, folder } = screen;
  const failure = (message: string) =>
    alert(
      {
        message,
        severity: "error",
        announcement: "alert",
        action: button(h, {
          size: "sm",
          variant: "outline",
          onPress: interact(Message.RetriedList()),
        }).children("Retry"),
      },
      h,
    );
  const now = Date.now();
  return screen.unavailable
    ? h.div
        .class("workspace-list inbox-status")
        .attr("role", "status")
        .children(
          h.p.children("This mailbox is unavailable."),
          !screen.readOnly &&
            h.a.attr("href", mailSettingsPath).children("Mail settings"),
        )
    : h.section
        .class("workspace-list inbox-list")
        .attrs({
          "data-folder": folder,
          "aria-label": "Messages",
          tabindex: "-1",
        })
        .children(
          visuallyHiddenStatus(emptyTitle ?? "", h),
          h.div
            .key(folder)
            .class("workspace-results")
            .children(
              listError?.cursor === null && failure(listError.message),
              list?.indexing &&
                h.p
                  .class("inbox-status")
                  .attr("role", "status")
                  .children("Organizing existing mail…"),
              list &&
                (emptyTitle
                  ? empty(
                      {
                        title: emptyTitle,
                        icon: outlineIcon(h, mailIconPaths),
                        action: screen.filtered
                          ? button(h, {
                              size: "sm",
                              variant: "outline",
                              onPress: interact(
                                Inbox.toFiltersMessage(
                                  Filters.Message.Cleared(),
                                ),
                              ),
                            }).children("Clear filters")
                          : undefined,
                      },
                      h,
                    )
                  : itemGroup(
                      list.messages.map((message) =>
                        messageItem(screen, message, now, h),
                      ),
                      h,
                    )),
              listError?.cursor != null && failure(listError.message),
              cursor &&
                h.div
                  .key(cursor)
                  .class("inbox-list-end")
                  .attr("aria-hidden", "true")
                  .onMount(ObserveListEnd({ folder, cursor })),
            ),
        );
};
