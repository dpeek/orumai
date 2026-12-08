import {
  DropdownMenu,
  Tooltip,
  alert,
  avatar,
  button,
  buttonClassName,
  chatIconPaths,
  editIconPaths,
  empty,
  hashIconPaths,
  inputGroupControlClassName,
  kbd,
  message,
  navigationLinks,
  orumaiLogo,
  sidebarGroup,
  outlineIcon,
  plusIcon,
  spinnerIcon,
} from "@orumai/ui";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Mount, Navigation, Submodel, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as ChannelEditor from "./chat-channel-editor.ts";
import * as DirectMessageDialog from "./chat-direct-message-dialog.ts";
import {
  ChatChannels,
  ChatConversationId,
  ChatDirectMessages,
  ChatDirectRecipient,
  ChatHistory,
  ChatMessage,
  ChatSelection,
  FirstDirectMessageResult,
  chatAuthorPhotoApi,
  chatChannelsApi,
  chatConversationPath,
  chatDirectMessagesApi,
  chatFirstDirectMessageApi,
  chatMessageLimit,
  chatMessagesApi,
  chatPath,
  newChatDirectMessage,
} from "./chat-contract.ts";
import {
  ProjectChatAction,
  ProjectChatId,
  ProjectChatImage,
  ProjectChatState,
  projectChatActionApi,
  projectChatAssistantId,
  projectChatImageApi,
  projectChatImageLimit,
  projectChatStageImageApi,
} from "./project-chat-contract.ts";
import { fileNameHeader } from "./files-contract.ts";
import { ImageMediaType, validateImageUpload } from "./image-upload.ts";
import { ItemId } from "./items-contract.ts";
import { markdownTemplate } from "./markdown-view.ts";
import { profileInitials } from "./people.ts";
import {
  screenHeader,
  workspaceSidebarHeader,
  type ScreenSwitcherInputs,
} from "./workspace.ts";

const HistoryResult = Schema.Union([ChatHistory, Schema.Literal("denied")]);
const CreateMenuLocation = Schema.Literals(["sidebar", "detail"]);
const createMenu = DropdownMenu.create<"channel" | "direct">();
const DraftImage = Schema.Struct({
  ...ProjectChatImage.fields,
  file: Schema.instanceOf(File),
  mediaType: ImageMediaType,
});
const DraftImages = Schema.Array(DraftImage);

