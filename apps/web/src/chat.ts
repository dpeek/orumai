import {
  alert,
  bubble,
  button,
  chatIconPaths,
  empty,
  field,
  message,
  outlineIcon,
  sidebarClassNames,
  sidebarItemClassName,
  textarea,
} from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import {
  ChatChannelId,
  ChatChannels,
  ChatHistory,
  ChatMessage,
  chatChannelPath,
  chatChannelsApi,
  chatMessageLimit,
  chatMessagesApi,
  chatPath,
} from "./chat-contract.ts";
import { settingsSectionPath } from "./settings-route.ts";
import { screenHeader, screenHeaderBack } from "./workspace.ts";

const Selection = Schema.NullOr(ChatChannelId);
const HistoryResult = Schema.Union([ChatHistory, Schema.Literal("denied")]);

export const Model = Schema.Struct({
  id: Selection,
  channels: Schema.NullOr(ChatChannels),
  messages: Schema.Array(ChatMessage),
  ready: Schema.Boolean,
  hasOlder: Schema.Boolean,
  unavailable: Schema.Boolean,
  request: Schema.NullOr(Schema.String),
  queued: Schema.Boolean,
  olderRequest: Schema.NullOr(Schema.String),
  sending: Schema.Boolean,
  draft: Schema.String,
  draftId: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  sendError: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  id: null,
  channels: null,
  messages: [],
  ready: false,
  hasOlder: false,
  unavailable: false,
  request: null,
  queued: false,
  olderRequest: null,
  sending: false,
  draft: "",
  draftId: null,
  loadError: null,
  sendError: null,
};

export const Message = defineMessageUnion({
  Opened: { id: Selection },
  Changed: { id: Selection },
  Loaded: {
    request: Schema.String,
    channels: ChatChannels,
    history: Schema.NullOr(HistoryResult),
  },
  LoadFailed: { request: Schema.String },
  RequestedOlder: {},
  LoadedOlder: { request: Schema.String, history: HistoryResult },
  EditedDraft: { value: Schema.String },
  Submitted: {},
  Sent: {
    id: ChatChannelId,
    request: Schema.String,
    result: Schema.Literals(["sent", "denied", "failed"]),
  },
  Scrolled: {},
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
    id: Selection,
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
          if (!page.hasMore || !last) return { messages, hasMore: false };
          cursor = last.sequence;
        }
      };
      const [channels, history] = await Promise.all([
        getChannels(),
        getMessages(),
      ]);
      return Message.Loaded({ request, channels, history });
    }).pipe(Effect.orElseSucceed(() => Message.LoadFailed({ request }))),
});

const loadOlder = Command.define("LoadOlderChat", {
  args: { request: Schema.String, id: ChatChannelId, before: Schema.Int },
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
  args: { id: ChatChannelId, request: Schema.String, body: Schema.String },
  messages: [Message.Sent],
  execute: ({ id, request, body }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(chatMessagesApi(id), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify({ requestId: request, body }),
        signal,
      });
      const result = response.ok
        ? "sent"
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

const scroll = Command.define("ScrollChatHistory", {
  args: { id: ChatChannelId, previous: Schema.NullOr(Schema.Int) },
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
        id: model.id,
        after: model.ready ? (model.messages.at(-1)?.sequence ?? 0) : null,
      }),
    ],
  };
};

