import { mailboxUrl } from "./mail-settings-contract.ts";
import {
  alert,
  button,
  Dialog,
  field,
  fieldClassNames,
  fileInput,
  input,
  nativeSelect,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { MailboxId } from "@orumai/core/mail-import";
import { Command, Submodel, Update } from "foldkit";
import type { ChildAttribute, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { EditorBody, mailEditor } from "./mail-editor-contract.ts";
import {
  inboxComposeLimits,
  InboxDraft,
  InboxSenders,
  MailMessageId,
  InboxAttachment,
  inboxAttachmentApi,
  OutgoingAttachments,
  outgoingAttachmentLimit,
  attachmentBytes,
  inboxSendPath,
  inboxSendersPath,
  SenderUnavailable,
} from "./inbox-contract.ts";
import {
  senderOptions,
  sendInboxRequest,
  SentConfirmation,
} from "./inbox-send.ts";

const ReplyDraft = Schema.Struct({
  ...InboxDraft.fields,
  to: Schema.String,
  text: Schema.String,
  originalId: MailMessageId,
  mode: Schema.optionalKey(Schema.Literals(["reply", "reply-all", "forward"])),
  forwarded: Schema.optionalKey(Schema.Array(InboxAttachment)),
  threaded: Schema.Boolean,
  mailboxId: Schema.optionalKey(MailboxId),
});

export const dialogId = "inbox-compose";
const formId = "inbox-compose-form";
const fileInputId = "mail-files";
const attachmentLimitError =
  "Attachments must total at most 10 MB and 20 files.";
const Header = Schema.Literals(["to", "cc", "subject"]);

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  mailboxId: Schema.NullOr(Schema.String),
  from: Schema.NullOr(Schema.String),
  senders: Schema.NullOr(InboxSenders.fields.senders),
  loadingSenders: Schema.NullOr(Schema.String),
  headers: Schema.Record(Header, Schema.String),
  body: EditorBody,
  attachments: OutgoingAttachments,
  loadingFiles: Schema.NullOr(Schema.String),
  fileError: Schema.NullOr(Schema.String),
  reply: Schema.NullOr(ReplyDraft),
  request: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  dialog: Dialog.init({ id: dialogId }),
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

export const Message = defineMessageUnion({
  Opened: { mailboxId: Schema.optionalKey(Schema.NullOr(Schema.String)) },
  OpenedReply: {
    from: Schema.NullOr(Schema.String),
    reply: ReplyDraft,
    scope: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
  ChangedSender: { from: Schema.String },
  RequestedSenders: {},
  RefreshedSenders: InboxSenders.fields,
  LoadedSenders: { request: Schema.String, ...InboxSenders.fields },
  FailedSenders: { request: Schema.String },
  Closed: {},
  GotDialogMessage: { message: Dialog.Message },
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

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const loadSenders = Command.define("LoadComposeSenders", {
  args: { request: Schema.String, mailboxId: Schema.NullOr(Schema.String) },
  messages: [
    Message.LoadedSenders,
    Message.FailedSenders,
    Message.SessionExpired,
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

const withSenders = (model: Model, capabilities: typeof InboxSenders.Type) => {
  const mailboxId = model.reply?.mailboxId;
  const senders = mailboxId
    ? replySenders(capabilities.senderIdentities, mailboxId)
    : capabilities.senders;
  const from = model.from ?? (mailboxId ? null : (senders[0] ?? null));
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
) => {
  if (model.dialog.isOpen) return { model };
  const opened = foldDialog(
    {
      ...initial,
      mailboxId,
      from,
      reply,
      headers: {
        to: reply?.to ?? "",
        cc: reply?.cc ?? "",
        subject: reply?.subject ?? "",
      },
      body: { text: reply?.text ?? "" },
    },
    Dialog.Message.RequestedOpen(),
  );
  const loading = requestSenders(opened.model);
  return {
    model: loading.model,
    commands: [...(opened.commands ?? []), ...(loading.commands ?? [])],
  };
};

const closeDraft = (model: Model) =>
  foldDialog(
    { ...initial, dialog: model.dialog },
    Dialog.Message.RequestedClose(),
  );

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
  messages: [Message.LoadedFiles],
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
    attachments: OutgoingAttachments,
  },
  messages: [
    Message.Sent,
    Message.Failed,
    Message.SendFailed,
    Message.SenderUnavailable,
    Message.SessionExpired,
  ],
  execute: ({ request, mailboxId, from, reply, attachments }) =>
    Effect.promise(async (signal) => {
      const form = document.getElementById(formId);
      const input =
        form instanceof HTMLFormElement
          ? Object.fromEntries(new FormData(form))
          : null;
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
        ...input,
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
          return Message.SendFailed({ request, error: result.error });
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
  Message.match<Update.Return<Model, Message>>(message, {
    Opened: ({ mailboxId }) => openDraft(model, null, null, mailboxId),
    OpenedReply: ({ from, reply, scope }) =>
      openDraft(model, from, reply, scope),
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
    Closed: () => (model.request ? { model } : closeDraft(model)),
    GotDialogMessage: ({ message }) => {
      if (message._tag === "RequestedClose")
        return model.request ? { model } : closeDraft(model);
      const result = foldDialog(model, message);
      return model.dialog.isOpen &&
        !result.model.dialog.isOpen &&
        !model.request
        ? { ...result, model: { ...initial, dialog: result.model.dialog } }
        : result;
    },
    PickedFiles: () => {
      if (model.request || model.loadingFiles) return { model };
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

const composeTitle = (reply: Model["reply"]) => {
  if (reply?.mode === "forward") return "Forward";
  if (reply?.mode === "reply-all") return "Reply all";
  return reply ? "Reply" : "New email";
};

const composeForm = (
  model: Model,
  initialFocus: ReadonlyArray<ChildAttribute>,
  h: HtmlBuilder<Message>,
) => {
  const { reply } = model;
  const pending = model.request !== null;
  const preparing = model.loadingFiles !== null;
  const busy = pending || preparing;
  const senders = model.senders ?? [];
  const senderReady = model.from !== null && senders.includes(model.from);
  const focusMessage = reply !== null && reply.mode !== "forward";
  const editor = mailEditor.withMessage(h);
  const headerField = (name: typeof Header.Type, label: string) => {
    const recipient = name !== "subject";
    return field(
      label,
      input(
        [
          h.Name(name),
          h.Type(recipient ? "email" : "text"),
          ...(recipient ? [h.Multiple(true)] : []),
          h.Maxlength(
            recipient ? inboxComposeLimits.to : inboxComposeLimits.subject,
          ),
          h.Required(name !== "cc"),
          h.Readonly(pending),
          h.Value(model.headers[name]),
          h.OnInput((value) => Message.EditedHeader({ field: name, value })),
          ...(name === "to" && !focusMessage ? initialFocus : []),
        ],
        h,
      ),
      h,
    );
  };
  const removeButton = (name: string, onClick: Message) =>
    button(
      {
        variant: "ghost",
        size: "sm",
        ariaLabel: `Remove ${name}`,
        disabled: busy,
        onClick,
        children: ["Remove"],
      },
      h,
    );
  const attachments = [
    ...model.attachments.map((file, index) =>
      h.li(
        [],
        [
          h.span([], [file.filename]),
          removeButton(file.filename, Message.RemovedFile({ index })),
        ],
      ),
    ),
    ...(reply?.forwarded ?? []).map((file) =>
      h.li(
        [h.Key(`forwarded-${file.part}`)],
        [
          h.span([], [file.name]),
          removeButton(
            file.name,
            Message.RemovedForwarded({ part: file.part }),
          ),
        ],
      ),
    ),
  ];

  return h.div(
    [h.Class("inbox-compose-content")],
    [
      ...(reply && reply.mode !== "forward" && !reply.threaded
        ? [
            h.p(
              [],
              [
                "This email has no usable Message-ID. Mail apps may show the reply separately.",
              ],
            ),
          ]
        : []),
      ...(reply && !reply.text
        ? [h.p([], ["There is no text preview to quote."])]
        : []),
      h.form(
        [
          h.Id(formId),
          h.Class("inbox-compose-form"),
          h.Method("post"),
          h.OnSubmit(Message.Submitted()),
        ],
        [
          nativeSelect(
            {
              label: "From",
              value: senderReady ? model.from! : "",
              options: senderOptions(senders, model.from),
              disabled: pending || senders.length === 0,
              onChange: (from) => Message.ChangedSender({ from }),
            },
            h,
          ),
          model.loadingSenders
            ? h.p([h.Role("status")], ["Loading senders…"])
            : model.senders === null
              ? button(
                  {
                    variant: "outline",
                    onClick: Message.RequestedSenders(),
                    children: ["Could not load senders. Retry"],
                  },
                  h,
                )
              : h.empty,
          headerField("to", "To"),
          headerField("cc", "Cc"),
          headerField("subject", "Subject"),
          h.div(
            [h.DataAttribute("slot", "field"), h.Class(fieldClassNames.root)],
            [
              h.span(
                [
                  h.DataAttribute("slot", "field-label"),
                  h.Class(fieldClassNames.label),
                ],
                ["Message"],
              ),
              editor([
                h.Name("body"),
                ...(focusMessage ? [h.Tabindex(-1), ...initialFocus] : []),
                editor.Label("Message"),
                editor.Value(model.body),
                editor.ReadOnly(pending),
                editor.OnBodyEdited((body) => Message.EditedBody({ body })),
              ]),
            ],
          ),
          fileInput(
            {
              id: fileInputId,
              label: "Attach files (10 MB total)",
              multiple: true,
              disabled: pending,
              pending: preparing,
              error: model.fileError,
              onChange: Message.PickedFiles(),
            },
            h,
          ),
          ...(attachments.length
            ? [h.ul([h.Class("inbox-compose-attachments")], attachments)]
            : []),
          alert(
            {
              message:
                model.error ??
                (model.senders && !senderReady
                  ? senders.length
                    ? model.from
                      ? "Choose another From address."
                      : "Choose a From address."
                    : "No From addresses are available."
                  : null),
              severity: "error",
              announcement: "alert",
            },
            h,
          ),
          Dialog.footer(
            [
              button(
                {
                  variant: "outline",
                  disabled: pending,
                  onClick: Message.Closed(),
                  children: ["Cancel"],
                },
                h,
              ),
              button(
                {
                  type: "submit",
                  disabled:
                    busy || Boolean(model.loadingSenders) || !senderReady,
                  focusableWhenDisabled: true,
                  children: [pending ? "Sending…" : "Send"],
                },
                h,
              ),
            ],
            h,
          ),
        ],
      ),
    ],
  );
};

export const view = Submodel.defineView<Model, Message>((model, h) =>
  Dialog.view(
    {
      model: model.dialog,
      title: composeTitle(model.reply),
      size: "wide",
      pending: model.request !== null,
      showCloseButton: false,
      content: (initialFocus) => composeForm(model, initialFocus, h),
      toParentMessage: toDialogMessage,
    },
    h,
  ),
);