export const Model = Schema.Struct({
  id: ChatSelection,
  channels: Schema.NullOr(ChatChannels),
  directMessages: Schema.NullOr(ChatDirectMessages),
  recipient: Schema.NullOr(ChatDirectRecipient),
  messages: Schema.Array(ChatMessage),
  project: Schema.NullOr(ProjectChatState),
  projectAction: Schema.NullOr(Schema.String),
  ready: Schema.Boolean,
  hasOlder: Schema.Boolean,
  unavailable: Schema.Boolean,
  request: Schema.NullOr(Schema.String),
  queued: Schema.Boolean,
  olderRequest: Schema.NullOr(Schema.String),
  sending: Schema.Boolean,
  draft: Schema.String,
  draftId: Schema.NullOr(Schema.String),
  draftImages: DraftImages,
  imageValidation: Schema.NullOr(ItemId),
  loadError: Schema.NullOr(Schema.String),
  sendError: Schema.NullOr(Schema.String),
  sendTooltip: Tooltip.Model,
  createMenus: Schema.Struct({
    sidebar: DropdownMenu.Model,
    detail: DropdownMenu.Model,
  }),
  channelEditor: ChannelEditor.Model,
  directMessageDialog: DirectMessageDialog.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  id: null,
  channels: null,
  directMessages: null,
  recipient: null,
  messages: [],
  project: null,
  projectAction: null,
  ready: false,
  hasOlder: false,
  unavailable: false,
  request: null,
  queued: false,
  olderRequest: null,
  sending: false,
  draft: "",
  draftId: null,
  draftImages: [],
  imageValidation: null,
  loadError: null,
  sendError: null,
  sendTooltip: Tooltip.init({ id: "chat-send" }),
  createMenus: {
    sidebar: DropdownMenu.init({ id: "chat-create-sidebar" }),
    detail: DropdownMenu.init({ id: "chat-create-detail" }),
  },
  channelEditor: ChannelEditor.initial,
  directMessageDialog: DirectMessageDialog.initial,
};

export const Message = defineMessageUnion({
  Opened: { id: ChatSelection },
  Changed: { id: Schema.NullOr(ChatConversationId) },
  HistoryInvalidated: {},
  Loaded: {
    request: Schema.String,
    channels: ChatChannels,
    directMessages: ChatDirectMessages,
    history: Schema.NullOr(HistoryResult),
  },
  LoadFailed: { request: Schema.String },
  RequestedOlder: {},
  LoadedOlder: { request: Schema.String, history: HistoryResult },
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
  RequestedProjectAction: { action: ProjectChatAction.fields.action },
  FinishedProjectAction: { request: Schema.String, ok: Schema.Boolean },
  GotSendTooltipMessage: { message: Tooltip.Message },
  GotCreateMenuMessage: {
    location: CreateMenuLocation,
    message: DropdownMenu.Message,
  },
  GotChannelEditorMessage: { message: ChannelEditor.Message },
  GotDirectMessageDialogMessage: { message: DirectMessageDialog.Message },
  NavigatedToConversation: {},
  Sent: {
    id: ChatSelection,
    request: Schema.String,
    result: Schema.Union([
      Schema.Literals(["sent", "denied", "failed", "busy", "uploadFailed"]),
      FirstDirectMessageResult,
    ]),
  },
  Scrolled: {},
  MountedAuthorAvatar: {},
});
type Message = typeof Message.Type;

const toSendTooltipMessage = (message: typeof Tooltip.Message.Type) =>
  Message.GotSendTooltipMessage({ message });

const foldSendTooltip = Update.foldChild({
  update: Tooltip.update,
  read: (model: Model) =>
    model.ready ? Option.some(model.sendTooltip) : Option.none(),
  write: (model, sendTooltip) => ({ ...model, sendTooltip }),
  toParentMessage: toSendTooltipMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const getHistory = async (id: string, search: string, signal: AbortSignal) => {
  const response = await fetch(chatMessagesApi(id) + search, { signal });
  if (response.status === 401 || response.status === 404)
    return "denied" as const;
  if (!response.ok) throw new Error("Could not load messages");
  return Schema.decodeUnknownSync(ChatHistory)(await response.json());
};

const load = Command.define("LoadChat", {
  args: {
    request: Schema.String,
    id: Schema.NullOr(ChatConversationId),
    after: Schema.NullOr(Schema.Int),
  },
  messages: [Message.Loaded, Message.LoadFailed],
  execute: ({ request, id, after }) =>
    Effect.tryPromise(async (signal) => {
      const getChannels = async () => {
        const response = await fetch(chatChannelsApi, { signal });
        if (!response.ok) throw new Error("Could not load channels");
        return Schema.decodeUnknownSync(ChatChannels)(await response.json());
      };
      const getMessages = async () => {
        if (id === null) return null;
        if (after === null) return getHistory(id, "", signal);
        const messages: (typeof ChatMessage.Type)[] = [];
        let cursor = after;
        for (;;) {
          const page = await getHistory(id, `?after=${cursor}`, signal);
          if (page === "denied") return page;
          messages.push(...page.messages);
          const last = page.messages.at(-1);
          if (!page.hasMore || !last)
            return { ...page, messages, hasMore: false };
          cursor = last.sequence;
        }
      };
      const getDirectMessages = async () => {
        const response = await fetch(chatDirectMessagesApi, { signal });
        if (!response.ok) throw new Error("Could not load direct messages");
        return Schema.decodeUnknownSync(ChatDirectMessages)(
          await response.json(),
        );
      };
      const [channels, directMessages, history] = await Promise.all([
        getChannels(),
        getDirectMessages(),
        getMessages(),
      ]);
      return Message.Loaded({ request, channels, directMessages, history });
    }).pipe(Effect.orElseSucceed(() => Message.LoadFailed({ request }))),
});

const loadOlder = Command.define("LoadOlderChat", {
  args: { request: Schema.String, id: ChatConversationId, before: Schema.Int },
  messages: [Message.LoadedOlder, Message.LoadFailed],
  execute: ({ request, id, before }) =>
    Effect.tryPromise(async (signal) =>
      Message.LoadedOlder({
        request,
        history: await getHistory(id, `?before=${before}`, signal),
      }),
    ).pipe(Effect.orElseSucceed(() => Message.LoadFailed({ request }))),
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

const runProjectAction = Command.define("RunProjectChatAction", {
  args: { id: ProjectChatId, request: Schema.String, input: ProjectChatAction },
  messages: [Message.FinishedProjectAction],
  execute: ({ id, request, input }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(projectChatActionApi(id), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(input),
        signal,
      });
      return Message.FinishedProjectAction({ request, ok: response.ok });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.FinishedProjectAction({ request, ok: false }),
      ),
    ),
});

const projectBusy = (model: Model) =>
  model.projectAction !== null ||
  model.project?.turn?.status === "queued" ||
  model.project?.turn?.status === "active" ||
  model.project?.turn?.status === "stopping" ||
  model.project?.turn?.status === "interrupted";

const scroll = Command.define("ScrollChatHistory", {
  args: { id: ChatConversationId, previous: Schema.NullOr(Schema.Int) },
  messages: [Message.Scrolled],
  execute: ({ id, previous }) =>
    Effect.promise(
      () =>
        new Promise<ReturnType<typeof Message.Scrolled>>((resolve) => {
          requestAnimationFrame(() => {
            const log = document.getElementById(`chat-history-${id}`);
            const last =
              previous === null
                ? null
                : document.getElementById(`chat-message-${id}-${previous}`);
            if (
              log &&
              (!last ||
                last.getBoundingClientRect().bottom <=
                  log.getBoundingClientRect().bottom + 32)
            )
              log.scrollTop = log.scrollHeight;
            resolve(Message.Scrolled());
          });
        }),
    ),
});

const refresh = (model: Model): Update.Return<Model, Message> => {
  if (model.request) return { model: { ...model, queued: true } };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, queued: false },
    commands: [
      load({
        request,
        id: model.id === newChatDirectMessage ? null : model.id,
        after: model.ready ? (model.messages.at(-1)?.sequence ?? 0) : null,
      }),
    ],
  };
};

const navigateToConversation = Command.define("NavigateToChatConversation", {
  args: { id: ChatSelection, mode: Schema.Literals(["push", "replace"]) },
  messages: [Message.NavigatedToConversation],
  execute: ({ id, mode }) => {
    const navigate =
      mode === "replace" ? Navigation.replaceUrl : Navigation.pushUrl;
    return navigate(id === null ? chatPath : chatConversationPath(id)).pipe(
      Effect.as(Message.NavigatedToConversation()),
    );
  },
});

const openFirstConversation = (model: Model): Update.Return<Model, Message> => {
  const first = model.channels?.[0] ?? model.directMessages?.[0];
  return first
    ? {
        model,
        commands: [navigateToConversation({ id: first.id, mode: "replace" })],
      }
    : { model };
};

const toChannelEditorMessage = (message: typeof ChannelEditor.Message.Type) =>
  Message.GotChannelEditorMessage({ message });
const foldChannelEditor = Update.foldChild({
  update: ChannelEditor.update,
  read: (model: Model) => Option.some(model.channelEditor),
  write: (model, channelEditor) => ({ ...model, channelEditor }),
  toParentMessage: toChannelEditorMessage,
  foldOutMessage: (message) => (model) =>
    message._tag === "Created"
      ? {
          model,
          commands: [navigateToConversation({ id: message.id, mode: "push" })],
        }
      : refresh(model),
});

const toDirectMessageDialogMessage = (
  message: typeof DirectMessageDialog.Message.Type,
) => Message.GotDirectMessageDialogMessage({ message });
const foldDirectMessageDialog = Update.foldChild({
  update: DirectMessageDialog.update,
  read: (model: Model) => Option.some(model.directMessageDialog),
  write: (model, directMessageDialog) => ({ ...model, directMessageDialog }),
  toParentMessage: toDirectMessageDialogMessage,
  foldOutMessage:
    ({ recipient }) =>
    (model) => {
      if (recipient.conversationId)
        return {
          model,
          commands: [
            navigateToConversation({
              id: recipient.conversationId,
              mode: "push",
            }),
          ],
        };
      if (model.id === newChatDirectMessage)
        return model.recipient?.id === recipient.id
          ? { model }
          : {
              model: {
                ...model,
                recipient,
                ready: true,
                draft: "",
                draftId: null,
                sendError: null,
                sending: false,
              },
            };
      return {
        model: { ...model, recipient },
        commands: [
          navigateToConversation({ id: newChatDirectMessage, mode: "push" }),
        ],
      };
    },
});

const foldCreateMenu = (location: typeof CreateMenuLocation.Type) =>
  Update.foldChild({
    update: createMenu.update,
    read: (model: Model) => Option.some(model.createMenus[location]),
    write: (model, menu) => ({
      ...model,
      createMenus: { ...model.createMenus, [location]: menu },
    }),
    toParentMessage: (message) =>
      Message.GotCreateMenuMessage({ location, message }),
    foldOutMessage:
      ({ value }) =>
      (model) =>
        value === "channel"
          ? foldChannelEditor(model, ChannelEditor.Message.OpenedCreate())
          : foldDirectMessageDialog(
              model,
              DirectMessageDialog.Message.Opened(),
            ),
  });

const forgetConversation = (model: Model): Model => ({
  ...initial,
  id: model.id,
  unavailable: true,
  channels: model.channels?.filter(({ id }) => id !== model.id) ?? null,
  directMessages:
    model.directMessages?.filter(({ id }) => id !== model.id) ?? null,
  request: model.request,
  queued: model.queued,
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    Opened: ({ id }) => {
      const recipient = id === newChatDirectMessage ? model.recipient : null;
      return refresh({
        ...initial,
        id,
        channels: model.channels,
        directMessages: model.directMessages,
        recipient,
        ready: recipient !== null,
      });
    },
    Changed: ({ id }) =>
      id === null || id === model.id ? refresh(model) : { model },
    HistoryInvalidated: () =>
      refresh({
        ...model,
        request: null,
        ready: false,
        messages: [],
        hasOlder: false,
      }),
    Loaded: ({ request, channels, directMessages, history }) => {
      if (model.request !== request) return { model };
      const loaded = {
        ...model,
        channels,
        directMessages,
        request: null,
        loadError: null,
      };
      if (history === "denied") {
        const denied = forgetConversation(loaded);
        return model.queued ? refresh(denied) : openFirstConversation(denied);
      }
      if (
        model.id === null &&
        (channels.length || directMessages.length) &&
        !model.queued &&
        !model.channelEditor.dialog.isOpen &&
        !model.directMessageDialog.dialog.isOpen
      )
        return openFirstConversation(loaded);
      const next = history
        ? {
            ...loaded,
            ready: true,
            unavailable: false,
            project: history.project ?? null,
            messages: [...model.messages, ...history.messages],
            hasOlder: model.ready ? model.hasOlder : history.hasMore,
          }
        : loaded;
      const result = model.queued ? refresh(next) : { model: next };
      return model.id &&
        model.id !== newChatDirectMessage &&
        history?.messages.length
        ? {
            ...result,
            commands: [
              ...(result.commands ?? []),
              scroll({
                id: model.id,
                previous: model.messages.at(-1)?.sequence ?? null,
              }),
            ],
          }
        : result;
    },
    LoadFailed: ({ request }) => {
      if (model.olderRequest === request)
        return {
          model: {
            ...model,
            olderRequest: null,
            loadError: "Could not load earlier messages.",
          },
        };
      if (model.request !== request) return { model };
      const next = {
        ...model,
        request: null,
        loadError: "Could not refresh Chat. Try again.",
      };
      return model.queued ? refresh(next) : { model: next };
    },
    RequestedOlder: () => {
      const before = model.messages[0]?.sequence;
      if (
        !model.id ||
        model.id === newChatDirectMessage ||
        !before ||
        model.olderRequest ||
        !model.hasOlder
      )
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, olderRequest: request, loadError: null },
        commands: [loadOlder({ request, id: model.id, before })],
      };
    },
    LoadedOlder: ({ request, history }) =>
      model.olderRequest !== request
        ? { model }
        : history === "denied"
          ? refresh(forgetConversation({ ...model, request: null }))
          : {
              model: {
                ...model,
                olderRequest: null,
                hasOlder: history.hasMore,
                messages: [...history.messages, ...model.messages],
              },
            },
    EditedDraft: ({ value }) =>
      model.sending
        ? { model }
        : { model: { ...model, draft: value, draftId: null, sendError: null } },
    PickedImages: ({ id, files }) => {
      if (
        model.id !== id ||
        model.sending ||
        model.imageValidation ||
        projectBusy(model) ||
        !files.length
      )
        return { model };
      if (model.draftImages.length + files.length > projectChatImageLimit)
        return {
          model: {
            ...model,
            sendError: `Attach up to ${projectChatImageLimit} screenshots per message.`,
          },
        };
      const request = crypto.randomUUID();
      return {
        model: { ...model, imageValidation: request, sendError: null },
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
              sendError: error,
            },
          },
    RemovedImage: ({ id }) =>
      model.sending
        ? { model }
        : {
            model: {
              ...model,
              draftImages: model.draftImages.filter((image) => image.id !== id),
              draftId: null,
              sendError: null,
            },
          },
    MountedImagePreview: () => ({ model }),
    GotSendTooltipMessage: ({ message }) => foldSendTooltip(model, message),
    GotCreateMenuMessage: ({ location, message }) =>
      foldCreateMenu(location)(model, message),
    GotChannelEditorMessage: ({ message }) => foldChannelEditor(model, message),
    GotDirectMessageDialogMessage: ({ message }) =>
      foldDirectMessageDialog(model, message),
    NavigatedToConversation: () => ({ model }),
    Submitted: () => {
      const body = model.draft.trim();
      if (
        !model.id ||
        !model.ready ||
        model.sending ||
        model.imageValidation ||
        projectBusy(model) ||
        (!body && !model.draftImages.length) ||
        body.length > chatMessageLimit
      )
        return { model };
      const request = model.draftId ?? crypto.randomUUID();
      return {
        model: { ...model, draftId: request, sending: true, sendError: null },
        commands: [
          send({
            id: model.id,
            recipient: model.recipient,
            request,
            body,
            images: model.draftImages,
          }),
        ],
      };
    },
    RequestedProjectAction: ({ action }) => {
      if (
        !Schema.is(ProjectChatId)(model.id) ||
        model.projectAction ||
        model.sending
      )
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, projectAction: request, sendError: null },
        commands: [
          runProjectAction({
            id: model.id,
            request,
            input: { action, sequence: model.project?.turn?.sequence ?? null },
          }),
        ],
      };
    },
    FinishedProjectAction: ({ request, ok }) =>
      model.projectAction === request
        ? refresh({
            ...model,
            projectAction: null,
            sendError: ok ? null : "Could not update the reply. Try again.",
          })
        : { model },
    Sent: ({ id, request, result }) => {
      if (model.id !== id || model.draftId !== request) return { model };
      if (typeof result === "object")
        return {
          model,
          commands: [
            navigateToConversation({ id: result.id, mode: "replace" }),
          ],
        };
      if (result === "denied" && !Schema.is(ProjectChatId)(id))
        return id === newChatDirectMessage
          ? {
              model: {
                ...model,
                sending: false,
                sendError: "This account is unavailable.",
              },
            }
          : refresh(forgetConversation({ ...model, request: null }));
      if (result === "busy")
        return refresh({
          ...model,
          sending: false,
          sendError:
            "Resolve the current reply before sending another message.",
        });
      if (
        result === "failed" ||
        result === "denied" ||
        result === "uploadFailed"
      )
        return {
          model: {
            ...model,
            sending: false,
            sendError:
              result === "uploadFailed"
                ? "Could not upload your screenshots. Try sending again."
                : "Could not send your message. Try again.",
          },
        };
      return refresh({
        ...model,
        draft: "",
        draftId: null,
        draftImages: [],
        sending: false,
      });
    },
    Scrolled: () => ({ model }),
    MountedAuthorAvatar: () => ({ model }),
  });

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const messageGroupWindowMs = 10 * 60 * 1000;

