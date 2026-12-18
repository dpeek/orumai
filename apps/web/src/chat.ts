import {
  Tooltip,
  alert,
  avatar,
  button,
  chatIconPaths,
  editIconPaths,
  empty,
  hashIconPaths,
  message,
  navigationLinks,
  orumaiLogo,
  sidebarGroup,
  outlineIcon,
  plusIcon,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Mount, Navigation, Submodel, Update } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as ChannelEditor from "./chat-channel-editor.ts";
import * as Composer from "./chat-composer.ts";
import * as DirectMessageDialog from "./chat-direct-message-dialog.ts";
import {
  ChatChannels,
  ChatConversationId,
  ChatDirectMessages,
  ChatDirectRecipient,
  ChatHistory,
  ChatMessage,
  ChatSelection,
  chatAuthorPhotoApi,
  chatChannelsApi,
  chatConversationPath,
  chatDirectMessagesApi,
  chatMessagesApi,
  chatPath,
  newChatDirectMessage,
} from "./chat-contract.ts";
import {
  ProjectChatAction,
  ProjectChatId,
  ProjectChatState,
  projectChatActionApi,
  projectChatAssistantId,
  projectChatImageApi,
} from "./project-chat-contract.ts";
import { markdownTemplate } from "./markdown-view.ts";
import { profileInitials } from "./people.ts";
import {
  screenHeader,
  workspaceSidebarHeader,
  type ScreenSwitcherInputs,
} from "./workspace.ts";

const HistoryResult = Schema.Union([ChatHistory, Schema.Literal("denied")]);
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
  loadError: Schema.NullOr(Schema.String),
  composer: Composer.Model,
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
  loadError: null,
  composer: Composer.initial,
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
  RequestedProjectAction: { action: ProjectChatAction.fields.action },
  FinishedProjectAction: { request: Schema.String, ok: Schema.Boolean },
  GotComposerMessage: { message: Composer.Message },
  GotChannelEditorMessage: { message: ChannelEditor.Message },
  GotDirectMessageDialogMessage: { message: DirectMessageDialog.Message },
  NavigatedToConversation: {},
  Scrolled: {},
  MountedAuthorAvatar: {},
});
type Message = typeof Message.Type;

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

const canRefreshRepository = (model: Model) =>
  model.ready &&
  !Composer.isSending(model.composer) &&
  model.projectAction === null &&
  (!projectBusy(model) || model.project?.turn?.status === "interrupted");

export const canStop = (model: Model) =>
  model.ready &&
  model.project?.turn?.status === "active" &&
  model.projectAction === null &&
  !Composer.isSending(model.composer);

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
                composer: Composer.initial,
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

const composerContext = (model: Model): Composer.Context => ({
  id: model.id,
  ready: model.ready,
  recipient: model.recipient,
  projectBusy: projectBusy(model),
});

const toComposerMessage = (message: typeof Composer.Message.Type) =>
  Message.GotComposerMessage({ message });
const foldComposer = Update.foldChild({
  update: (
    model: typeof Composer.Model.Type,
    {
      message,
      context,
    }: { message: typeof Composer.Message.Type; context: Composer.Context },
  ) => Composer.update(model, message, context),
  read: (model: Model) => Option.some(model.composer),
  write: (model, composer) => ({ ...model, composer }),
  toParentMessage: toComposerMessage,
  foldOutMessage: (message) =>
    Composer.OutMessage.match<Update.Step<Model, Message>>(message, {
      MessageSent: () => refresh,
      StopRequested: () => (model) =>
        update(model, Message.RequestedProjectAction({ action: "stop" })),
      FirstDirectMessageSent:
        ({ id }) =>
        (model) => ({
          model,
          commands: [navigateToConversation({ id, mode: "replace" })],
        }),
      RefreshRequested: () => refresh,
      ConversationUnavailable: () => (model) =>
        refresh(forgetConversation({ ...model, request: null })),
    }),
});