const forgetChannel = (model: Model): Model => ({
  ...initial,
  id: model.id,
  unavailable: true,
  channels: model.channels?.filter(({ id }) => id !== model.id) ?? null,
  request: model.request,
  queued: model.queued,
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    Opened: ({ id }) => refresh({ ...initial, id, channels: model.channels }),
    Changed: ({ id }) =>
      id === null || id === model.id ? refresh(model) : { model },
    Loaded: ({ request, channels, history }) => {
      if (model.request !== request) return { model };
      const loaded = { ...model, channels, request: null, loadError: null };
      if (
        history === "denied" ||
        (model.id && !channels.some(({ id }) => id === model.id))
      ) {
        const denied = forgetChannel(loaded);
        return model.queued ? refresh(denied) : { model: denied };
      }
      const next = history
        ? {
            ...loaded,
            ready: true,
            unavailable: false,
            messages: [...model.messages, ...history.messages],
            hasOlder: model.ready ? model.hasOlder : history.hasMore,
          }
        : loaded;
      const result = model.queued ? refresh(next) : { model: next };
      return model.id && history?.messages.length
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
      if (!model.id || !before || model.olderRequest || !model.hasOlder)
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
          ? refresh(forgetChannel({ ...model, request: null }))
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
    Submitted: () => {
      const body = model.draft.trim();
      if (
        !model.id ||
        !model.ready ||
        model.sending ||
        !body ||
        body.length > chatMessageLimit
      )
        return { model };
      const request = model.draftId ?? crypto.randomUUID();
      return {
        model: { ...model, draftId: request, sending: true, sendError: null },
        commands: [send({ id: model.id, request, body })],
      };
    },
    Sent: ({ id, request, result }) => {
      if (model.id !== id || model.draftId !== request) return { model };
      if (result === "denied")
        return refresh(forgetChannel({ ...model, request: null }));
      if (result === "failed")
        return {
          model: {
            ...model,
            sending: false,
            sendError: "Could not send your message. Try again.",
          },
        };
      return refresh({ ...model, draft: "", draftId: null, sending: false });
    },
    Scrolled: () => ({ model }),
  });

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const channelsView = (model: Model, h: HtmlBuilder<Message>) => {
  const teams = Map.groupBy(model.channels ?? [], ({ teamId }) => teamId);
  return h.nav(
    [h.Class("chat-channels"), h.AriaLabel("Channels")],
    [
      model.id === null ? loadFeedback(model.loadError, h) : h.empty,
      model.channels === null && !model.loadError
        ? h.p(
            [h.Class("chat-placeholder"), h.Role("status")],
            ["Loading channels…"],
          )
        : h.empty,
      ...Array.from(teams, ([id, channels]) =>
        h.section(
          [h.Key(id)],
          [
            h.h2([], [channels[0]!.teamName]),
            h.ul(
              [h.Class(sidebarClassNames.list)],
              channels.map((channel) =>
                h.li(
                  [h.Key(channel.id)],
                  [
                    h.a(
                      [
                        h.Href(chatChannelPath(channel.id)),
                        h.DataAttribute("slot", "navigation-link"),
                        h.Class(sidebarItemClassName(channel.id === model.id)),
                        ...(channel.id === model.id
                          ? [h.AriaCurrent("page")]
                          : []),
                      ],
                      [`#${channel.name}`],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
      model.channels?.length === 0
        ? h.div(
            [h.Class("chat-empty")],
            [
              h.p([], ["Join or create a team to start chatting."]),
              h.a([h.Href(settingsSectionPath("teams"))], ["Settings → Teams"]),
            ],
          )
        : h.empty,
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
        : h.ol(
            [h.Class("chat-messages"), h.Role("list")],
            model.messages.map(
              ({ authorId, authorEmail, body, sentAt, sequence }) => {
                const date = new Date(sentAt);
                const author =
                  authorId === accountId
                    ? "You"
                    : (authorEmail ?? "Team member");
                return h.li(
                  [
                    h.Key(String(sequence)),
                    h.Id(`chat-message-${id}-${sequence}`),
                  ],
                  [
                    message(
                      {
                        author,
                        timestamp: h.time(
                          [h.Datetime(date.toISOString())],
                          [dateTime.format(date)],
                        ),
                        content: bubble(body, h),
                      },
                      h,
                    ),
                  ],
                );
              },
            ),
          ),
    ],
  );

const composer = (model: Model, h: HtmlBuilder<Message>) =>
  h.form(
    [h.Class("chat-composer"), h.OnSubmit(Message.Submitted())],
    [
      alert(
        { message: model.sendError, severity: "error", announcement: "alert" },
        h,
      ),
      field(
        "Message",
        textarea(
          [
            h.Rows(2),
            h.Maxlength(chatMessageLimit),
            h.Value(model.draft),
            h.Readonly(model.sending),
            h.OnInput((value) => Message.EditedDraft({ value })),
          ],
          h,
        ),
        h,
      ),
      button(
        {
          type: "submit",
          disabled: model.sending || !model.draft.trim(),
          focusableWhenDisabled: true,
          children: [model.sending ? "Sending…" : "Send"],
        },
        h,
      ),
    ],
  );

const threadContent = (
  model: Model,
  accountId: string,
  h: HtmlBuilder<Message>,
) => {
  if (model.unavailable)
    return h.p(
      [h.Class("chat-placeholder"), h.Role("status")],
      ["This channel is unavailable."],
    );
  if (model.id === null)
    return model.channels?.length
      ? h.p(
          [h.Class("chat-placeholder")],
          ["Choose a channel to start chatting."],
        )
      : h.empty;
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

export const view = Submodel.defineView<Model, Message, { accountId: string }>(
  (model, { accountId }, h) => {
    const channel = model.channels?.find(({ id }) => id === model.id);
    return h.div(
      [
        h.Class("workspace chat-workspace"),
        h.DataAttribute("channel-open", String(model.id !== null)),
      ],
      [
        screenHeader({ title: "Chat", className: "chat-title" }, h),
        channelsView(model, h),
        screenHeader(
          {
            pane: "detail",
            title: channel ? `#${channel.name}` : "Chat",
            className: "chat-channel-title",
            navigation: [
              screenHeaderBack(
                { href: chatPath, label: "Back to channels" },
                h,
              ),
            ],
            endControls: channel
              ? [
                  h.span(
                    [h.Class("chat-team-name"), h.Title(channel.teamName)],
                    [channel.teamName],
                  ),
                ]
              : [],
          },
          h,
        ),
        h.section(
          [
            h.Class("chat-thread"),
            h.AriaLabel(
              channel
                ? `#${channel.name} in ${channel.teamName}`
                : "Conversation",
            ),
          ],
          [
            model.id !== null ? loadFeedback(model.loadError, h) : h.empty,
            threadContent(model, accountId, h),
          ],
        ),
      ],
    );
  },
);