const peerLabel = (peer: { name: string | null; email: string | null }) =>
  peer.name || peer.email || "Orumai account";

const conversationsView = (model: Model, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Class("chat-conversations workspace-sidebar-groups")],
    [
      model.id === null ? loadFeedback(model.loadError, h) : h.empty,
      (model.channels === null || model.directMessages === null) &&
      !model.loadError
        ? h.p(
            [h.Class("chat-placeholder"), h.Role("status")],
            ["Loading conversations…"],
          )
        : h.empty,
      ...[
        {
          label: "Channels",
          destinations: model.channels
            ?.filter(({ role }) => role !== "project")
            .map(({ id, name }) => ({
              href: chatConversationPath(id),
              label: name,
              icon: outlineIcon(h, hashIconPaths),
              current: id === model.id,
            })),
        },
        {
          label: "Projects",
          destinations: model.channels
            ?.filter(({ role }) => role === "project")
            .map(({ id, name }) => ({
              href: chatConversationPath(id),
              label: name,
              icon: outlineIcon(h, hashIconPaths),
              current: id === model.id,
            })),
        },
        {
          label: "Direct messages",
          destinations: model.directMessages?.map(({ id, peer }) => ({
            href: chatConversationPath(id),
            label: peerLabel(peer),
            icon: outlineIcon(h, chatIconPaths),
            current: id === model.id,
          })),
        },
      ].map(({ label, destinations }) =>
        destinations
          ? h.div(
              [h.Key(label), h.Class("chat-conversation-list")],
              [
                sidebarGroup(
                  {
                    label,
                    content: destinations.length
                      ? navigationLinks(
                          { label, variant: "sidebar", destinations },
                          h,
                        )
                      : h.empty,
                  },
                  h,
                ),
              ],
            )
          : h.empty,
      ),
    ],
  );

