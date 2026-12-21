import { mailboxUrl } from "./mail-settings-contract.ts";
import { Effect, Schema } from "effect";
import { MailboxId } from "@orumai/core/mail-import";
import { UiSchema } from "effect/ui";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { EditorBody } from "./mail-format.ts";
import {
  InboxDraft,
  InboxSenders,
  MailMessageId,
  type MailEntry,
  inboxComposeLimits,
  replySubject,
  InboxAttachment,
  inboxAttachmentApi,
  OutgoingAttachments,
  outgoingAttachmentLimit,
  attachmentBytes,
  inboxSendPath,
  inboxSendersPath,
  SenderUnavailable,
} from "./inbox-contract.ts";
import { normalizePersonEmail } from "./people-contract.ts";
import { sendInboxRequest, SentConfirmation } from "./inbox-send.ts";

export type Action = "reply" | "reply-all" | "forward";

const ReplyDraft = Schema.Struct({
  ...InboxDraft.fields,
  to: Schema.String,
  text: Schema.String,
  originalId: MailMessageId,
  mode: Schema.optionalKey(Schema.Literals(["reply", "reply-all", "forward"])),
  forwarded: Schema.optionalKey(Schema.Array(InboxAttachment)),
  threaded: Schema.Boolean,
  mailboxId: Schema.optionalKey(MailboxId),
  searchAnchor: Schema.optionalKey(MailMessageId),
  chooseSender: Schema.optionalKey(Schema.Boolean),
});

export const dialogId = "inbox-compose";
export const fileInputId = "mail-files";
const attachmentLimitError =
  "Attachments must total at most 10 MB and 20 files.";
const Header = Schema.Literals(["to", "cc", "subject"]);
const Headers = Schema.Record(Header, Schema.String);

export const Model = Schema.Struct({
  open: Schema.Boolean,
  triggerId: Schema.optionalKey(Schema.String),
  mailboxId: Schema.NullOr(Schema.String),
  from: Schema.NullOr(Schema.String),
  senders: Schema.NullOr(InboxSenders.fields.senders),
  loadingSenders: Schema.NullOr(Schema.String),
  headers: Headers,
  body: EditorBody,
  attachments: OutgoingAttachments,
  loadingFiles: Schema.NullOr(Schema.String),
  fileError: Schema.NullOr(Schema.String),
  reply: Schema.NullOr(ReplyDraft),
  request: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const initial: Model = {
  open: false,
  mailboxId: null,
  from: null,
  senders: null,
  loadingSenders: null,
  headers: { to: "", cc: "", subject: "" },
  body: { text: "" },
  attachments: [],
  loadingFiles: null,
  fileError: null,
  reply: null,
  request: null,
  error: null,
};

export const Message = UiSchema.TaggedEnum({
  Opened: {
    mailboxId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    triggerId: Schema.optionalKey(Schema.String),
  },
  OpenedReply: {
    from: Schema.NullOr(Schema.String),
    reply: ReplyDraft,
    triggerId: Schema.optionalKey(Schema.String),
  },
  ChangedSender: { from: Schema.String },
  RequestedSenders: {},
  RefreshedSenders: InboxSenders.fields,
  LoadedSenders: { request: Schema.String, ...InboxSenders.fields },
  FailedSenders: { request: Schema.String },
  Dismissed: {},
  Submitted: {},
  EditedHeader: { field: Header, value: Schema.String },
  EditedBody: { body: EditorBody },
  PickedFiles: {},
  LoadedFiles: {
    request: Schema.String,
    files: OutgoingAttachments,
    error: Schema.NullOr(Schema.String),
  },
  RemovedFile: { index: Schema.Number },
  RemovedForwarded: { part: Schema.Number },
  Sent: { request: Schema.String, ...SentConfirmation },
  Failed: { request: Schema.String, error: Schema.String },
  SendFailed: { request: Schema.String, error: Schema.String },
  SenderUnavailable: { request: Schema.String, ...SenderUnavailable.fields },
  SessionExpired: { request: Schema.String },
});
type Message = typeof Message.Type;

const loadSenders = Command.define("LoadComposeSenders", {
  args: { request: Schema.String, mailboxId: Schema.NullOr(Schema.String) },
  messages: [
    Message.cases.LoadedSenders,
    Message.cases.FailedSenders,
    Message.cases.SessionExpired,
  ],
  execute: ({ request, mailboxId }) =>
    Effect.promise(async (signal) => {
      try {
        const response = await fetch(mailboxUrl(inboxSendersPath, mailboxId), {
          signal,
        });
        if (response.status === 401) return Message.SessionExpired({ request });
        if (response.ok)
          return Message.LoadedSenders({
            request,
            ...Schema.decodeUnknownSync(InboxSenders)(await response.json()),
          });
      } catch {
        return Message.FailedSenders({ request });
      }
      return Message.FailedSenders({ request });
    }),
});

const requestSenders = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, loadingSenders: request },
    commands: [loadSenders({ request, mailboxId: model.mailboxId })],
  };
};

