import { Effect, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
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
  chatChannelsApi,
  chatDirectMessagesApi,
  chatMessagesApi,
  newChatDirectMessage,
} from "./chat-contract.ts";
import {
  ProjectChatAction,
  ProjectChatId,
  ProjectChatState,
  projectChatActionApi,
} from "./project-chat-contract.ts";
import { matchesShortcut } from "./keyboard-shortcut.ts";
import { chatView } from "./chat-view.ts";

export type ChatStep<Model, Message, Event = never> = {
  model: Model;
  commands?: readonly Command.Command<Message>[];
  event?: Event;
};

const Selection = Schema.Struct({ id: ChatSelection });
export const Props = Schema.Struct({
  accountId: Schema.String,
  route: Schema.NullOr(Selection),
  refreshRevision: Schema.Int,
  historyRevision: Schema.Int,
  projectName: Schema.NullOr(Schema.String),
});
export type Props = typeof Props.Type;

export const Events = UiSchema.TaggedEnum({
  Navigated: {
    from: ChatSelection,
    id: ChatSelection,
    mode: Schema.Literals(["push", "replace"]),
  },
  SessionExpired: {},
});
type Event = typeof Events.Type;

const HistoryResult = Schema.Union([ChatHistory, Schema.Literal("denied")]);
export const Model = Schema.Struct({
  active: Schema.Boolean,
  id: ChatSelection,
  channels: Schema.NullOr(ChatChannels),
  directMessages: Schema.NullOr(ChatDirectMessages),
  recipient: Schema.NullOr(ChatDirectRecipient),
  messages: Schema.Array(ChatMessage),
  project: Schema.NullOr(ProjectChatState),
  projectAction: Schema.NullOr(Schema.String),
  ready: Schema.Boolean,
  historyInvalidated: Schema.Boolean,
  hasOlder: Schema.Boolean,
  unavailable: Schema.Boolean,
  request: Schema.NullOr(Schema.String),
  queued: Schema.Boolean,
  olderRequest: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  drafts: Schema.Record(Schema.String, Composer.Model),
  channelEditor: ChannelEditor.Model,
  directMessageDialog: DirectMessageDialog.Model,
});
export type Model = typeof Model.Type;

export const initial: Model = {
  active: false,
  id: null,
  channels: null,
  directMessages: null,
  recipient: null,
  messages: [],
  project: null,
  projectAction: null,
  ready: false,
  historyInvalidated: false,
  hasOlder: false,
  unavailable: false,
  request: null,
  queued: false,
  olderRequest: null,
  loadError: null,
  drafts: {},
  channelEditor: ChannelEditor.initial,
  directMessageDialog: DirectMessageDialog.initial,
};

export const Message = UiSchema.TaggedEnum({
  Opened: { route: Schema.NullOr(Selection) },
  SessionExpired: {},
  Changed: { id: Schema.NullOr(ChatConversationId) },
  HistoryInvalidated: {},
  Loaded: {
    request: Schema.String,
    channels: ChatChannels,
    directMessages: ChatDirectMessages,
    history: Schema.NullOr(HistoryResult),
    replaceHistory: Schema.Boolean,
  },
  LoadFailed: { request: Schema.String },
  RequestedOlder: {},
  LoadedOlder: { request: Schema.String, history: HistoryResult },
  RequestedProjectAction: { action: ProjectChatAction.fields.action },
  FinishedProjectAction: { request: Schema.String, ok: Schema.Boolean },
  GotComposerMessage: { key: Schema.String, message: Composer.Message },
  GotChannelEditorMessage: { message: ChannelEditor.Message },
  GotDirectMessageDialogMessage: { message: DirectMessageDialog.Message },
  Scrolled: {},
});
export type Message = typeof Message.Type;

const getHistory = async (id: string, search: string, signal: AbortSignal) => {
  const response = await fetch(chatMessagesApi(id) + search, { signal });
  if (response.status === 401) throw new SessionExpired();
  if (response.status === 404) return "denied" as const;
  if (!response.ok) throw new Error("Could not load messages");
  return Schema.decodeUnknownSync(ChatHistory)(await response.json());
};

class SessionExpired extends Error {}

