import type { D1Database } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ChatChannelId,
  ChatChannels,
  ChatHistory,
  PostChatMessage,
  chatChannelsApi,
  chatMessagesApi,
} from "../chat-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";

export const channelAccounts = async (db: D1Database, channelId: string) => {
  const { results } = await db
    .prepare(
      "SELECT account_id AS id FROM chat_channel_members WHERE channel_id = ?",
    )
    .bind(channelId)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

export const canReadChannel = async (
  db: D1Database,
  channelId: string,
  accountId: string,
) =>
  (await db
    .prepare(
      "SELECT 1 FROM chat_channel_members WHERE channel_id = ? AND account_id = ?",
    )
    .bind(channelId, accountId)
    .first()) !== null;

const pageSize = 50;
const channelNotFound = () => jsonError(404, "Channel not found.");
const sessionAccount = Effect.gen(function* () {
  const auth = yield* AppAuth;
  return (yield* auth.requireSession).subjectId;
});

const channelParams = Effect.gen(function* () {
  const accountId = yield* sessionAccount;
  const { channelId } = yield* HttpRouter.params;
  return { accountId, channelId };
});

const cursorValue = (value: string) =>
  /^\d+$/u.test(value) && Number.isSafeInteger(Number(value));

export const chatRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
  notifyChannel: (channelId: string) => void,
) => {
  const handle = <E, R>(
    effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    effect.pipe(
      Effect.catch((error) => {
        const failure: unknown = error;
        const tag =
          typeof failure === "object" && failure !== null && "_tag" in failure
            ? failure._tag
            : null;
        if (tag === "AuthenticationRequired")
          return jsonError(401, "Sign in required.");
        if (tag === "HookDenied") return jsonError(403, "Request not allowed.");
        return jsonError(503, "Chat is unavailable. Try again.");
      }),
      Effect.withTracerEnabled(false),
    );

  const list = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT c.id, c.name, t.id AS teamId, t.name AS teamName
        FROM chat_channel_members member
        JOIN chat_channels c ON c.id = member.channel_id
        JOIN teams t ON t.id = c.team_id
        WHERE member.account_id = ?
        ORDER BY t.name COLLATE NOCASE, t.id, c.name COLLATE NOCASE, c.id
      `,
        )
        .bind(accountId)
        .all<(typeof ChatChannels.Type)[number]>(),
    );
    return yield* HttpServerResponse.schemaJson(ChatChannels)(results, {
      headers: privateHeaders,
    });
  });

  const history = Effect.gen(function* () {
    const { accountId, channelId } = yield* channelParams;
    if (!Schema.is(ChatChannelId)(channelId)) return yield* channelNotFound();
    const query = yield* HttpServerRequest.ParsedSearchParams;
    const { before, after } = query;
    if (
      (before !== undefined &&
        (typeof before !== "string" || !cursorValue(before))) ||
      (after !== undefined &&
        (typeof after !== "string" || !cursorValue(after))) ||
      (before !== undefined && after !== undefined)
    )
      return yield* jsonError(400, "Invalid message cursor.");
    const ascending = after !== undefined;
    // The left join distinguishes an empty page from a missing membership.
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT m.sequence, m.author_id AS authorId, i.value AS authorEmail,
          m.body, m.sent_at AS sentAt
        FROM chat_channel_members member
        LEFT JOIN chat_messages m ON m.channel_id = member.channel_id
          AND ${ascending ? "m.sequence > ?3" : "(?3 IS NULL OR m.sequence < ?3)"}
        LEFT JOIN oneapp_auth_identifiers i
          ON i.subject_id = m.author_id AND i.namespace = 'email' AND i.active = 1
        WHERE member.channel_id = ?1 AND member.account_id = ?2
        ORDER BY m.sequence ${ascending ? "ASC" : "DESC"}
        LIMIT ?4
      `,
        )
        .bind(channelId, accountId, after ?? before ?? null, pageSize + 1)
        .all<(typeof ChatHistory.Type.messages)[number] | { sequence: null }>(),
    );
    if (!results.length) return yield* channelNotFound();
    const messages = results
      .slice(0, pageSize)
      .filter((row) => row.sequence !== null);
    if (!ascending) messages.reverse();
    return yield* HttpServerResponse.schemaJson(ChatHistory)(
      { messages, hasMore: results.length > pageSize },
      { headers: privateHeaders },
    );
  });

  const post = Effect.gen(function* () {
    const { accountId, channelId } = yield* channelParams;
    if (!Schema.is(ChatChannelId)(channelId)) return yield* channelNotFound();
    const input = yield* HttpServerRequest.schemaBodyJson(PostChatMessage).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(32),
      ),
      Effect.option,
    );
    if (input._tag === "None")
      return yield* jsonError(400, "Enter a valid message.");
    // Authorization, cursor assignment, and deduplication run in one write.
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        INSERT INTO chat_messages (channel_id, sequence, author_id, request_id, body, sent_at)
        SELECT member.channel_id,
          1 + COALESCE((SELECT MAX(sequence) FROM chat_messages WHERE channel_id = ?1), 0),
          member.account_id, ?3, ?4, ?5
        FROM chat_channel_members member
        WHERE member.channel_id = ?1 AND member.account_id = ?2
        ON CONFLICT (channel_id, author_id, request_id) DO NOTHING
        RETURNING sequence
      `,
        )
        .bind(
          channelId,
          accountId,
          input.value.requestId,
          input.value.body,
          Date.now(),
        )
        .all<{ sequence: number }>(),
    );
    if (results.length) notifyChannel(channelId);
    else if (
      !(yield* Effect.tryPromise(() =>
        canReadChannel(db, channelId, accountId),
      ))
    )
      return yield* channelNotFound();
    return HttpServerResponse.empty({
      status: results.length ? 201 : 204,
      headers: privateHeaders,
    });
  });

  return Layer.mergeAll(
    HttpRouter.add("GET", chatChannelsApi, handle(list)),
    HttpRouter.add("GET", chatMessagesApi(":channelId"), handle(history)),
    HttpRouter.add(
      "POST",
      chatMessagesApi(":channelId"),
      handle(http.protect(post)),
    ),
  );
};
