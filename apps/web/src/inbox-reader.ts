import { Html as BrowserHtml } from "effect/ui/html";
import type { Component, Mount, View } from "effect/ui";
import {
  type Attribute,
  attribute,
  applyAttributes,
  key as elementKey,
} from "@orumai/ui/view-attributes";
import {
  buttonClassName,
  ellipsisIcon,
  itemDisclosure,
  marker,
  timestamp,
} from "@orumai/ui";
import type { ConversationMessage, MailEntry } from "./inbox-contract.ts";
import {
  conversationSubject,
  formatMailTimestamp,
  splitMailQuote,
} from "./inbox-display.ts";
import type { PersonMatch } from "./people-contract.ts";
import { mailHtmlDocument, mailHtmlSandbox } from "./inbox-html.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const previewNotice = {
  truncated: "This preview is shortened.",
  tooLarge: "This message is too large to preview.",
  unreadable: "This message could not be previewed.",
};

const messageDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

type Entry = typeof MailEntry.Type;

export const messageFromEntry = (entry: Entry): ConversationMessage => ({
  id: entry.id,
  ...("mailboxId" in entry && entry.mailboxId
    ? { mailboxId: entry.mailboxId }
    : {}),
  folder: "sentAt" in entry ? "sent" : "inbox",
  from: entry.from,
  to: entry.to,
  subject: entry.subject,
  timestamp: "sentAt" in entry ? entry.sentAt : entry.receivedAt,
  ...("receivedAt" in entry && entry.unread !== undefined
    ? { unread: entry.unread }
    : {}),
  ...(entry.people ? { people: entry.people } : {}),
});

export const findProfiles = (matches: readonly PersonMatch[] | undefined) =>
  new Map(matches?.map(({ email, person }) => [email, person]));

