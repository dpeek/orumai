import {
  Tooltip,
  alert,
  button,
  buttonClassName,
  inputGroupControlClassName,
  kbd,
  outlineIcon,
  spinnerIcon,
} from "@orumai/ui";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Mount, Submodel, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import {
  ChatConversationId,
  ChatDirectRecipient,
  ChatSelection,
  FirstDirectMessageResult,
  chatFirstDirectMessageApi,
  chatMessageLimit,
  chatMessagesApi,
  newChatDirectMessage,
} from "./chat-contract.ts";
import { fileNameHeader } from "./files-contract.ts";
import { ImageMediaType, validateImageUpload } from "./image-upload.ts";
import { ItemId } from "./items-contract.ts";
import {
  ProjectChatId,
  ProjectChatImage,
  projectChatImageLimit,
  projectChatStageImageApi,
} from "./project-chat-contract.ts";

const DraftImage = Schema.Struct({
  ...ProjectChatImage.fields,
  file: Schema.instanceOf(File),
  mediaType: ImageMediaType,
});
const DraftImages = Schema.Array(DraftImage);

export const Model = Schema.Struct({
  draft: Schema.String,
  draftId: Schema.NullOr(Schema.String),
  draftImages: DraftImages,
  imageValidation: Schema.NullOr(ItemId),
  status: Schema.Literals(["editing", "sending", "navigating"]),
  error: Schema.NullOr(Schema.String),
  sendTooltip: Tooltip.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  draft: "",
  draftId: null,
  draftImages: [],
  imageValidation: null,
  status: "editing",
  error: null,
  sendTooltip: Tooltip.init({ id: "chat-send" }),
};

export const isSending = (model: Model) => model.status !== "editing";

export const Message = defineMessageUnion({
  EditedDraft: { value: Schema.String },
  PickedImages: {
    id: ProjectChatId,
    files: Schema.Array(Schema.instanceOf(File)),
  },
  ValidatedImages: {
    request: ItemId,
    images: DraftImages,
    error: Schema.NullOr(Schema.String),
  },
  RemovedImage: { id: ItemId },
  MountedImagePreview: {},
  Submitted: {},
  GotSendTooltipMessage: { message: Tooltip.Message },
  ReportedFeedback: { error: Schema.NullOr(Schema.String) },
  Sent: {
    id: ChatSelection,
    request: Schema.String,
    result: Schema.Union([
      Schema.Literals(["sent", "denied", "failed", "busy", "uploadFailed"]),
      FirstDirectMessageResult,
    ]),
  },
});
type Message = typeof Message.Type;

export const OutMessage = defineMessageUnion({
  MessageSent: {},
  FirstDirectMessageSent: { id: ChatConversationId },
  RefreshRequested: {},
  ConversationUnavailable: {},
});
type OutMessage = typeof OutMessage.Type;

export type Context = {
  id: typeof ChatSelection.Type;
  ready: boolean;
  recipient: typeof ChatDirectRecipient.Type | null;
  projectBusy: boolean;
};

const toSendTooltipMessage = (message: typeof Tooltip.Message.Type) =>
  Message.GotSendTooltipMessage({ message });

const foldSendTooltip = Update.foldChild({
  update: Tooltip.update,
  read: (model: Model) => Option.some(model.sendTooltip),
  write: (model, sendTooltip) => ({ ...model, sendTooltip }),
  toParentMessage: toSendTooltipMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const send = Command.define("SendChatMessage", {
  args: {
    id: ChatSelection,
    recipient: Schema.NullOr(ChatDirectRecipient),
    request: Schema.String,
    body: Schema.String,
    images: DraftImages,
  },
  messages: [Message.Sent],
  execute: ({ id, recipient, request, body, images }) =>
    Effect.tryPromise(async (signal) => {
      if (id === null) return Message.Sent({ id, request, result: "failed" });
      for (const image of images) {
        const uploaded = await fetch(
          projectChatStageImageApi(id, request, image.id),
          {
            method: "PUT",
            headers: {
              [fileNameHeader]: encodeURIComponent(image.name),
              "x-effect-auth-csrf": "1",
            },
            body: image.file,
            signal,
          },
        ).catch(() => null);
        if (!uploaded?.ok)
          return Message.Sent({ id, request, result: "uploadFailed" });
      }
      const first = id === newChatDirectMessage && recipient;
      const response = await fetch(
        first ? chatFirstDirectMessageApi : chatMessagesApi(id),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify({
            requestId: request,
            body,
            ...(images.length ? { imageIds: images.map(({ id }) => id) } : {}),
            ...(first ? { recipientId: first.id, email: first.email } : {}),
          }),
          signal,
        },
      );
      const result = response.ok
        ? first
          ? Schema.decodeUnknownSync(FirstDirectMessageResult)(
              await response.json(),
            )
          : "sent"
        : response.status === 409 && Schema.is(ProjectChatId)(id)
          ? "busy"
          : response.status === 401 || response.status === 404
            ? "denied"
            : "failed";
      return Message.Sent({ id, request, result });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Sent({ id, request, result: "failed" }),
      ),
    ),
});

const validateImages = Command.define("ValidateChatImages", {
  args: { request: ItemId, files: Message.PickedImages.fields.files },
  messages: [Message.ValidatedImages],
  execute: ({ request, files }) =>
    Effect.promise(async () => {
      const results = await Promise.all(
        files.map(async (file) => {
          const result = await validateImageUpload(file);
          return typeof result === "string"
            ? result
            : { id: crypto.randomUUID(), file, ...result };
        }),
      );
      return Message.ValidatedImages({
        request,
        images: results.filter((result) => typeof result !== "string"),
        error: results.find((result) => typeof result === "string") ?? null,
      });
    }),
});

const watchImagePaste = Mount.defineStream("WatchChatImagePaste", {
  args: { id: ProjectChatId },
  messages: [Message.PickedImages],
  execute: ({ element, id }) =>
    Stream.callback<typeof Message.PickedImages.Type>((queue) => {
      if (!(element instanceof HTMLTextAreaElement)) return Effect.void;
      const paste = (event: ClipboardEvent) => {
        if (element.readOnly) return;
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return;
        // Clipboard text can accompany an image and become its caption.
        if (!event.clipboardData?.getData("text/plain")) event.preventDefault();
        Queue.offerUnsafe(queue, Message.PickedImages({ id, files }));
      };
      return Effect.acquireRelease(
        Effect.sync(() => element.addEventListener("paste", paste)),
        () => Effect.sync(() => element.removeEventListener("paste", paste)),
      ).pipe(Effect.andThen(Effect.never));
    }),
});

const previewImage = Mount.define("PreviewChatImage", {
  args: { image: DraftImage },
  messages: [Message.MountedImagePreview],
  execute: ({ element, image }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!(element instanceof HTMLImageElement)) return;
        const url = URL.createObjectURL(
          image.file.slice(0, image.file.size, image.mediaType),
        );
        element.src = url;
        return url;
      }),
      (url) =>
        Effect.sync(() => {
          if (url) URL.revokeObjectURL(url);
        }),
    ).pipe(Effect.as(Message.MountedImagePreview())),
});

