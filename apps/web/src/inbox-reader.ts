import {
  buttonClassName,
  ellipsisIcon,
  itemDisclosure,
  marker,
  timestamp,
} from "@orumai/ui";
import type { Attribute, Html, HtmlBuilder } from "foldkit/html";
import type { ConversationMessage, MailEntry } from "./inbox-contract.ts";
import { formatMailTimestamp, splitMailQuote } from "./inbox-display.ts";
import { mailHtmlDocument, mailHtmlSandbox } from "./inbox-html.ts";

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
          h.iframe([
            h.Key(`html-${entry.id}`),
            h.Class("inbox-html"),
            h.Title("Email message"),
            h.Sandbox(mailHtmlSandbox),
            h.Referrerpolicy("no-referrer"),
            h.Srcdoc(mailHtmlDocument(html)),
          ]),
          ...(display?.imageRequest
            ? [
                h.p(
                  [h.Class("inbox-preview"), h.Role("status")],
                  ["Loading images…"],
                ),
              ]
            : display?.imageError || entry.remoteImages?.unavailable
              ? [
                  h.p(
                    [h.Class("inbox-preview")],
                    ["Some images could not be loaded."],
                  ),
                ]
              : []),
        ]
      : []),
    ...(!html && entry.text
      ? [
          h.div(
            [h.Class("inbox-body")],
            [
              ...splitMailQuote(entry.text).map(({ text, quoted }, index) =>
                quoted
                  ? h.details(
                      [h.Key(String(index)), h.Class("inbox-quote")],
                      [
                        h.summary(
                          [
                            h.DataAttribute("slot", "button"),
                            h.AriaLabel("Quoted text"),
                            h.Title("Quoted text"),
                            h.Class(
                              buttonClassName({
                                variant: "ghost",
                                size: "icon-sm",
                              }),
                            ),
                          ],
                          [ellipsisIcon(h)],
                        ),
                        h.blockquote([], [text]),
                      ],
                    )
                  : h.div(
                      [h.Key(String(index)), h.Class("inbox-body-part")],
                      [text],
                    ),
              ),
            ],
          ),
        ]
      : []),
    ...(entry.preview !== "complete" || (!entry.text && !html)
      ? [
          h.p(
            [h.Class("inbox-preview")],
            [
              entry.preview === "complete"
                ? "This message has no text body."
                : previewNotice[entry.preview],
            ],
          ),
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
    messages,
    active,
    before = [],
    related,
    after = [],
    sender,
    onToggle,
    hidden,
  }: {
    key: string;
    label: string;
    attributes?: readonly Attribute<Message>[];
    messages: readonly ConversationMessage[];
    active: { id: string; content: readonly Html[]; actions?: Html } | null;
    before?: readonly Html[];
    related?: Html;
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
  const content = h.div(
    [h.Class("inbox-reader-content")],
    [
      ...before,
      ...(related
        ? [h.div([h.Class("inbox-conversation-related")], [related])]
        : []),
      ...(messages.length
        ? [
            h.ol(
              [h.Class("inbox-thread"), h.AriaLabel("Conversation messages")],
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
                        ? h.span(
                            [h.Id(previewId), h.Class("inbox-message-preview")],
                            [preview],
                          )
                        : h.span(
                            [h.Class("inbox-message-sender")],
                            [name || address || "Unknown sender"],
                          ),
                      ...(unread
                        ? [h.span([h.Class("inbox-thread-unread")], ["Unread"])]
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
                              h.DataAttribute("thread-message-id", id),
                              ...(preview
                                ? [h.AriaDescribedBy(previewId)]
                                : []),
                            ],
                          },
                        }
                      : {}),
                    ...(expanded
                      ? { panel: h.div([], [...active.content]) }
                      : {}),
                  },
                  h,
                );
                return index === 0 && hidden
                  ? [
                      row,
                      h.li(
                        [h.Key("thread-middle")],
                        [
                          marker(
                            {
                              label: `Show ${hidden.count} hidden ${hidden.count === 1 ? "message" : "messages"}`,
                              onClick: hidden.reveal,
                            },
                            h,
                          ),
                        ],
                      ),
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
    ],
  );
  return h.article(
    [
      h.Key(key),
      h.Class("workspace-detail inbox-reader"),
      h.AriaLabel(label),
      h.Tabindex(-1),
      ...attributes,
    ],
    [content],
  );
};