export const readerMessages = (
  messages: readonly ConversationMessage[] = [],
  entry: Entry | null,
): readonly ConversationMessage[] => {
  if (!entry) return messages;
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

export const messageBody = <Message>(
  entry: Entry,
  h: HtmlBuilder<Message>,
  display?: {
    showPlainText: boolean;
    imageRequest: string | null;
    imageError: boolean;
  },
) => {
  const html = display?.showPlainText ? undefined : entry.html;
  return [
    ...(html
      ? [
          h.iframe
            .key(`html-${entry.id}`)
            .class("inbox-html")
            .attr("title", "Email message")
            .attr("sandbox", mailHtmlSandbox)
            .attr("referrerpolicy", "no-referrer")
            .attr("srcdoc", mailHtmlDocument(html)),
          ...(display?.imageRequest
            ? [
                h.p
                  .class("inbox-preview")
                  .attr("role", "status")
                  .children(["Loading images…"]),
              ]
            : display?.imageError || entry.remoteImages?.unavailable
              ? [
                  h.p
                    .class("inbox-preview")
                    .children(["Some images could not be loaded."]),
                ]
              : []),
        ]
      : []),
    ...(!html && entry.text
      ? [
          h.div.class("inbox-body").children([
            ...splitMailQuote(entry.text).map(({ text, quoted }, index) =>
              quoted
                ? h.details
                    .key(String(index))
                    .class("inbox-quote")
                    .children([
                      h.summary
                        .attr("data-slot", "button")
                        .attr("aria-label", "Quoted text")
                        .attr("title", "Quoted text")
                        .class(
                          buttonClassName({
                            variant: "ghost",
                            size: "icon-sm",
                          }),
                        )
                        .children([ellipsisIcon(h)]),
                      h.blockquote.children([text]),
                    ])
                : h.div
                    .key(String(index))
                    .class("inbox-body-part")
                    .children([text]),
            ),
          ]),
        ]
      : []),
    ...(entry.preview !== "complete" || (!entry.text && !html)
      ? [
          h.p
            .class("inbox-preview")
            .children([
              entry.preview === "complete"
                ? "This message has no text body."
                : previewNotice[entry.preview],
            ]),
        ]
      : []),
  ];
};

// The host supplies actions separately so a mailbox-scoped search result can
// render the same reader without inheriting the current inbox's commands.
export const mailReader = <Message>(
  {
    key,
    label,
    attributes = [],
    mount,
    messages,
    participants,
    active,
    before = [],
    after = [],
    sender,
    onToggle,
    hidden,
  }: {
    key: string;
    label: string;
    attributes?: readonly Attribute<Message>[];
    mount?: Mount.Issued<Component.Noop, never, HTMLElement, never>;
    messages: readonly ConversationMessage[];
    participants?: Html;
    active: { id: string; content: readonly Html[]; actions?: Html } | null;
    before?: readonly Html[];
    after?: readonly Html[];
    sender: (
      message: ConversationMessage,
      address: string,
    ) => { name: string; picture: Html };
    onToggle?: (message: ConversationMessage) => Message;
    hidden?: { count: number; reveal: Message };
  },
  h: HtmlBuilder<Message>,
) => {
  const now = Date.now();
  const content = h.div.class("inbox-reader-content").children([
    messages.length > 0 &&
      h.header
        .class("inbox-conversation-heading")
        .children([h.h1.children(conversationSubject(messages)), participants]),
    ...before,
    ...(messages.length
      ? [
          h.ol
            .class("inbox-thread")
            .attr("aria-label", "Conversation messages")
            .children(
              messages.flatMap((message, index) => {
                if (hidden && index > 0 && index <= hidden.count) return [];
                const { id, from, timestamp: messageTime, unread } = message;
                const address = message.people?.sender?.address || from;
                const { name, picture } = sender(message, address);
                const expanded = active?.id === id;
                const preview = expanded ? undefined : message.bodyPreview;
                const previewId = `mail-preview-${id}`;
                const row = itemDisclosure(
                  {
                    key: id,
                    variant: "outline",
                    media: picture,
                    summary: [
                      preview
                        ? h.span
                            .attr("id", previewId)
                            .class("inbox-message-preview")
                            .children([preview])
                        : h.span
                            .class("inbox-message-sender")
                            .children([name || address || "Unknown sender"]),
                      ...(unread
                        ? [
                            h.span
                              .class("inbox-thread-unread")
                              .children(["Unread"]),
                          ]
                        : []),
                    ],
                    trailing: [
                      ...(expanded && active.actions ? [active.actions] : []),
                      timestamp(messageTime, now, h, formatMailTimestamp),
                    ],
                    ...(onToggle && messages.length > 1
                      ? {
                          toggle: {
                            label: `Message from ${address || "unknown sender"}, ${messageDateFormat.format(messageTime)}${unread ? ", unread" : ""}`,
                            onClick: onToggle(message),
                            attributes: [
                              attribute("data-thread-message-id", id),
                              ...(preview
                                ? [attribute("aria-describedby", previewId)]
                                : []),
                            ],
                          },
                        }
                      : {}),
                    ...(expanded
                      ? { panel: h.div.children([...active.content]) }
                      : {}),
                  },
                  h,
                );
                return index === 0 && hidden
                  ? [
                      row,
                      h.li.key("thread-middle").children([
                        marker(
                          {
                            label: `Show ${hidden.count} hidden ${hidden.count === 1 ? "message" : "messages"}`,
                            onClick: hidden.reveal,
                          },
                          h,
                        ),
                      ]),
                    ]
                  : [row];
              }),
            ),
        ]
      : []),
    ...(active && !messages.some(({ id }) => id === active.id)
      ? active.content
      : []),
    ...after,
  ]);
  const article = mount ? h.article.onMount(mount) : h.article;
  return applyAttributes(article, [
    elementKey(key),
    attribute("class", "workspace-detail inbox-reader"),
    attribute("aria-label", label),
    attribute("tabindex", -1),
    ...attributes,
  ]).children([content]);
};