export const update = (
  model: Model,
  message: Message,
  { id, ready, recipient, projectBusy }: Context,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      EditedDraft: ({ value }) =>
        isSending(model)
          ? { model }
          : { model: { ...model, draft: value, draftId: null, error: null } },
      PickedImages: ({ id: pickedFor, files }) => {
        if (
          id !== pickedFor ||
          isSending(model) ||
          model.imageValidation ||
          projectBusy ||
          !files.length
        )
          return { model };
        if (model.draftImages.length + files.length > projectChatImageLimit)
          return {
            model: {
              ...model,
              error: `Attach up to ${projectChatImageLimit} screenshots per message.`,
            },
          };
        const request = crypto.randomUUID();
        return {
          model: { ...model, imageValidation: request, error: null },
          commands: [validateImages({ request, files })],
        };
      },
      ValidatedImages: ({ request, images, error }) =>
        model.imageValidation !== request
          ? { model }
          : {
              model: {
                ...model,
                imageValidation: null,
                draftImages: [...model.draftImages, ...images],
                draftId: images.length ? null : model.draftId,
                error,
              },
            },
      RemovedImage: ({ id }) =>
        isSending(model)
          ? { model }
          : {
              model: {
                ...model,
                draftImages: model.draftImages.filter(
                  (image) => image.id !== id,
                ),
                draftId: null,
                error: null,
              },
            },
      MountedImagePreview: () => ({ model }),
      GotSendTooltipMessage: ({ message }) =>
        ready ? foldSendTooltip(model, message) : { model },
      ReportedFeedback: ({ error }) => ({ model: { ...model, error } }),
      Submitted: () => {
        const body = model.draft.trim();
        if (
          !id ||
          !ready ||
          isSending(model) ||
          model.imageValidation ||
          projectBusy ||
          (!body && !model.draftImages.length) ||
          body.length > chatMessageLimit
        )
          return { model };
        const request = model.draftId ?? crypto.randomUUID();
        return {
          model: { ...model, draftId: request, status: "sending", error: null },
          commands: [
            send({
              id,
              recipient,
              request,
              body,
              images: model.draftImages,
            }),
          ],
        };
      },
      Sent: ({ id: sentTo, request, result }) => {
        if (
          sentTo !== id ||
          request !== model.draftId ||
          model.status !== "sending"
        )
          return { model };
        if (typeof result === "object")
          return {
            model: { ...model, status: "navigating" },
            outMessage: OutMessage.FirstDirectMessageSent({ id: result.id }),
          };
        if (result === "sent")
          return {
            model: { ...initial, sendTooltip: model.sendTooltip },
            outMessage: OutMessage.MessageSent(),
          };

        const next: Model = { ...model, status: "editing" };
        if (result === "denied" && !Schema.is(ProjectChatId)(id))
          return id === newChatDirectMessage
            ? { model: { ...next, error: "This account is unavailable." } }
            : {
                model: initial,
                outMessage: OutMessage.ConversationUnavailable(),
              };
        if (result === "busy")
          return {
            model: {
              ...next,
              error:
                "Resolve the current reply before sending another message.",
            },
            outMessage: OutMessage.RefreshRequested(),
          };
        return {
          model: {
            ...next,
            error:
              result === "uploadFailed"
                ? "Could not upload your screenshots. Try sending again."
                : "Could not send your message. Try again.",
          },
        };
      },
    },
  );