export const replySenders = (
  senderIdentities: typeof InboxSenders.Type.senderIdentities,
  mailboxId: string,
) =>
  senderIdentities
    ?.filter((sender) => sender.mailboxId === mailboxId)
    .map(({ address }) => address) ?? [];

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

export const messageAuthoring = (
  entry: typeof MailEntry.Type,
  mailboxId: string,
  readOnly: boolean,
  identities: typeof InboxSenders.Type.senderIdentities,
) => {
  const senders = replySenders(identities, mailboxId);
  const reply = "receivedAt" in entry ? entry.reply : undefined;
  return {
    canReply: Boolean(reply && senders.length),
    canForward: !readOnly && senders.length > 0,
  };
};

export const openMessage = (
  action: Action,
  entry: typeof MailEntry.Type,
  {
    mailboxId,
    triggerId,
    readOnly,
    searchAnchor,
  }: {
    mailboxId: string;
    triggerId: string;
    readOnly: boolean;
    searchAnchor?: string;
  },
) => {
  const original = {
    originalId: entry.id,
    mode: action,
    mailboxId,
    ...(searchAnchor && { searchAnchor }),
  };
  if (action === "forward") {
    const subject = /^fwd?:/iu.test(entry.subject)
      ? entry.subject
      : `Fwd: ${entry.subject}`;
    return Message.OpenedReply({
      from: null,
      triggerId,
      reply: {
        ...original,
        threaded: false,
        to: "",
        subject: subject
          .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
          .slice(0, inboxComposeLimits.subject)
          .replace(/[\uD800-\uDBFF]$/u, ""),
        text: `\n\n---------- Forwarded message ----------\nFrom: ${entry.from}\nTo: ${entry.to}\nSubject: ${entry.subject}\nDate: ${new Date("receivedAt" in entry ? entry.receivedAt : entry.sentAt).toISOString()}${quoteMessage(entry)}`,
        forwarded: entry.attachments ?? [],
      },
    });
  }
  if (!("receivedAt" in entry) || !entry.reply) return null;
  const { reply } = entry;
  return Message.OpenedReply({
    from: normalizePersonEmail(reply.deliveryAddress ?? "") || null,
    triggerId,
    reply: {
      ...original,
      threaded: reply.threaded,
      ...(readOnly && { chooseSender: true }),
      subject: replySubject(entry.subject),
      text: quoteMessage(entry),
      ...(action === "reply-all"
        ? {
            to: reply.allTo || reply.cc || "",
            cc: reply.allTo ? (reply.cc ?? "") : "",
          }
        : { to: reply.to }),
    },
  });
};

const withSenders = (model: Model, capabilities: typeof InboxSenders.Type) => {
  const mailboxId = model.reply?.mailboxId;
  const senders = mailboxId
    ? replySenders(capabilities.senderIdentities, mailboxId)
    : capabilities.senders;
  const from =
    model.from ?? (model.reply?.chooseSender ? null : (senders[0] ?? null));
  return {
    ...model,
    from,
    senders,
    loadingSenders: null,
    error:
      from && senders.includes(from) && !model.senders?.includes(from)
        ? null
        : model.error,
  };
};

