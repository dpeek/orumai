import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { buttonElement as button, Dialog, outlineIcon } from "@orumai/ui";
import { fileSize, renderPdf } from "./file-display.ts";
import { Effect, Option, Schema } from "effect";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { Mount as ElementMount, type View } from "effect/ui";
import {
  AttachmentPart,
  type InboxAttachment,
  inboxAttachmentPreviewApi,
  inboxAttachmentTextPreviewLimit,
  MailMessageId,
} from "./inbox-contract.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Location = {
  id: MailMessageId,
  part: AttachmentPart,
};

const State = Schema.Struct({
  ...Location,
  request: Schema.String,
  status: Schema.Literals(["loading", "ready", "failed"]),
});
type State = typeof State.Type;

const dialogId = "mail-attachment-preview";
export const Model = Schema.Struct({
  dialog: Dialog.Model,
  preview: Schema.NullOr(State),
});
type Model = typeof Model.Type;

export const initial: Model = {
  dialog: Dialog.init({ id: dialogId }),
  preview: null,
};

export const Message = MessageSchema.TaggedEnum({
  Opened: Location,
  Download: { part: AttachmentPart },
  GotDialogMessage: { message: Dialog.Message },
  Ready: { request: Schema.String },
  Failed: { request: Schema.String },
  SessionExpired: { request: Schema.String },
});
export type Message = typeof Message.Type;

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const update = (model: Model, message: Message) =>
  matchMessage<Update.Return<Model, Message>>()(message, {
    Opened: ({ id, part }) =>
      foldDialog(
        {
          ...model,
          preview: {
            id,
            part,
            request: crypto.randomUUID(),
            status: "loading",
          },
        },
        Dialog.Message.RequestedOpen(),
      ),
    GotDialogMessage: ({ message }) => {
      const result = foldDialog(model, message);
      return !result.model.dialog.isOpen && result.model.preview
        ? { ...result, model: { ...result.model, preview: null } }
        : result;
    },
    Ready: ({ request }) => ({
      model:
        request === model.preview?.request
          ? { ...model, preview: { ...model.preview, status: "ready" } }
          : model,
    }),
    Failed: ({ request }) => ({
      model:
        request === model.preview?.request
          ? { ...model, preview: { ...model.preview, status: "failed" } }
          : model,
    }),
    SessionExpired: () => ({ model }),
    Download: () => ({ model }),
  });

const RenderDocument = ElementMount.make(
  "RenderInboxAttachmentDocument",
  {
    args: {
      ...Location,
      request: Schema.String,
      kind: Schema.Literals(["pdf", "text"]),
      trash: Schema.Boolean,
      mailboxId: Schema.NullOr(Schema.String),
    },
  },
  (element: Element, { id, part, request, kind, trash, mailboxId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        mailboxUrl(inboxAttachmentPreviewApi(id, part, trash), mailboxId),
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.Failed({ request });
      if (kind === "pdf") {
        const canvas = await renderPdf(await response.arrayBuffer());
        if (element.isConnected) element.replaceChildren(canvas);
      } else {
        const text = await response.text();
        const pre = document.createElement("pre");
        pre.textContent = text;
        if (element.isConnected) element.replaceChildren(pre);
      }
      return Message.Ready({ request });
    }).pipe(Effect.catch(() => Effect.succeed(Message.Failed({ request })))),
);

export const downloadIconPaths = ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"];

export const downloadButton = <Message>(
  h: HtmlBuilder<Message>,
  attachment: InboxAttachment,
  busy: boolean,
  onPress: Message,
) => {
  const label = `Download ${attachment.name}`;
  return button(h, {
    variant: "ghost",
    size: "icon-sm",
    props: { disabled: busy },
    onPress,
  })
    .attrs({ "aria-label": label, title: label })
    .children(outlineIcon(h, downloadIconPaths));
};

const previewContent = (
  h: HtmlBuilder<Message>,
  attachment: InboxAttachment,
  preview: State,
  trash: boolean,
  mailboxId: string | null,
) => {
  const { id, part, request, status } = preview;
  const content: Array<View.Content<Message> | string> = [
    ...(status === "loading"
      ? [h.p.attr("role", "status").children(["Loading preview…"])]
      : []),
    ...(status === "failed"
      ? [
          h.p
            .attr("role", "alert")
            .children([
              "Could not preview this attachment. You can download it instead.",
            ]),
        ]
      : attachment.preview === "image"
        ? [
            h.img
              .class("inbox-attachment-image")
              .attr(
                "src",
                mailboxUrl(
                  inboxAttachmentPreviewApi(id, part, trash),
                  mailboxId,
                ),
              )
              .attr("alt", attachment.name)
              .on("load", Message.Ready({ request }))
              .on("error", Message.Failed({ request })),
          ]
        : attachment.preview
          ? [
              h.div
                .class("inbox-attachment-document")
                .onMount(
                  RenderDocument({
                    id,
                    part,
                    request,
                    kind: attachment.preview,
                    trash,
                    mailboxId,
                  }),
                )
                .children([]),
            ]
          : []),
    ...(status === "ready" && attachment.preview === "pdf"
      ? [h.p.class("inbox-attachment-caption").children(["First page preview"])]
      : []),
    ...(status === "ready" &&
    attachment.preview === "text" &&
    attachment.size > inboxAttachmentTextPreviewLimit
      ? [
          h.p
            .class("inbox-attachment-caption")
            .children([
              `Showing the first ${fileSize(inboxAttachmentTextPreviewLimit)}.`,
            ]),
        ]
      : []),
  ];
  return h.div
    .key(request)
    .class("inbox-attachment-preview")
    .children(...content);
};

export const previewView = (
  {
    id,
    attachments,
    state: { dialog, preview },
    trash,
    mailboxId,
    triggerId,
    busy,
    error,
  }: {
    id: string;
    attachments: readonly InboxAttachment[];
    state: Model;
    trash: boolean;
    mailboxId: string | null;
    triggerId: string;
    busy: boolean;
    error: string | null;
  },
  h: HtmlBuilder<Message>,
) => {
  const selected =
    preview?.id === id && attachments.find(({ part }) => part === preview.part);
  return Dialog.view(
    {
      model: dialog,
      size: "extra-wide",
      focusClose: true,
      triggerId,
      title: selected ? selected.name : "",
      headerActions: selected
        ? [
            downloadButton(
              h,
              selected,
              busy,
              Message.Download({ part: selected.part }),
            ),
          ]
        : [],
      content: () =>
        selected && preview
          ? h.div.children(
              error && h.p.attr("role", "alert").children(error),
              previewContent(h, selected, preview, trash, mailboxId),
            )
          : null,
      toParentMessage: toDialogMessage,
    },
    h,
  );
};
