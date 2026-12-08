import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import {
  ProjectChatId,
  ProjectChatImage,
  ProjectChatRevision,
  ProjectChatState,
  projectChatImageLimit,
} from "./project-chat-contract.ts";
import { ItemId } from "./items-contract.ts";
import { PersonId } from "./people-contract.ts";

export const chatPath = `${workspacePath}/chat`;
export const chatConversationPath = (id: string) => `${chatPath}/${id}`;
export const newChatDirectMessage = "new";
export const chatChannelsApi = "/api/chat/channels";
export const chatChannelApi = (id: string) =>
  `${chatChannelsApi}/${id}` as const;
export const chatDirectMessagesApi = "/api/chat/direct-messages";
export const chatDirectMessageLookupApi = `${chatDirectMessagesApi}/lookup`;
export const chatFirstDirectMessageApi = `${chatDirectMessagesApi}/messages`;
const chatConversationApi = (id: string) =>
  `/api/chat/conversations/${id}` as const;
export const chatMessagesApi = (id: string) =>
  `${chatConversationApi(id)}/messages` as const;
export const chatMembersApi = (id: string) =>
  `${chatChannelApi(id)}/members` as const;
export const chatMemberApi = (id: string, accountId: string) =>
  `${chatMembersApi(id)}/${accountId}` as const;
export const chatCandidatesApi = (id: string) =>
  `${chatChannelApi(id)}/candidates` as const;
export const chatAuthorPhotoApi = (id: string, authorId: string, key: string) =>
  `${chatConversationApi(id)}/authors/${authorId}/photo/${key}` as const;

export const ChatChannelId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
);
export const ChatConversationId = Schema.Union([ChatChannelId, ProjectChatId]);
export const ChatSelection = Schema.NullOr(
  Schema.Union([ChatConversationId, Schema.Literal(newChatDirectMessage)]),
);
export const chatRouteFor = (pathname: string) => {
  const path = pathname.replace(/\/$/u, "");
  if (path === chatPath) return { id: null };
  const id = path.slice(chatPath.length + 1);
  return path.startsWith(`${chatPath}/`) && Schema.is(ChatSelection)(id)
    ? { id }
    : null;
};

const ChatChannelRole = Schema.Literals(["owner", "member"]);
export const ChatChannel = Schema.Struct({
  id: ChatChannelId,
  name: Schema.String,
  role: ChatChannelRole,
});
export const ChatChannels = Schema.Array(
  Schema.Union([
    ChatChannel,
    Schema.Struct({
      id: ProjectChatId,
      name: Schema.String,
      role: Schema.Literal("project"),
    }),
  ]),
);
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
export const ChatDirectMessage = Schema.Struct({
  id: ChatConversationId,
  peer: ChatUser,
});
export const ChatDirectMessages = Schema.Array(ChatDirectMessage);
export const ChatDirectRecipient = Schema.Struct({
  ...ChatUser.fields,
  email: Schema.String,
  conversationId: Schema.NullOr(ChatConversationId),
});
export const ChatDirectMessageLookup = Schema.NullOr(ChatDirectRecipient);
export const ChatDirectMessageEmail = Schema.String.check(
  Schema.isMaxLength(chatPeopleSearchLimit),
);
export const ChatMessage = Schema.Struct({
  sequence: Schema.Int,
  authorId: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  authorName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  authorPhoto: Schema.optionalKey(Schema.NullOr(PersonId)),
  body: Schema.String,
  images: Schema.optionalKey(Schema.Array(ProjectChatImage)),
  revision: Schema.optionalKey(ProjectChatRevision),
  sentAt: Schema.Int,
});
export const ChatHistory = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  project: Schema.optionalKey(ProjectChatState),
});

export const chatMessageLimit = 4000;
export const PostChatMessage = Schema.Struct({
  requestId: Schema.String.check(Schema.isUUID(4)),
  body: Schema.Trim.pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(chatMessageLimit)),
  ),
});
export const PostProjectChatMessage = Schema.Struct({
  requestId: PostChatMessage.fields.requestId,
  body: Schema.Trim.pipe(Schema.check(Schema.isMaxLength(chatMessageLimit))),
  imageIds: Schema.optionalKey(
    Schema.Array(ItemId).check(Schema.isMaxLength(projectChatImageLimit)),
  ),
}).check(
  Schema.makeFilter(({ body, imageIds }) => !!body || !!imageIds?.length),
);
export const PostFirstDirectMessage = Schema.Struct({
  ...PostChatMessage.fields,
  recipientId: Schema.String,
  email: ChatDirectMessageEmail,
});
export const FirstDirectMessageResult = Schema.Struct({
  id: ChatConversationId,
});

export const chatHistoryInvalidated = "chat-history-invalidated";
export const chatMembershipsChanged = "chat-memberships-changed";
export const chatChannelChanged = (id: string) => `chat-channel:${id}` as const;
export const isChatChannelChange = (
  value: unknown,
): value is ReturnType<typeof chatChannelChanged> =>
  typeof value === "string" &&
  value.startsWith("chat-channel:") &&
  Schema.is(ChatConversationId)(value.slice("chat-channel:".length));
export const changedChatChannel = (
  change: ReturnType<typeof chatChannelChanged>,
) => change.slice("chat-channel:".length);
