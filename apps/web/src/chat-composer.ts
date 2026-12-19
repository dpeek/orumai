import { inputGroupControlClassName, IconTooltip } from "@orumai/ui/effect";
import { alert, button, buttonClassName, outlineIcon } from "@orumai/ui/effect";
import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { ChatStep } from "./chat.ts";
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
});
type Model = typeof Model.Type;

export const initial: Model = {
  draft: "",
  draftId: null,
  draftImages: [],
  imageValidation: null,
  status: "editing",
  error: null,
};

export const isSending = (model: Model) => model.status !== "editing";

export const Message = UiSchema.TaggedEnum({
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
  Submitted: {},
  RequestedStop: {},
  ReportedFeedback: { error: Schema.NullOr(Schema.String) },
  Sent: {
    id: ChatSelection,
    request: Schema.String,
    result: Schema.Union([
      Schema.Literals([
        "sent",
        "denied",
        "failed",
        "busy",
        "uploadFailed",
        "expired",
      ]),
      FirstDirectMessageResult,
    ]),
  },
});
type Message = typeof Message.Type;

export const OutMessage = UiSchema.TaggedEnum({
  MessageSent: {},
  FirstDirectMessageSent: { id: ChatConversationId },
  StopRequested: {},
  RefreshRequested: {},
  ConversationUnavailable: {},
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

export type Context = {
  id: typeof ChatSelection.Type;
  ready: boolean;
  recipient: typeof ChatDirectRecipient.Type | null;
  projectBusy: boolean;
};

const SendArgs = Schema.Struct({
  id: ChatSelection,
  recipient: Schema.NullOr(ChatDirectRecipient),
  request: Schema.String,
  body: Schema.String,
  images: DraftImages,
});

const sendMessage = ({
  id,
  recipient,
  request,
  body,
  images,
}: typeof SendArgs.Type) =>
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
        return Message.Sent({
          id,
          request,
          result: uploaded?.status === 401 ? "expired" : "uploadFailed",
        });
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
        : response.status === 401
          ? "expired"
          : response.status === 404
            ? "denied"
            : "failed";
    return Message.Sent({ id, request, result });
  }).pipe(
    Effect.orElseSucceed(() => Message.Sent({ id, request, result: "failed" })),
  );

const Send = Command.make(
  "SendChatMessage",
  { args: SendArgs.fields },
  sendMessage,
);

const ValidateArgs = Schema.Struct({
  request: ItemId,
  files: Schema.Array(Schema.instanceOf(File)),
});
const validateImages = ({ request, files }: typeof ValidateArgs.Type) =>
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
  });

const ValidateImages = Command.make(
  "ValidateChatImages",
  { args: ValidateArgs.fields },
  validateImages,
);

const previewImage = Mount.make(
  "PreviewChatImage",
  { args: { image: DraftImage } },
  (element: HTMLImageElement, { image }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const url = URL.createObjectURL(
          image.file.slice(0, image.file.size, image.mediaType),
        );
        element.src = url;
        return url;
      }),
      (url) => Effect.sync(() => URL.revokeObjectURL(url)),
    ).pipe(Effect.as(Component.noop)),
);

