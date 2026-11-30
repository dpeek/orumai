import { workspacePath } from "@orumai/core";
import { Schema } from "effect";

export const chatPath = `${workspacePath}/chat`;
export const chatChannelPath = (id: string) => `${chatPath}/${id}`;
export const chatChannelsApi = "/api/chat/channels";
export const chatMessagesApi = (id: string) =>
  `${chatChannelsApi}/${id}/messages` as const;

export const ChatChannelId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
);
export const chatRouteFor = (pathname: string) => {
  const path = pathname.replace(/\/$/u, "");
  if (path === chatPath) return { id: null };
  const id = path.slice(chatPath.length + 1);
  return path.startsWith(`${chatPath}/`) && Schema.is(ChatChannelId)(id)
    ? { id }
    : null;
};

export const ChatChannel = Schema.Struct({
  id: ChatChannelId,
  name: Schema.String,
  teamId: Schema.String,
  teamName: Schema.String,
});
export const ChatChannels = Schema.Array(ChatChannel);
export const ChatMessage = Schema.Struct({
  sequence: Schema.Int,
  authorId: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  body: Schema.String,
  sentAt: Schema.Int,
});
export const ChatHistory = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
});

export const chatMessageLimit = 4000;
export const PostChatMessage = Schema.Struct({
  requestId: Schema.String.check(Schema.isUUID(4)),
  body: Schema.Trim.pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(chatMessageLimit)),
  ),
});

export const chatMembershipsChanged = "chat-memberships-changed";
export const chatChannelChanged = (id: string) => `chat-channel:${id}` as const;
export const isChatChannelChange = (
  value: unknown,
): value is ReturnType<typeof chatChannelChanged> =>
  typeof value === "string" &&
  value.startsWith("chat-channel:") &&
  Schema.is(ChatChannelId)(value.slice("chat-channel:".length));
export const changedChatChannel = (
  change: ReturnType<typeof chatChannelChanged>,
) => change.slice("chat-channel:".length);