const loadFeedback = (error: string | null, h: HtmlBuilder<Message>) =>
  error
    ? h.div(
        [h.Class("chat-load-feedback")],
        [
          alert(
            { message: error, severity: "error", announcement: "alert" },
            h,
          ),
          button(
            {
              size: "sm",
              variant: "outline",
              onClick: Message.Changed({ id: null }),
              children: ["Retry"],
            },
            h,
          ),
        ],
      )
    : h.empty;

const plainMessage = (body: string, h: HtmlBuilder<Message>) =>
  h.p([h.Class("chat-message-text")], [body]);

const normalizeWhitespace = (text: string) => text.replace(/\s+/gu, " ").trim();

const assistantReply = (body: string, h: HtmlBuilder<Message>) => {
  const template = markdownTemplate(body);
  // Keep the original spacing when Markdown only produces plain paragraphs.
  if (
    !template.content.querySelector(":not(p)") &&
    normalizeWhitespace(template.content.textContent) ===
      normalizeWhitespace(body)
  )
    return plainMessage(body, h);

  for (const image of template.content.querySelectorAll("img"))
    image.replaceWith(image.alt);
  return h.div(
    [
      h.Class("chat-message-text chat-markdown"),
      h.InnerHTML(template.innerHTML),
    ],
    [],
  );
};