const load = Command.make(
  "LoadChat",
  {
    args: {
      request: Schema.String,
      id: Schema.NullOr(ChatConversationId),
      after: Schema.NullOr(Schema.Int),
      replaceHistory: Schema.Boolean,
    },
  },
  ({ request, id, after, replaceHistory }) =>
    Effect.tryPromise(async (signal) => {
      const getChannels = async () => {
        const response = await fetch(chatChannelsApi, { signal });
        if (response.status === 401) throw new SessionExpired();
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
        if (response.status === 401) throw new SessionExpired();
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
      return Message.Loaded({
        request,
        channels,
        directMessages,
        history,
        replaceHistory,
      });
    }).pipe(
      Effect.catch(({ cause }) =>
        Effect.succeed(
          cause instanceof SessionExpired
            ? Message.SessionExpired()
            : Message.LoadFailed({ request }),
        ),
      ),
    ),
);

const loadOlder = Command.make(
  "LoadOlderChat",
  {
    args: {
      request: Schema.String,
      id: ChatConversationId,
      before: Schema.Int,
    },
  },
  ({ request, id, before }) =>
    Effect.tryPromise(async (signal) =>
      Message.LoadedOlder({
        request,
        history: await getHistory(id, `?before=${before}`, signal),
      }),
    ).pipe(
      Effect.catch(({ cause }) =>
        Effect.succeed(
          cause instanceof SessionExpired
            ? Message.SessionExpired()
            : Message.LoadFailed({ request }),
        ),
      ),
    ),
);

const runProjectAction = Command.make(
  "RunProjectChatAction",
  {
    args: {
      id: ProjectChatId,
      request: Schema.String,
      input: ProjectChatAction,
    },
  },
  ({ id, request, input }) =>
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
      if (response.status === 401) return Message.SessionExpired();
      return Message.FinishedProjectAction({ request, ok: response.ok });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.FinishedProjectAction({ request, ok: false }),
      ),
    ),
);

export const projectBusy = (model: Model) =>
  model.projectAction !== null ||
  model.project?.turn?.status === "queued" ||
  model.project?.turn?.status === "active" ||
  model.project?.turn?.status === "stopping" ||
  model.project?.turn?.status === "interrupted";

export const canRefreshRepository = (model: Model) =>
  model.ready &&
  !Composer.isSending(composerFor(model)) &&
  model.projectAction === null &&
  (!projectBusy(model) || model.project?.turn?.status === "interrupted");

export const canStop = (model: Model) =>
  model.ready &&
  model.project?.turn?.status === "active" &&
  model.projectAction === null &&
  !Composer.isSending(composerFor(model));

const scroll = Command.make(
  "ScrollChatHistory",
  { args: { id: ChatConversationId, previous: Schema.NullOr(Schema.Int) } },
  ({ id, previous }) =>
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
);

type Step = ChatStep<Model, Message, Event>;

const refresh = (model: Model): Step => {
  if (!model.active) return { model };
  if (model.request) return { model: { ...model, queued: true } };
  const request = crypto.randomUUID();
  const replaceHistory = !model.ready || model.historyInvalidated;
  return {
    model: { ...model, request, queued: false },
    commands: [
      load.make({
        request,
        id: model.id === newChatDirectMessage ? null : model.id,
        after:
          model.ready && !replaceHistory
            ? (model.messages.at(-1)?.sequence ?? 0)
            : null,
        replaceHistory,
      }),
    ],
  };
};

const navigate = (
  model: Model,
  id: string,
  mode: "push" | "replace",
): Step => ({
  model,
  event: Events.Navigated({ from: model.id, id, mode }),
});

const sessionExpired = (): Step => ({
  model: initial,
  event: Events.SessionExpired(),
});

const openFirstConversation = (model: Model): Step => {
  const first = model.channels?.[0] ?? model.directMessages?.[0];
  return first ? navigate(model, first.id, "replace") : { model };
};

export const draftKey = (model: Model) =>
  model.id === newChatDirectMessage && model.recipient
    ? `new:${model.recipient.id}`
    : model.id;

export const composerFor = (model: Model) =>
  model.drafts[draftKey(model) ?? ""] ?? Composer.initial;