export const update = (
  model: Model,
  message: Message,
  { id, ready, recipient, projectBusy }: Context,
): ChatStep<Model, Message, OutMessage> =>
  Message.match(message, {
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
        commands: [ValidateImages.make({ request, files })],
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
              draftImages: model.draftImages.filter((image) => image.id !== id),
              draftId: null,
              error: null,
            },
          },
    RequestedStop: () => ({ model, event: OutMessage.StopRequested() }),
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
        model: {
          ...model,
          draftId: request,
          status: "sending" as const,
          error: null,
        },
        commands: [
          Send.make({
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
      if (result === "expired")
        return { model: initial, event: OutMessage.SessionExpired() };
      if (typeof result === "object")
        return {
          model: { ...model, status: "navigating" as const },
          event: OutMessage.FirstDirectMessageSent({ id: result.id }),
        };
      if (result === "sent")
        return {
          model: initial,
          event: OutMessage.MessageSent(),
        };

      const next: Model = { ...model, status: "editing" };
      if (result === "denied" && !Schema.is(ProjectChatId)(id))
        return id === newChatDirectMessage
          ? { model: { ...next, error: "This account is unavailable." } }
          : {
              model: initial,
              event: OutMessage.ConversationUnavailable(),
            };
      if (result === "busy")
        return {
          model: {
            ...next,
            error: "Resolve the current reply before sending another message.",
          },
          event: OutMessage.RefreshRequested(),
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
  });

export const view = <Parent>(
  model: Model,
  {
    id,
    projectBusy,
    canStop,
  }: { id: string; projectBusy: boolean; canStop: boolean },
  h: Html.H<Parent>,
  emit: (message: Message) => Parent,
) => {
  const projectId = Schema.is(ProjectChatId)(id) ? id : null;
  const locked = isSending(model) || projectBusy;
  const showStop = canStop && !model.draft && !model.draftImages.length;
  const sendDisabled =
    locked ||
    !!model.imageValidation ||
    (!model.draft.trim() && !model.draftImages.length);
  const pick = (files: readonly File[]) =>
    projectId && files.length && !locked
      ? emit(Message.PickedImages({ id: projectId, files }))
      : undefined;
  return h.form
    .class("chat-composer")
    .on("submit", emit(Message.Submitted()), { preventDefault: "always" })
    .children(
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      model.draftImages.length > 0 &&
        h.ul
          .class("chat-draft-images")
          .attr("aria-label", "Draft screenshots")
          .children(
            model.draftImages.map((image) =>
              h.li.key(image.id).children(
                h.img.attr("alt", image.name).onMount(previewImage({ image })),
                button(h, {
                  variant: "outline",
                  size: "icon-sm",
                  props: { disabled: isSending(model) },
                  onPress: emit(Message.RemovedImage({ id: image.id })),
                })
                  .attr("aria-label", `Remove ${image.name}`)
                  .children(outlineIcon(h, ["m6 6 12 12M18 6 6 18"])),
              ),
            ),
          ),
      h.div.class("chat-composer-input").children(
        h.textarea
          .class(inputGroupControlClassName(true))
          .attrs({
            "data-slot": "textarea",
            "aria-label": "Message",
            "aria-description": canStop
              ? "Escape to stop the reply. Shift+Enter for a new line."
              : "Enter to send. Shift+Enter for a new line.",
            enterkeyhint: "send",
            rows: String(model.draft.split("\n", 6).length),
            maxlength: String(chatMessageLimit),
            readonly: isSending(model) ? "" : undefined,
          })
          .value(model.draft)
          .on("input", ({ value }) => emit(Message.EditedDraft({ value })))
          .on("paste", ({ files }) => pick(files))
          .on(
            "keydown",
            ({ key, shift, ctrl, alt, meta, composing }) =>
              key === "Enter" && !shift && !ctrl && !alt && !meta && !composing
                ? emit(Message.Submitted())
                : undefined,
            { preventDefault: true },
          ),
        projectId &&
          h.label
            .class(
              `chat-image-picker ${buttonClassName({ variant: "ghost", size: "icon-sm" })}`,
            )
            .attr("title", "Attach screenshots")
            .children(
              outlineIcon(h, [
                "m21.44 11.05-9.2 9.19a6 6 0 0 1-8.49-8.49l10.61-10.6a4 4 0 0 1 5.66 5.65L9.41 17.41a2 2 0 0 1-2.83-2.83l9.2-9.19",
              ]),
              h.input
                .attrs({
                  type: "file",
                  "aria-label": "Attach screenshots",
                  accept: ImageMediaType.literals.join(","),
                  multiple: "",
                })
                .disabled(locked || !!model.imageValidation)
                .value("")
                .on("change", ({ files }) => pick(files)),
            ),
        showStop
          ? button(h, {
              size: "icon-sm",
              onPress: emit(Message.RequestedStop()),
            })
              .attrs({
                "aria-label": "Stop",
                title: "Stop (Esc)",
                "aria-keyshortcuts": "Escape",
              })
              .children(
                outlineIcon(h, [
                  "M8 5h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z",
                ]),
              )
          : IconTooltip(h, {
              key: "send-message",
              props: {
                tooltip: {
                  label: "Send message",
                  ariaLabel: isSending(model) ? "Sending…" : "Send message",
                  iconPaths: ["M12 19V5m-7 7 7-7 7 7"],
                  spinning: isSending(model),
                  shortcut: { keys: "Enter", keycaps: ["↵"] },
                  side: "top",
                  align: "end",
                  trigger: {
                    _tag: "Button",
                    className: buttonClassName({ size: "icon-sm" }),
                    type: "submit",
                    disabled: sendDisabled,
                  },
                },
              },
            }),
      ),
    );
};