const oruAvatar = (id: string, sequence: number, h: HtmlBuilder<Message>) =>
  avatar(
    {
      fallback: orumaiLogo({ id: `chat-oru-${id}-${sequence}` }, h),
      src: null,
      imageMounted: Message.MountedAuthorAvatar(),
    },
    h,
  );

const chatMessages = (
  id: string,
  accountId: string,
  messages: Model["messages"],
  h: HtmlBuilder<Message>,
) => {
  const today = new Date().toDateString();
  return h.ol(
    [h.Class("chat-messages"), h.Role("list")],
    messages.map(
      (
        {
          authorId,
          authorEmail,
          authorName,
          authorPhoto,
          body,
          images,
          revision,
          sentAt,
          sequence,
        },
        index,
      ) => {
        const previous = messages[index - 1];
        const continuation =
          previous?.authorId === authorId &&
          Math.abs(sentAt - previous.sentAt) <= messageGroupWindowMs;
        const date = new Date(sentAt);
        const timestamp = date.toDateString() === today ? time : dateTime;
        const isAssistant = authorId === projectChatAssistantId;
        const author =
          authorName ||
          (authorId === accountId ? "You" : (authorEmail ?? "Orumai account"));
        return h.li(
          [
            h.Key(String(sequence)),
            h.Id(`chat-message-${id}-${sequence}`),
            ...(continuation ? [h.DataAttribute("continuation", "")] : []),
          ],
          [
            message(
              {
                author,
                continuation,
                avatar: continuation
                  ? h.empty
                  : isAssistant
                    ? oruAvatar(id, sequence, h)
                    : avatar(
                        {
                          fallback: profileInitials(
                            authorName ?? "",
                            authorEmail ?? "",
                          ),
                          src: authorPhoto
                            ? chatAuthorPhotoApi(
                                id,
                                encodeURIComponent(authorId),
                                authorPhoto,
                              )
                            : null,
                          fit: "cover",
                          imageMounted: Message.MountedAuthorAvatar(),
                        },
                        h,
                      ),
                timestamp: h.time(
                  [h.Datetime(date.toISOString())],
                  [timestamp.format(date)],
                ),
                content: h.div(
                  [],
                  [
                    isAssistant
                      ? assistantReply(body, h)
                      : body
                        ? plainMessage(body, h)
                        : h.empty,
                    images?.length
                      ? h.div(
                          [h.Class("chat-sent-images")],
                          images.map((image) => {
                            const url = projectChatImageApi(
                              id,
                              sequence,
                              image.id,
                            );
                            return h.a(
                              [
                                h.Key(image.id),
                                h.Href(url),
                                h.Target("_blank"),
                                h.Rel("noopener"),
                                h.AriaLabel(`Open ${image.name}`),
                              ],
                              [
                                h.img([
                                  h.Src(url),
                                  h.Alt(image.name),
                                  h.Loading("lazy"),
                                ]),
                              ],
                            );
                          }),
                        )
                      : h.empty,
                    revision ? revisionLabel(revision, h) : h.empty,
                  ],
                ),
              },
              h,
            ),
          ],
        );
      },
    ),
  );
};