const openDraft = (
  model: Model,
  from: string | null = null,
  reply: Model["reply"] = null,
  mailboxId: string | null = null,
  triggerId?: string,
) => {
  if (model.open) return { model };
  return requestSenders({
    ...initial,
    open: true,
    ...(triggerId ? { triggerId } : {}),
    mailboxId,
    from,
    reply,
    headers: {
      to: reply?.to ?? "",
      cc: reply?.cc ?? "",
      subject: reply?.subject ?? "",
    },
    body: { text: reply?.text ?? "" },
  });
};

const closeDraft = ({ triggerId }: Model) => ({
  model: { ...initial, ...(triggerId ? { triggerId } : {}) },
});

const withinAttachmentLimits = (
  files: typeof OutgoingAttachments.Type,
  forwarded: readonly (typeof InboxAttachment.Type)[] = [],
) =>
  files.length + forwarded.length <= 20 &&
  files.reduce((sum, file) => sum + attachmentBytes(file.content), 0) +
    forwarded.reduce((sum, file) => sum + file.size, 0) <=
    outgoingAttachmentLimit;

const ReadFiles = Command.define("ReadMailFiles", {
  args: { request: Schema.String },
  messages: [Message.cases.LoadedFiles],
  execute: ({ request }) =>
    Effect.promise(async () => {
      try {
        const input = document.getElementById(fileInputId);
        const files =
          input instanceof HTMLInputElement
            ? Array.from(input.files ?? [])
            : [];
        if (input instanceof HTMLInputElement) input.value = "";
        if (
          files.length > 20 ||
          files.reduce((size, file) => size + file.size, 0) >
            outgoingAttachmentLimit
        )
          throw new Error("Choose up to 20 files, totaling at most 10 MB.");
        const encoded = await Promise.all(
          files.map(async (file) => ({
            filename: file.name,
            type: file.type || "application/octet-stream",
            content: new Uint8Array(await file.arrayBuffer()).toBase64(),
          })),
        );
        if (!Schema.is(OutgoingAttachments)(encoded))
          throw new Error(
            "One of these files has an unsupported filename or type.",
          );
        return Message.LoadedFiles({ request, files: encoded, error: null });
      } catch (error) {
        return Message.LoadedFiles({
          request,
          files: [],
          error:
            error instanceof Error
              ? error.message
              : "Could not read attachments.",
        });
      }
    }),
});