const forgetDraft = (model: Model, key: string) => {
  const drafts = { ...model.drafts };
  delete drafts[key];
  return drafts;
};

const forgetConversation = (model: Model): Model => ({
  ...initial,
  active: model.active,
  id: model.id,
  recipient: model.recipient,
  drafts: model.id ? forgetDraft(model, model.id) : model.drafts,
  unavailable: true,
  channels: model.channels?.filter(({ id }) => id !== model.id) ?? null,
  directMessages:
    model.directMessages?.filter(({ id }) => id !== model.id) ?? null,
  request: model.request,
  queued: model.queued,
});

const channelEditor = (
  model: Model,
  message: typeof ChannelEditor.Message.Type,
): Step => {
  const result = ChannelEditor.update(model.channelEditor, message);
  if (result.event?._tag === "SessionExpired") return sessionExpired();
  const next = { ...model, channelEditor: result.model };
  const outcome =
    result.event?._tag === "Created"
      ? navigate(next, result.event.id, "push")
      : result.event?._tag === "Renamed"
        ? refresh(next)
        : { model: next };
  return {
    ...outcome,
    commands: [
      ...(result.commands ?? []).map((command) =>
        Command.map(command, (message) =>
          Message.GotChannelEditorMessage({ message }),
        ),
      ),
      ...(outcome.commands ?? []),
    ],
  };
};

const directMessageDialog = (
  model: Model,
  message: typeof DirectMessageDialog.Message.Type,
): Step => {
  const result = DirectMessageDialog.update(model.directMessageDialog, message);
  if (result.event?._tag === "SessionExpired") return sessionExpired();
  const next = { ...model, directMessageDialog: result.model };
  const recipient = result.event?.recipient;
  if (recipient?.conversationId)
    return navigate(next, recipient.conversationId, "push");
  if (recipient) {
    const selected = { ...next, recipient };
    return model.id === newChatDirectMessage
      ? { model: { ...selected, ready: true } }
      : navigate(selected, newChatDirectMessage, "push");
  }
  return {
    model: next,
    commands:
      result.commands?.map((command) =>
        Command.map(command, (message) =>
          Message.GotDirectMessageDialogMessage({ message }),
        ),
      ) ?? [],
  };
};

const composer = (
  model: Model,
  key: string,
  message: typeof Composer.Message.Type,
): Step => {
  const current = model.active && key === draftKey(model);
  if (!current && message._tag !== "Sent" && message._tag !== "ValidatedImages")
    return { model };
  const previous = model.drafts[key] ?? Composer.initial;
  const result = Composer.update(previous, message, {
    id: message._tag === "Sent" ? message.id : model.id,
    ready: current && model.ready,
    recipient: model.recipient,
    projectBusy: projectBusy(model),
  });
  if (result.event?._tag === "SessionExpired") return sessionExpired();
  const drafts =
    result.model === previous
      ? model.drafts
      : result.model === Composer.initial
        ? forgetDraft(model, key)
        : { ...model.drafts, [key]: result.model };
  const next = { ...model, drafts };
  if (result.event?._tag === "FirstDirectMessageSent") {
    const { id } = result.event;
    const completed = {
      ...next,
      drafts: forgetDraft(next, key),
      recipient:
        model.recipient && key === `new:${model.recipient.id}`
          ? { ...model.recipient, conversationId: id }
          : model.recipient,
    };
    return current ? navigate(completed, id, "replace") : { model: completed };
  }
  const commands = (result.commands ?? []).map((command) =>
    Command.map(command, (message) =>
      Message.GotComposerMessage({ key, message }),
    ),
  );
  if (!current) return { model: next, commands };
  switch (result.event?._tag) {
    case "MessageSent":
    case "RefreshRequested":
      return refresh(next);
    case "StopRequested":
      return update(next, Message.RequestedProjectAction({ action: "stop" }));
    case "ConversationUnavailable":
      return refresh(forgetConversation({ ...next, request: null }));
    default:
      return { model: next, commands };
  }
};

const projectActionFeedback = (model: Model, error: string | null): Model =>
  model.id
    ? composer(model, model.id, Composer.Message.ReportedFeedback({ error }))
        .model
    : model;