const revisionLabel = (
  { branch, commit }: NonNullable<Model["project"]>["revision"] & {},
  h: HtmlBuilder<Message>,
) =>
  h.small(
    [h.Class("chat-revision")],
    [branch, " · ", h.code([h.Title(commit)], [commit.slice(0, 12)])],
  );

const projectTurn = (id: string, model: Model, h: HtmlBuilder<Message>) => {
  const turn = model.project?.turn;
  if (!turn || turn.status === "completed") return h.empty;
  const labels = {
    queued: "Waiting for runner",
    active: turn.activity ?? "Thinking",
    stopping: "Stopping…",
    interrupted: "Interrupted",
    cancelled: "Cancelled",
    stopped: "Stopped",
  } as const;
  const action = (
    label: string,
    action: typeof ProjectChatAction.Type.action,
  ) =>
    button(
      {
        size: "sm",
        variant: "outline",
        disabled: model.projectAction !== null,
        onClick: Message.RequestedProjectAction({ action }),
        children: [label],
      },
      h,
    );
  return h.div(
    [h.Class("chat-project-turn")],
    [
      h.div(
        [h.Class("chat-project-status")],
        [
          h.span([h.Role("status")], [labels[turn.status]]),
          turn.status === "queued" ? action("Cancel", "cancel") : h.empty,
          turn.status === "active" ? action("Stop", "stop") : h.empty,
          turn.status === "interrupted" ? action("Retry", "retry") : h.empty,
          turn.status === "interrupted" ? action("Dismiss", "cancel") : h.empty,
        ],
      ),
      turn.reply && (turn.status === "active" || turn.status === "stopping")
        ? message(
            {
              author: "Oru",
              avatar: oruAvatar(id, turn.sequence + 1, h),
              timestamp: h.empty,
              content: assistantReply(turn.reply, h),
            },
            h,
          )
        : h.empty,
    ],
  );
};

