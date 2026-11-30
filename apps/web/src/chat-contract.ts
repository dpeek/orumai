import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { PersonId } from "./people-contract.ts";

export const chatPath = `${workspacePath}/chat`;
export const chatChannelPath = (id: string) => `${chatPath}/${id}`;
export const chatChannelsApi = "/api/chat/channels";
export const chatChannelApi = (id: string) =>
  `${chatChannelsApi}/${id}` as const;
export const chatMessagesApi = (id: string) =>
  `${chatChannelApi(id)}/messages` as const;
export const chatMembersApi = (id: string) =>
  `${chatChannelApi(id)}/members` as const;
export const chatMemberApi = (id: string, accountId: string) =>
  `${chatMembersApi(id)}/${accountId}` as const;
export const chatCandidatesApi = (id: string) =>
  `${chatChannelApi(id)}/candidates` as const;
export const chatAuthorPhotoApi = (id: string, authorId: string, key: string) =>
  `${chatChannelApi(id)}/authors/${authorId}/photo/${key}` as const;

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

const ChatChannelRole = Schema.Literals(["owner", "member"]);
export const ChatChannel = Schema.Struct({
  id: ChatChannelId,
  name: Schema.String,
  role: ChatChannelRole,
});
export const ChatChannels = Schema.Array(ChatChannel);
export const chatChannelNameLimit = 100;
export const ChatChannelName = Schema.Trim.pipe(
  Schema.check(Schema.isMinLength(1), Schema.isMaxLength(chatChannelNameLimit)),
);
export const RenameChatChannel = Schema.Struct({ name: ChatChannelName });
export const CreateChatChannel = Schema.Struct({
  id: ChatChannelId,
  ...RenameChatChannel.fields,
});
export const chatPeopleSearchLimit = 254;
const ChatUser = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
});
export const ChatCandidates = Schema.Array(ChatUser);
export const ChatMembers = Schema.Array(
  Schema.Struct({ ...ChatUser.fields, role: ChatChannelRole }),
);
export const ChatMessage = Schema.Struct({
  sequence: Schema.Int,
  authorId: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  authorName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  authorPhoto: Schema.optionalKey(Schema.NullOr(PersonId)),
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
