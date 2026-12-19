import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { MailboxId } from "@orumai/core/mail-import";
import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { readSessionChange } from "./browser-session-change.ts";
import { workspaceRetryButton } from "./workspace.ts";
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

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const messageRef = { id: MailMessageId, mailboxId: MailboxId };
export const Model = Schema.Struct({
  ...messageRef,
  epoch: Schema.NullOr(Schema.String),
  request: Schema.NullOr(Schema.String),
  entry: Schema.NullOr(MailEntry),
});
export type Model = typeof Model.Type;

export const Message = MessageSchema.TaggedEnum({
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
    : matchMessage<Update.Return<Model, Message>>()(message, {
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
) => ({
  title: model.entry ? model.entry.subject || "(No subject)" : "Mail",
  detail: mailReader(
    {
      key: `${model.mailboxId}/${model.id}`,
      label: "Mail details",
      messages: model.entry ? [messageFromEntry(model.entry)] : [],
      before: model.entry
        ? [
            h.div
              .class("inbox-conversation-heading")
              .children([
                h.a
                  .attr(
                    "href",
                    mailboxUrl(mailMessageLink(model.id), model.mailboxId),
                  )
                  .children(["Open in Mail"]),
              ]),
          ]
        : [],
      active: { id: model.id, content: content(model, toParent, h) },
      sender: ({ people }, address) => {
        const sender = people?.sender ?? { address, name: "" };
        return {
          name: sender.name,
          picture: h.span
            .class("inbox-profile-avatar")
            .attr("title", address)
            .children([mailAvatar(h, undefined, sender)]),
        };
      },
    },
    h,
  ),
});