type ViewInputs = Pick<Context, "projectBusy"> & {
  id: NonNullable<Context["id"]>;
};

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { id, projectBusy }, h) => {
    const projectId = Schema.is(ProjectChatId)(id) ? id : null;
    const locked = isSending(model) || projectBusy;
    return h.form(
      [h.Key(id), h.Class("chat-composer"), h.OnSubmit(Message.Submitted())],
      [
        alert(
          { message: model.error, severity: "error", announcement: "alert" },
          h,
        ),
        model.draftImages.length
          ? h.ul(
              [h.Class("chat-draft-images"), h.AriaLabel("Draft screenshots")],
              model.draftImages.map((image) =>
                h.li(
                  [h.Key(image.id)],
                  [
                    h.img([
                      h.Alt(image.name),
                      h.OnMount(previewImage({ image })),
                    ]),
                    button(
                      {
                        variant: "outline",
                        size: "icon-sm",
                        disabled: isSending(model),
                        ariaLabel: `Remove ${image.name}`,
                        onClick: Message.RemovedImage({ id: image.id }),
                        children: [outlineIcon(h, ["m6 6 12 12M18 6 6 18"])],
                      },
                      h,
                    ),
                  ],
                ),
              ),
            )
          : h.empty,
        h.div(
          [h.Class("chat-composer-input")],
          [
            h.textarea([
              h.Class(inputGroupControlClassName(true)),
              h.DataAttribute("slot", "textarea"),
              h.AriaLabel("Message"),
              h.AriaDescription("Enter to send. Shift+Enter for a new line."),
              h.EnterKeyHint("send"),
              h.Rows(model.draft.split("\n", 6).length),
              h.Maxlength(chatMessageLimit),
              h.Value(model.draft),
              h.Readonly(locked),
              ...(projectId
                ? [h.OnMount(watchImagePaste({ id: projectId }))]
                : []),
              h.OnInput((value) => Message.EditedDraft({ value })),
              h.OnKeyDownPreventDefault((key, modifiers) =>
                key === "Enter" &&
                !modifiers.shiftKey &&
                !modifiers.ctrlKey &&
                !modifiers.altKey &&
                !modifiers.metaKey
                  ? Option.some(Message.Submitted())
                  : Option.none(),
              ),
            ]),
            projectId
              ? h.label(
                  [
                    h.Class(
                      `chat-image-picker ${buttonClassName({ variant: "ghost", size: "icon-sm" })}`,
                    ),
                    h.Title("Attach screenshots"),
                  ],
                  [
                    outlineIcon(h, [
                      "m21.44 11.05-9.2 9.19a6 6 0 0 1-8.49-8.49l10.61-10.6a4 4 0 0 1 5.66 5.65L9.41 17.41a2 2 0 0 1-2.83-2.83l9.2-9.19",
                    ]),
                    h.input([
                      h.Type("file"),
                      h.AriaLabel("Attach screenshots"),
                      h.Accept(ImageMediaType.literals.join(",")),
                      h.Multiple(true),
                      h.Disabled(locked || !!model.imageValidation),
                      h.OnFileChange((files) =>
                        Message.PickedImages({ id: projectId, files }),
                      ),
                    ]),
                  ],
                )
              : h.empty,
            Tooltip.tooltip(
              {
                model: model.sendTooltip,
                content: ["Send message", kbd("↵", h)],
                placement: "top-end",
                toParentMessage: toSendTooltipMessage,
                renderTrigger: (attributes) => {
                  const disabled =
                    locked ||
                    !!model.imageValidation ||
                    (!model.draft.trim() && !model.draftImages.length);
                  return button(
                    {
                      size: "icon-sm",
                      disabled,
                      focusableWhenDisabled: true,
                      ariaLabel: isSending(model) ? "Sending…" : "Send message",
                      attributes: [
                        ...attributes,
                        h.Type(disabled ? "button" : "submit"),
                        h.AriaKeyshortcuts("Enter"),
                      ],
                      children: [
                        isSending(model)
                          ? spinnerIcon(h, 16)
                          : outlineIcon(h, ["M12 19V5m-7 7 7-7 7 7"]),
                      ],
                    },
                    h,
                  );
                },
              },
              h,
            ),
          ],
        ),
      ],
    );
  },
);
