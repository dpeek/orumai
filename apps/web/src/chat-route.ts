import { Option, Schema } from "effect";
import { Route } from "effect/ui";
import {
  ChatConversationId,
  chatPath,
  newChatDirectMessage,
} from "./chat-contract.ts";

const ChatRoute = Route.union({
  List: Route.make(chatPath),
  Conversation: Route.make(`${chatPath}/:id`, {
    params: {
      id: Schema.Union([
        ChatConversationId,
        Schema.Literal(newChatDirectMessage),
      ]),
    },
  }),
});

export const chatRouteFor = (pathname: string) =>
  Option.match(ChatRoute.parse(pathname.replace(/\/$/u, "")), {
    onNone: () => null,
    onSome: (route) => ({
      id: route._tag === "Conversation" ? route.params.id : null,
    }),
  });

export const chatConversationPath = (id: string) =>
  ChatRoute.Conversation.href({ params: { id } });