const Send = Command.define("SendInboxEmail", {
  args: {
    request: Schema.String,
    mailboxId: Schema.NullOr(Schema.String),
    from: Schema.String,
    reply: Schema.NullOr(ReplyDraft),
    headers: Headers,
    body: EditorBody,
    attachments: OutgoingAttachments,
  },
  messages: [
    Message.cases.Sent,
    Message.cases.Failed,
    Message.cases.SendFailed,
    Message.cases.SenderUnavailable,
    Message.cases.SessionExpired,
  ],
  execute: ({ request, mailboxId, from, reply, headers, body, attachments }) =>
    Effect.promise(async (signal) => {
      const files = [...attachments];
      if (!withinAttachmentLimits(files, reply?.forwarded))
        return Message.Failed({
          request,
          error: attachmentLimitError,
        });
      try {
        for (const file of reply?.forwarded ?? []) {
          const response = await fetch(
            mailboxUrl(
              inboxAttachmentApi(reply!.originalId, file.part),
              mailboxId,
            ),
            { signal },
          );
          if (response.status === 401)
            return Message.SessionExpired({ request });
          if (!response.ok)
            throw new Error(
              "Could not load an original attachment. Remove it or try again.",
            );
          files.push({
            filename: file.name,
            type: file.mediaType,
            content: new Uint8Array(await response.arrayBuffer()).toBase64(),
          });
        }
      } catch {
        return Message.Failed({
          request,
          error:
            "Could not load an original attachment. Remove it or try again.",
        });
      }
      if (!Schema.is(OutgoingAttachments)(files))
        return Message.Failed({
          request,
          error: attachmentLimitError,
        });
      const draft = Schema.decodeUnknownOption(InboxDraft)({
        ...headers,
        ...body,
        attachments: files,
      });
      if (draft._tag === "None") {
        return Message.Failed({
          request,
          error: "Enter valid recipients, a subject, and a message.",
        });
      }
      const result = await sendInboxRequest(
        inboxSendPath,
        {
          ...draft.value,
          from,
          ...(reply?.mailboxId ? { sourceId: reply.originalId } : {}),
          ...(reply && reply.mode !== "forward"
            ? { replyToId: reply.originalId }
            : {}),
        },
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
          return reply
            ? Message.Failed({ request, error: result.error })
            : Message.SendFailed({ request, error: result.error });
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
    Opened: ({ mailboxId, triggerId }) =>
      openDraft(model, null, null, mailboxId, triggerId),
    OpenedReply: ({ from, reply, triggerId }) =>
      openDraft(model, from, reply, reply.mailboxId, triggerId),
    ChangedSender: ({ from }) => ({
      model:
        !model.request && (!from || model.senders?.includes(from))
          ? { ...model, from: from || null, error: null }
          : model,
    }),
    RequestedSenders: () => requestSenders(model),
    RefreshedSenders: (capabilities) => ({
      model: withSenders(model, capabilities),
    }),
    LoadedSenders: ({ request, ...capabilities }) => ({
      model:
        request === model.loadingSenders
          ? withSenders(model, capabilities)
          : model,
    }),
    FailedSenders: ({ request }) => ({
      model:
        request === model.loadingSenders
          ? { ...model, senders: null, loadingSenders: null }
          : model,
    }),
    Dismissed: () => (model.request ? { model } : closeDraft(model)),
    PickedFiles: () => {
      if (!model.open || model.request || model.loadingFiles) return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, loadingFiles: request, fileError: null },
        commands: [ReadFiles({ request })],
      };
    },
    LoadedFiles: ({ request, files, error }) => {
      if (model.loadingFiles !== request) return { model };
      const attachments = [...model.attachments, ...files];
      const valid =
        !error && withinAttachmentLimits(attachments, model.reply?.forwarded);
      return {
        model: {
          ...model,
          loadingFiles: null,
          attachments: valid ? attachments : model.attachments,
          fileError: error ?? (valid ? null : attachmentLimitError),
        },
      };
    },
    RemovedFile: ({ index }) => ({
      model:
        model.request || model.loadingFiles
          ? model
          : {
              ...model,
              attachments: model.attachments.filter((_, i) => i !== index),
              fileError: null,
            },
    }),
    RemovedForwarded: ({ part }) => ({
      model:
        model.request || model.loadingFiles || !model.reply
          ? model
          : {
              ...model,
              fileError: null,
              reply: {
                ...model.reply,
                forwarded: model.reply.forwarded?.filter(
                  (file) => file.part !== part,
                ),
              },
            },
    }),
    EditedHeader: ({ field, value }) => ({
      model: model.request
        ? model
        : { ...model, headers: { ...model.headers, [field]: value } },
    }),
    EditedBody: ({ body }) => ({
      model: model.request ? model : { ...model, body, error: null },
    }),
    Submitted: () => {
      const { from } = model;
      if (
        !model.open ||
        !from ||
        !model.senders?.includes(from) ||
        model.loadingSenders ||
        model.request ||
        model.loadingFiles
      )
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request, error: null },
        commands: [
          Send({
            request,
            mailboxId: model.mailboxId,
            from,
            reply: model.reply,
            headers: model.headers,
            body: model.body,
            attachments: model.attachments,
          }),
        ],
      };
    },
    Sent: ({ request }) =>
      model.request === request ? closeDraft(model) : { model },
    Failed: ({ request, error }) => ({
      model:
        model.request === request ? { ...model, request: null, error } : model,
    }),
    SendFailed: ({ request }) => ({
      model:
        model.request === request
          ? { ...model, request: null, error: null }
          : model,
    }),
    SenderUnavailable: ({ request, error, ...capabilities }) => ({
      model:
        model.request === request
          ? { ...withSenders(model, capabilities), request: null, error }
          : model,
    }),
    SessionExpired: () => ({ model }),
  });