export const update = (model: Model, message: Message): Step =>
  Message.match(message, {
    Opened: ({ route }) => {
      const id = route?.id ?? null;
      const next = {
        ...initial,
        active: route !== null,
        id,
        channels: model.channels,
        directMessages: model.directMessages,
        drafts: model.drafts,
        recipient: model.recipient,
        ready: id === newChatDirectMessage && model.recipient !== null,
      };
      if (id === newChatDirectMessage && next.recipient?.conversationId)
        return navigate(next, next.recipient.conversationId, "replace");
      return refresh(next);
    },
    SessionExpired: sessionExpired,
    Changed: ({ id }) =>
      id === null || id === model.id ? refresh(model) : { model },
    HistoryInvalidated: () =>
      refresh({
        ...model,
        request: null,
        olderRequest: null,
        historyInvalidated: true,
      }),
    Loaded: ({
      request,
      channels,
      directMessages,
      history,
      replaceHistory,
    }) => {
      if (model.request !== request) return { model };
      const loaded = {
        ...model,
        channels,
        directMessages,
        request: null,
        loadError: null,
        historyInvalidated: false,
      };
      if (history === "denied") {
        const denied = forgetConversation(loaded);
        return model.queued ? refresh(denied) : openFirstConversation(denied);
      }
      if (
        model.id === null &&
        (channels.length || directMessages.length) &&
        !model.queued &&
        model.channelEditor.mode === null &&
        !model.directMessageDialog.open &&
        !model.directMessageDialog.selected
      )
        return openFirstConversation(loaded);
      const next = history
        ? {
            ...loaded,
            ready: true,
            unavailable: false,
            project: history.project ?? null,
            messages: replaceHistory
              ? history.messages
              : [...model.messages, ...history.messages],
            hasOlder: replaceHistory ? history.hasMore : model.hasOlder,
          }
        : loaded;
      const result: Step = model.queued ? refresh(next) : { model: next };
      return model.id &&
        model.id !== newChatDirectMessage &&
        history?.messages.length
        ? {
            ...result,
            commands: [
              ...(result.commands ?? []),
              scroll.make({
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
        commands: [loadOlder.make({ request, id: model.id, before })],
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
    GotComposerMessage: ({ key, message }) => composer(model, key, message),
    GotChannelEditorMessage: ({ message }) => channelEditor(model, message),
    GotDirectMessageDialogMessage: ({ message }) =>
      directMessageDialog(model, message),
    RequestedProjectAction: ({ action }) => {
      if (
        !Schema.is(ProjectChatId)(model.id) ||
        model.projectAction ||
        Composer.isSending(composerFor(model)) ||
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
          runProjectAction.make({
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
  });

export const Chat = Html.component({
  name: "Chat",
  slots: ["sidebarSwitcher", "compactSwitcher", "projects"],
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ($) => {
    const result = update(initial, Message.Opened({ route: $.props.route }));
    return $.set(result.model).run(...(result.commands ?? []));
  },
  onPropsChange: (props, previous) => {
    if (
      props.route?.id !== previous.route?.id ||
      (props.route === null) !== (previous.route === null)
    )
      return Message.Opened({ route: props.route });
    if (props.historyRevision !== previous.historyRevision)
      return Message.HistoryInvalidated();
    if (props.refreshRevision !== previous.refreshRevision)
      return Message.Changed({ id: null });
  },
  update: ($, message) => {
    const result = update($.model, message);
    const next = $.set(result.model).run(...(result.commands ?? []));
    return result.event ? next.emit(result.event) : next;
  },
  subscriptions: ({ model }) => [
    canStop(model) &&
      Subscription.make("StopChatReply", model.id, () =>
        Stream.fromEventListener<KeyboardEvent>(document, "keydown").pipe(
          Stream.filter((event) => matchesShortcut(event, "ESCAPE")),
          Stream.as(Message.RequestedProjectAction({ action: "stop" })),
        ),
      ),
  ],
  view: (h, model) =>
    h.props.route && model.active
      ? chatView(model, h.props, h)
      : h.div.attr("hidden", ""),
});
