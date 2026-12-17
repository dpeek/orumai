import { MailboxId } from "@orumai/core/mail-import";
import { button } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Update } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { readSessionChange } from "./browser-session-change.ts";
import {
  MailEntry,
  MailMessageId,
  SentMessageId,
  mailMessageApi,
  mailMessageLink,
} from "./inbox-contract.ts";
import { mailReader, messageBody, messageFromEntry } from "./inbox-reader.ts";
import { mailAvatar } from "./mail-avatar.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";

const messageRef = { id: MailMessageId, mailboxId: MailboxId };
export const Model = Schema.Struct({
  ...messageRef,
  epoch: Schema.NullOr(Schema.String),
  request: Schema.NullOr(Schema.String),
  entry: Schema.NullOr(MailEntry),
});
export type Model = typeof Model.Type;

export const Message = defineMessageUnion({
  Completed: { request: Schema.String, entry: Schema.NullOr(MailEntry) },
  SessionExpired: { request: Schema.String },
  Retry: {},
  AvatarMounted: {},
});
export type Message = typeof Message.Type;

const Load = Command.define("LoadSearchMailDetail", {
  args: { ...messageRef, epoch: Model.fields.epoch, request: Schema.String },
  messages: [Message.Completed, Message.SessionExpired],
  execute: ({ id, mailboxId, epoch, request }) =>
    Effect.tryPromise(async (signal) => {
      const failed = Message.Completed({ request, entry: null });
      const unavailable = () =>
        epoch !== readSessionChange() ||
        (typeof navigator !== "undefined" && navigator.onLine === false);
      if (unavailable()) return failed;
      const folder = Schema.is(SentMessageId)(id) ? "sent" : "inbox";
      const response = await fetch(
        mailboxUrl(mailMessageApi(folder, id), mailboxId),
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        },
      );
      if (unavailable()) return failed;
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return failed;
      const entry = Schema.decodeUnknownSync(MailEntry)(await response.json());
      if (
        unavailable() ||
        entry.id !== id ||
        ("mailboxId" in entry &&
          entry.mailboxId !== undefined &&
          entry.mailboxId !== mailboxId)
      )
        return failed;
      return Message.Completed({ request, entry });
    }).pipe(
      Effect.orElseSucceed(() => Message.Completed({ request, entry: null })),
    ),
});

export const open = (
  { id, mailboxId }: Pick<Model, "id" | "mailboxId">,
  allowed = true,
): Update.Return<Model, Message> => {
  const args = {
    id,
    mailboxId,
    epoch: readSessionChange(),
    request: crypto.randomUUID(),
  };
  return allowed
    ? { model: { ...args, entry: null }, commands: [Load(args)] }
    : { model: { ...args, request: null, entry: null } };
};

export const unavailable = (model: Model): Model => ({
  ...model,
  request: null,
  entry: null,
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  model.epoch !== readSessionChange()
    ? { model: unavailable(model) }
    : Message.match<Update.Return<Model, Message>>(message, {
        Completed: ({ request, entry }) =>
          request === model.request
            ? { model: { ...model, request: null, entry } }
            : { model },
        SessionExpired: () => ({ model }),
        AvatarMounted: () => ({ model }),
        Retry: () => (model.request || model.entry ? { model } : open(model)),
      });

const content = <ParentMessage>(
  { request, entry }: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) => {
  if (entry)
    return [
      h.p([h.Class("inbox-preview")], [`To ${entry.to}`]),
      ...messageBody(entry, h),
    ];
  if (request) return [h.p([h.Role("status")], ["Opening message…"])];
  return [
    h.p([h.Role("alert")], ["This message is unavailable."]),
    h.div(
      [],
      [
        button(
          {
            variant: "outline",
            size: "sm",
            children: ["Try again"],
            onClick: toParent(Message.Retry()),
          },
          h,
        ),
      ],
    ),
  ];
};

export const pane = <ParentMessage>(
  model: Model,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  related?: Html,
) => ({
  title: model.entry ? model.entry.subject || "(No subject)" : "Mail",
  detail: mailReader(
    {
      key: `${model.mailboxId}/${model.id}`,
      label: "Mail details",
      messages: model.entry ? [messageFromEntry(model.entry)] : [],
      before: model.entry
        ? [
            h.div(
              [h.Class("inbox-conversation-heading")],
              [
                h.a(
                  [
                    h.Href(
                      mailboxUrl(mailMessageLink(model.id), model.mailboxId),
                    ),
                  ],
                  ["Open in Mail"],
                ),
              ],
            ),
          ]
        : [],
      ...(related ? { related } : {}),
      active: { id: model.id, content: content(model, toParent, h) },
      sender: ({ people }, address) => {
        const sender = people?.sender ?? { address, name: "" };
        return {
          name: sender.name,
          picture: h.span(
            [h.Class("inbox-profile-avatar"), h.Title(address)],
            [
              mailAvatar(
                h,
                undefined,
                sender,
                toParent(Message.AvatarMounted()),
              ),
            ],
          ),
        };
      },
    },
    h,
  ),
});
