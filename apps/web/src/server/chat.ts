import type { D1Database } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  ChatCandidates,
  ChatChannel,
  ChatChannelId,
  ChatChannels,
  ChatHistory,
  ChatMembers,
  CreateChatChannel,
  PostChatMessage,
  RenameChatChannel,
  chatAuthorPhotoApi,
  chatCandidatesApi,
  chatChannelApi,
  chatChannelsApi,
  chatMemberApi,
  chatMembersApi,
  chatMessagesApi,
  chatPeopleSearchLimit,
} from "../chat-contract.ts";
import { PersonId } from "../people-contract.ts";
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
const authorPhotoNotFound = () => jsonError(404, "Author photo not found.");
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });
const readChannelBody = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(4)),
    Effect.option,
  );
const signInEmail = `(SELECT value FROM oneapp_auth_identifiers
  WHERE subject_id = a.id AND namespace = 'email' AND active = 1
  ORDER BY value LIMIT 1)`;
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
  {
    DB: db,
    PROFILE_PHOTOS: photos,
  }: { DB: D1Database; PROFILE_PHOTOS: WorkerEnv["PROFILE_PHOTOS"] },
  notifyChannel: (channelId: string) => void,
  notifyMemberships: (accountId: string) => void,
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
        SELECT c.id, c.name, CASE WHEN c.owner_id = ?1 THEN 'owner' ELSE 'member' END AS role
        FROM chat_channel_members member
        JOIN chat_channels c ON c.id = member.channel_id
        WHERE member.account_id = ?1
        ORDER BY c.name COLLATE NOCASE, c.id
      `,
        )
        .bind(accountId)
        .all<(typeof ChatChannels.Type)[number]>(),
    );
    return yield* HttpServerResponse.schemaJson(ChatChannels)(results, {
      headers: privateHeaders,
    });
  });

  const forOwner = <E, R>(
    operation: (context: {
      channelId: string;
      ownerId: string;
    }) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    Effect.gen(function* () {
      const { channelId, accountId } = yield* channelParams;
      if (!Schema.is(ChatChannelId)(channelId)) return yield* channelNotFound();
      const channel = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `SELECT c.owner_id AS ownerId FROM chat_channels c
             JOIN chat_channel_members m ON m.channel_id = c.id
             WHERE c.id = ? AND m.account_id = ?`,
          )
          .bind(channelId, accountId)
          .first<{ ownerId: string }>(),
      );
      if (!channel) return yield* channelNotFound();
      if (channel.ownerId !== accountId)
        return yield* jsonError(
          403,
          "Only the channel owner can manage this channel.",
        );
      return yield* operation({ channelId, ownerId: accountId });
    });

  const create = Effect.gen(function* () {
    const ownerId = yield* sessionAccount;
    const input = yield* readChannelBody(CreateChatChannel);
    if (input._tag === "None")
      return yield* jsonError(400, "Enter a channel name.");
    const { id, name } = input.value;
    const channel = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `INSERT INTO chat_channels (id, name, owner_id) VALUES (?1, ?2, ?3)
           ON CONFLICT (id) DO UPDATE SET id = excluded.id WHERE owner_id = ?3
           RETURNING id, name, 'owner' AS role`,
        )
        .bind(id, name, ownerId)
        .first<typeof ChatChannel.Type>(),
    );
    if (!channel)
      return yield* jsonError(409, "Could not allocate that channel.");
    notifyMemberships(ownerId);
    return yield* HttpServerResponse.schemaJson(ChatChannel)(channel, {
      status: 201,
      headers: privateHeaders,
    });
  });

  const rename = forOwner(({ channelId, ownerId }) =>
    Effect.gen(function* () {
      const input = yield* readChannelBody(RenameChatChannel);
      if (input._tag === "None")
        return yield* jsonError(400, "Enter a channel name.");
      yield* Effect.tryPromise(() =>
        db
          .prepare(
            "UPDATE chat_channels SET name = ? WHERE id = ? AND owner_id = ?",
          )
          .bind(input.value.name, channelId, ownerId)
          .run(),
      );
      const accounts = yield* Effect.tryPromise(() =>
        channelAccounts(db, channelId),
      );
      for (const account of accounts) notifyMemberships(account);
      return noContent();
    }),
  );

  const members = forOwner(({ channelId, ownerId }) =>
    Effect.gen(function* () {
      const { results } = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `SELECT a.id, p.name, ${signInEmail} AS email,
              CASE WHEN a.id = ?2 THEN 'owner' ELSE 'member' END AS role
             FROM chat_channel_members m JOIN accounts a ON a.id = m.account_id
             LEFT JOIN people p ON p.account_id = a.id
             WHERE m.channel_id = ?1
             ORDER BY a.id <> ?2, p.name COLLATE NOCASE, email, a.id`,
          )
          .bind(channelId, ownerId)
          .all<(typeof ChatMembers.Type)[number]>(),
      );
      return yield* HttpServerResponse.schemaJson(ChatMembers)(results, {
        headers: privateHeaders,
      });
    }),
  );

  const candidates = forOwner(({ channelId }) =>
    Effect.gen(function* () {
      const { q } = yield* HttpServerRequest.ParsedSearchParams;
      const query = typeof q === "string" ? q.trim() : "";
      if (!query || query.length > chatPeopleSearchLimit)
        return yield* jsonError(400, "Enter a name or email to search for.");
      const { results } = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `WITH eligible AS (
               SELECT a.id, p.name, ${signInEmail} AS email
               FROM accounts a LEFT JOIN people p ON p.account_id = a.id
               WHERE a.active = 1 AND NOT EXISTS (
                 SELECT 1 FROM chat_channel_members m WHERE m.channel_id = ?1 AND m.account_id = a.id
               )
             )
             SELECT id, name, email FROM eligible
             WHERE email IS NOT NULL AND (instr(lower(name), lower(?2)) > 0 OR instr(lower(email), lower(?2)) > 0)
             ORDER BY name COLLATE NOCASE, email, id LIMIT 20`,
          )
          .bind(channelId, query)
          .all<(typeof ChatCandidates.Type)[number]>(),
      );
      return yield* HttpServerResponse.schemaJson(ChatCandidates)(results, {
        headers: privateHeaders,
      });
    }),
  );

  const addMember = forOwner(({ channelId, ownerId }) =>
    Effect.gen(function* () {
      const { accountId } = yield* HttpRouter.params;
      if (accountId === ownerId) return noContent();
      const member = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `INSERT INTO chat_channel_memberships (channel_id, account_id)
             SELECT c.id, a.id FROM chat_channels c JOIN accounts a ON a.id = ?3
             WHERE c.id = ?1 AND c.owner_id = ?2 AND a.active = 1 AND ${signInEmail} IS NOT NULL
             ON CONFLICT (channel_id, account_id) DO UPDATE SET account_id = excluded.account_id
             RETURNING account_id AS id`,
          )
          .bind(channelId, ownerId, accountId)
          .first<{ id: string }>(),
      );
      if (!member)
        return yield* jsonError(404, "Active Orumai user not found.");
      notifyMemberships(member.id);
      return noContent();
    }),
  );

  const removeMember = forOwner(({ channelId, ownerId }) =>
    Effect.gen(function* () {
      const { accountId } = yield* HttpRouter.params;
      if (accountId === ownerId)
        return yield* jsonError(409, "The owner must remain in the channel.");
      const member = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `DELETE FROM chat_channel_memberships
             WHERE channel_id = ?1 AND account_id = ?3
               AND EXISTS (SELECT 1 FROM chat_channels WHERE id = ?1 AND owner_id = ?2)
             RETURNING account_id AS id`,
          )
          .bind(channelId, ownerId, accountId)
          .first<{ id: string }>(),
      );
      if (member) notifyMemberships(member.id);
      return noContent();
    }),
  );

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
          p.name AS authorName, p.photo AS authorPhoto, m.body, m.sent_at AS sentAt
        FROM chat_channel_members member
        LEFT JOIN chat_messages m ON m.channel_id = member.channel_id
          AND ${ascending ? "m.sequence > ?3" : "(?3 IS NULL OR m.sequence < ?3)"}
        LEFT JOIN oneapp_auth_identifiers i
          ON i.subject_id = m.author_id AND i.namespace = 'email' AND i.active = 1
        LEFT JOIN people p ON p.account_id = m.author_id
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

  const authorPhoto = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { channelId, authorId, key } = yield* HttpRouter.params;
    if (!Schema.is(ChatChannelId)(channelId) || !Schema.is(PersonId)(key))
      return yield* authorPhotoNotFound();
    const image = yield* Effect.tryPromise(async () => {
      const permitted = await db
        .prepare(
          `
        SELECT 1 FROM chat_channel_members member
        JOIN people p ON p.account_id = ?3 AND p.photo = ?4
        WHERE member.channel_id = ?1 AND member.account_id = ?2
          AND EXISTS (
            SELECT 1 FROM chat_messages m
            WHERE m.channel_id = member.channel_id AND m.author_id = p.account_id
          )
      `,
        )
        .bind(channelId, accountId, authorId, key)
        .first();
      return permitted ? photos.get(key) : null;
    });
    if (!image) return yield* authorPhotoNotFound();
    return HttpServerResponse.fromWeb(
      new Response(image.body, {
        headers: {
          ...privateHeaders,
          "content-type": "image/jpeg",
          "x-content-type-options": "nosniff",
        },
      }),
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
    HttpRouter.add("POST", chatChannelsApi, handle(http.protect(create))),
    HttpRouter.add(
      "PATCH",
      chatChannelApi(":channelId"),
      handle(http.protect(rename)),
    ),
    HttpRouter.add("GET", chatMembersApi(":channelId"), handle(members)),
    HttpRouter.add("GET", chatCandidatesApi(":channelId"), handle(candidates)),
    HttpRouter.add(
      "PUT",
      chatMemberApi(":channelId", ":accountId"),
      handle(http.protect(addMember)),
    ),
    HttpRouter.add(
      "DELETE",
      chatMemberApi(":channelId", ":accountId"),
      handle(http.protect(removeMember)),
    ),
    HttpRouter.add("GET", chatMessagesApi(":channelId"), handle(history)),
    HttpRouter.add(
      "GET",
      chatAuthorPhotoApi(":channelId", ":authorId", ":key"),
      handle(authorPhoto),
    ),
    HttpRouter.add(
      "POST",
      chatMessagesApi(":channelId"),
      handle(http.protect(post)),
    ),
  );
};