const projectActionFeedback = (model: Model, error: string | null): Model =>
  foldComposer(model, {
    message: Composer.Message.ReportedFeedback({ error }),
    context: composerContext(model),
  }).model;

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
    GotComposerMessage: ({ message }) =>
      foldComposer(model, { message, context: composerContext(model) }),
    GotChannelEditorMessage: ({ message }) => foldChannelEditor(model, message),
    GotDirectMessageDialogMessage: ({ message }) =>
      foldDirectMessageDialog(model, message),
    NavigatedToConversation: () => ({ model }),
    RequestedProjectAction: ({ action }) => {
      if (
        !Schema.is(ProjectChatId)(model.id) ||
        model.projectAction ||
        Composer.isSending(model.composer) ||
        (action === "refresh" && !canRefreshRepository(model)) ||
        (action === "stop" && !canStop(model))
      )
        return { model };
      const request = crypto.randomUUID();
      return {
        model: projectActionFeedback(
          { ...model, projectAction: request },
          null,
        ),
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
        ? refresh(
            projectActionFeedback(
              { ...model, projectAction: null },
              ok ? null : "Could not update the reply. Try again.",
            ),
          )
        : { model },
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

const createConversationButton = (
  label: string,
  dialogId: string,
  onClick: Message,
  h: HtmlBuilder<Message>,
) =>
  button(
    {
      variant: "ghost",
      size: "icon-sm",
      ariaLabel: label,
      attributes: [h.Title(label)],
      dialogId,
      onClick,
      children: [plusIcon(h, "16")],
    },
    h,
  );

const conversationsView = (
  model: Model,
  projects: Html,
  h: HtmlBuilder<Message>,
) => {
  const channels = model.channels
    ?.filter(({ role }) => role !== "project")
    .map(({ id, name }) => ({
      href: chatConversationPath(id),
      label: name,
      icon: outlineIcon(h, hashIconPaths),
      current: id === model.id,
    }));
  const directMessages = model.directMessages?.map(({ id, peer }) => ({
    href: chatConversationPath(id),
    label: peerLabel(peer),
    icon: outlineIcon(h, chatIconPaths),
    current: id === model.id,
  }));
  return h.div(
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
      sidebarGroup(
        {
          label: "Channels",
          className: "chat-conversation-list",
          action: createConversationButton(
            "Create channel",
            model.channelEditor.dialog.id,
            toChannelEditorMessage(ChannelEditor.Message.OpenedCreate()),
            h,
          ),
          content: channels?.length
            ? navigationLinks(
                {
                  label: "Channels",
                  variant: "sidebar",
                  destinations: channels,
                },
                h,
              )
            : h.empty,
        },
        h,
      ),
      projects,
      sidebarGroup(
        {
          label: "Messages",
          className: "chat-conversation-list",
          action: createConversationButton(
            "Create direct message",
            model.directMessageDialog.dialog.id,
            toDirectMessageDialogMessage(DirectMessageDialog.Message.Opened()),
            h,
          ),
          content: directMessages?.length
            ? navigationLinks(
                {
                  label: "Messages",
                  variant: "sidebar",
                  destinations: directMessages,
                },
                h,
              )
            : h.empty,
        },
        h,
      ),
    ],
  );
};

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
  liveTurn: (typeof ProjectChatState.Type)["turn"],
  h: HtmlBuilder<Message>,
) => {
  const today = new Date().toDateString();
  const liveReply = liveTurn && {
    sequence: liveTurn.sequence + 1,
    sentAt: liveTurn.sentAt,
    authorId: projectChatAssistantId,
    authorName: "Oru",
    authorEmail: null,
    body: liveTurn.reply,
    liveStatus:
      liveTurn.status === "stopping"
        ? "Stopping…"
        : (liveTurn.activity ?? "Thinking"),
  };
  const rows: readonly (typeof ChatMessage.Type & { liveStatus?: string })[] =
    liveReply ? [...messages, liveReply] : messages;
  return h.ol(
    [h.Class("chat-messages"), h.Role("list")],
    rows.map(
      (
        {
          authorId,
          authorEmail,
          authorName,
          authorPhoto,
          body,
          images,
          liveStatus,
          sentAt,
          sequence,
        },
        index,
      ) => {
        const previous = rows[index - 1];
        const continuation =
          !liveStatus &&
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
                status: liveStatus
                  ? h.span([h.Role("status")], [liveStatus])
                  : h.empty,
                content: h.div(
                  [],
                  [
                    body
                      ? isAssistant
                        ? assistantReply(body, h)
                        : plainMessage(body, h)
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

const projectTurnFeedback = (model: Model, h: HtmlBuilder<Message>) => {
  const turn = model.project?.turn;
  if (
    !turn ||
    turn.status === "completed" ||
    turn.status === "active" ||
    turn.status === "stopping"
  )
    return h.empty;
  const labels = {
    queued: "Waiting for runner",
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
    [h.Class("chat-project-status")],
    [
      h.span([h.Role("status")], [labels[turn.status]]),
      turn.status === "queued" ? action("Cancel", "cancel") : h.empty,
      turn.status === "interrupted" ? action("Retry", "retry") : h.empty,
      turn.status === "interrupted" ? action("Dismiss", "cancel") : h.empty,
    ],
  );
};

const chatHistory = (
  id: string,
  accountId: string,
  model: Model,
  h: HtmlBuilder<Message>,
) => {
  const turn = model.project?.turn;
  const liveTurn =
    turn?.status === "active" || turn?.status === "stopping" ? turn : null;
  return h.div(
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
      model.messages.length || liveTurn
        ? chatMessages(id, accountId, model.messages, liveTurn, h)
        : empty(
            { title: "No messages yet", icon: outlineIcon(h, chatIconPaths) },
            h,
          ),
      projectTurnFeedback(model, h),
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
    [
      chatHistory(model.id, accountId, model, h),
      h.submodel({
        slotId: "chat-composer",
        model: model.composer,
        view: Composer.view,
        viewInputs: {
          id: model.id,
          projectBusy: projectBusy(model),
          canStop: canStop(model),
        },
        toParentMessage: toComposerMessage,
      }),
    ],
  );
};

type ViewInputs = ScreenSwitcherInputs & {
  accountId: string;
  projectName: string | null;
  projectSection: () => Html;
  projectDialog: () => Html;
};

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (
    model,
    { accountId, projectName, projectSection, projectDialog, screenSwitcher },
    h,
  ) => {
    const channel = model.channels?.find(({ id }) => id === model.id);
    const peer =
      model.id === newChatDirectMessage
        ? model.recipient
        : model.directMessages?.find(({ id }) => id === model.id)?.peer;
    const title = channel
      ? channel.role === "project"
        ? (projectName ?? channel.name)
        : `#${channel.name}`
      : peer
        ? peerLabel(peer)
        : model.id === newChatDirectMessage
          ? "New direct message"
          : "Chat";
    const revision = model.project?.revision;
    return h.div(
      [
        h.Class("workspace chat-workspace"),
        h.DataAttribute("conversation-open", String(model.id !== null)),
      ],
      [
        workspaceSidebarHeader(screenSwitcher, h),
        conversationsView(model, projectSection(), h),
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
                : [],
            endControls:
              channel?.role === "project"
                ? [
                    Tooltip.iconTooltip(
                      {
                        label: "Refresh repository",
                        ...(revision
                          ? {
                              description: `${revision.branch} · ${revision.commit}`,
                            }
                          : {}),
                        iconPaths: ["M20 7v5h-5m5 0a8 8 0 1 0-2.3 5.7"],
                        side: "bottom",
                        align: "end",
                        trigger: {
                          _tag: "Button",
                          disabled: !canRefreshRepository(model),
                        },
                        onActivate: Message.RequestedProjectAction({
                          action: "refresh",
                        }),
                      },
                      h,
                    ),
                  ]
                : [],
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
        projectDialog(),
      ],
    );
  },
);