const chatHistory = (
  id: string,
  accountId: string,
  model: Model,
  h: HtmlBuilder<Message>,
) =>
  h.div(
    [
      h.Id(`chat-history-${id}`),
      h.Class("chat-history"),
      h.Tabindex(0),
      h.Role("log"),
      h.AriaLabel("Message history"),
    ],
    [
      model.hasOlder
        ? button(
            {
              variant: "outline",
              size: "sm",
              disabled: model.olderRequest !== null,
              onClick: Message.RequestedOlder(),
              children: ["Load earlier messages"],
            },
            h,
          )
        : h.empty,
      model.messages.length === 0
        ? empty(
            { title: "No messages yet", icon: outlineIcon(h, chatIconPaths) },
            h,
          )
        : chatMessages(id, accountId, model.messages, h),
      projectTurn(id, model, h),
    ],
  );

const composer = (model: Model, h: HtmlBuilder<Message>) => {
  const projectId = Schema.is(ProjectChatId)(model.id) ? model.id : null;
  const locked = model.sending || projectBusy(model);
  return h.form(
    [
      h.Key(model.id ?? ""),
      h.Class("chat-composer"),
      h.OnSubmit(Message.Submitted()),
    ],
    [
      alert(
        { message: model.sendError, severity: "error", announcement: "alert" },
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
                      disabled: model.sending,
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
                    ariaLabel: model.sending ? "Sending…" : "Send message",
                    attributes: [
                      ...attributes,
                      h.Type(disabled ? "button" : "submit"),
                      h.AriaKeyshortcuts("Enter"),
                    ],
                    children: [
                      model.sending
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
};

const threadContent = (
  model: Model,
  accountId: string,
  h: HtmlBuilder<Message>,
) => {
  if (model.unavailable)
    return h.p(
      [h.Class("chat-placeholder"), h.Role("status")],
      ["This conversation is unavailable."],
    );
  if (model.id === null) return h.empty;
  if (model.id === newChatDirectMessage && !model.recipient)
    return h.div(
      [h.Class("chat-placeholder")],
      [
        button(
          {
            size: "sm",
            variant: "outline",
            dialogId: DirectMessageDialog.initial.dialog.id,
            onClick: toDirectMessageDialogMessage(
              DirectMessageDialog.Message.Opened(),
            ),
            children: ["Find an account"],
          },
          h,
        ),
      ],
    );
  if (!model.ready)
    return model.loadError
      ? h.empty
      : h.p(
          [h.Class("chat-placeholder"), h.Role("status")],
          ["Loading messages…"],
        );
  return h.div(
    [h.Class("chat-conversation"), h.Key(model.id)],
    [chatHistory(model.id, accountId, model, h), composer(model, h)],
  );
};

const createConversationMenu = (
  model: Model,
  location: typeof CreateMenuLocation.Type,
  h: HtmlBuilder<Message>,
) =>
  createMenu.view(
    {
      model: model.createMenus[location],
      label: "Create conversation",
      trigger: plusIcon(h, "16"),
      placement: "bottom-end",
      items: [
        {
          action: "channel",
          label: "Create channel",
          icon: outlineIcon(h, hashIconPaths),
        },
        {
          action: "direct",
          label: "New direct message",
          icon: outlineIcon(h, chatIconPaths),
        },
      ],
      toParentMessage: (message) =>
        Message.GotCreateMenuMessage({ location, message }),
    },
    h,
  );

type ViewInputs = ScreenSwitcherInputs & { accountId: string };

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { accountId, screenSwitcher }, h) => {
    const channel = model.channels?.find(({ id }) => id === model.id);
    const peer =
      model.id === newChatDirectMessage
        ? model.recipient
        : model.directMessages?.find(({ id }) => id === model.id)?.peer;
    const title = channel
      ? channel.role === "project"
        ? channel.name
        : `#${channel.name}`
      : peer
        ? peerLabel(peer)
        : model.id === newChatDirectMessage
          ? "New direct message"
          : "Chat";
    return h.div(
      [
        h.Class("workspace chat-workspace"),
        h.DataAttribute("conversation-open", String(model.id !== null)),
      ],
      [
        workspaceSidebarHeader(screenSwitcher, h, [
          createConversationMenu(model, "sidebar", h),
        ]),
        conversationsView(model, h),
        screenHeader(
          {
            pane: "detail",
            title,
            className: "chat-channel-title",
            screenSwitcher,
            controls:
              channel?.role === "owner"
                ? [
                    button(
                      {
                        size: "icon-sm",
                        variant: "ghost",
                        ariaLabel: "Edit channel",
                        attributes: [h.Title("Edit channel")],
                        dialogId: ChannelEditor.dialogId,
                        onClick: toChannelEditorMessage(
                          ChannelEditor.Message.OpenedManage({ channel }),
                        ),
                        children: [outlineIcon(h, editIconPaths)],
                      },
                      h,
                    ),
                  ]
                : channel?.role === "project"
                  ? [
                      ...(model.project?.revision
                        ? [revisionLabel(model.project.revision, h)]
                        : []),
                      button(
                        {
                          size: "sm",
                          variant: "ghost",
                          disabled:
                            !model.ready ||
                            model.sending ||
                            (projectBusy(model) &&
                              model.project?.turn?.status !== "interrupted") ||
                            model.projectAction !== null,
                          onClick: Message.RequestedProjectAction({
                            action: "refresh",
                          }),
                          children: ["Refresh repository"],
                        },
                        h,
                      ),
                    ]
                  : [],
            endControls: [
              h.div(
                [h.Class("chat-mobile-create")],
                [createConversationMenu(model, "detail", h)],
              ),
            ],
          },
          h,
        ),
        h.section(
          [h.Class("chat-thread"), h.AriaLabel(title)],
          [
            model.id !== null ? loadFeedback(model.loadError, h) : h.empty,
            threadContent(model, accountId, h),
          ],
        ),
        h.submodel({
          slotId: ChannelEditor.dialogId,
          model: model.channelEditor,
          view: ChannelEditor.view,
          viewInputs: {},
          toParentMessage: toChannelEditorMessage,
        }),
        h.submodel({
          slotId: DirectMessageDialog.initial.dialog.id,
          model: model.directMessageDialog,
          view: DirectMessageDialog.view,
          viewInputs: {},
          toParentMessage: toDirectMessageDialogMessage,
        }),
      ],
    );
  },
);
