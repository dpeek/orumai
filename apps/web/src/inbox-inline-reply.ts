import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema } from "effect/ui";
import {
  InboxMessageId,
  inboxReplyApi,
  InlineReply,
  MailMessageId,
  SenderUnavailable,
} from "./inbox-contract.ts";
import { sendInboxRequest, SentConfirmation } from "./inbox-send.ts";

export const Model = Schema.Struct({
  anchor: Schema.NullOr(MailMessageId),
  target: Schema.NullOr(MailMessageId),
  from: Schema.NullOr(Schema.String),
  completeThrough: Schema.NullOr(InboxMessageId),
  text: Schema.String,
  html: Schema.optional(Schema.String),
  request: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  anchor: null,
  target: null,
  from: null,
  completeThrough: null,
  text: "",
  request: null,
};

export const Message = UiSchema.TaggedEnum({
  Edited: {
    anchor: MailMessageId,
    latest: MailMessageId,
    latestIncoming: Schema.NullOr(InboxMessageId),
    preferredSender: Schema.NullOr(Schema.String),
    text: Schema.String,
    html: Schema.optionalKey(Schema.String),
  },
  Submitted: {
    anchor: MailMessageId,
    mailboxId: Schema.optionalKey(Schema.String),
  },
  ChangedSender: { from: Schema.String },
  Sent: { request: Schema.String, ...SentConfirmation },
  Failed: { request: Schema.String, error: Schema.String },
  SenderUnavailable: { request: Schema.String, ...SenderUnavailable.fields },
  SessionExpired: { request: Schema.String },
});
type Message = typeof Message.Type;

const Send = Command.define("SendInlineReply", {
  args: {
    request: Schema.String,
    target: MailMessageId,
    reply: InlineReply,
    mailboxId: Schema.NullOr(Schema.String),
  },
  messages: [
    Message.cases.Sent,
    Message.cases.Failed,
    Message.cases.SenderUnavailable,
    Message.cases.SessionExpired,
  ],
  execute: ({ request, target, reply, mailboxId }) =>
    Effect.promise(async (signal) => {
      const result = await sendInboxRequest(
        inboxReplyApi(target),
        reply,
        signal,
        mailboxId,
      );
      switch (result._tag) {
        case "SessionExpired":
          return Message.SessionExpired({ request });
        case "Sent":
          return Message.Sent({
            request,
            saved: result.saved,
            sentId: result.sentId,
            ...(result.sentMailboxId
              ? { sentMailboxId: result.sentMailboxId }
              : {}),
            completion: result.completion,
          });
        case "Failed":
          return Message.Failed({ request, error: result.error });
        case "SenderUnavailable":
          return Message.SenderUnavailable({
            request,
            senders: result.senders,
            error: result.error,
          });
      }
    }),
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    Edited: ({
      anchor,
      latest,
      latestIncoming,
      preferredSender,
      text,
      html,
    }) => {
      const draft = model.anchor === anchor ? model : initial;
      if (draft.request) return { model };
      const target = text.trim() ? (draft.target ?? latest) : null;
      return {
        model: {
          ...draft,
          anchor,
          text,
          html,
          target,
          from: target ? (draft.target ? draft.from : preferredSender) : null,
          completeThrough: target
            ? draft.target
              ? draft.completeThrough
              : latestIncoming
            : null,
        },
      };
    },
    ChangedSender: ({ from }) => ({
      model: model.request ? model : { ...model, from: from || null },
    }),
    Submitted: ({ anchor, mailboxId }) => {
      if (model.anchor !== anchor || model.request || !model.target)
        return { model };
      const reply = Schema.decodeUnknownOption(InlineReply)({
        text: model.text,
        ...(model.from ? { from: model.from } : {}),
        ...(model.html !== undefined ? { html: model.html } : {}),
        ...(model.completeThrough
          ? { completeThrough: model.completeThrough }
          : {}),
      });
      if (reply._tag === "None") return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request },
        commands: [
          Send({
            request,
            target: model.target,
            reply: reply.value,
            mailboxId: mailboxId ?? null,
          }),
        ],
      };
    },
    Sent: ({ request }) => ({
      model: model.request === request ? initial : model,
    }),
    Failed: ({ request }) => ({
      model: model.request === request ? { ...model, request: null } : model,
    }),
    SenderUnavailable: ({ request }) => ({
      model: model.request === request ? { ...model, request: null } : model,
    }),
    SessionExpired: () => ({ model }),
  });
