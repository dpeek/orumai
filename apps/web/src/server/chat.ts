import { taskRunnerScope } from "@orumai/core/cli-auth";
import type { D1Database } from "@cloudflare/workers-types";
import { Schema as AuthSchema } from "@yielded/auth";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  ChatCandidates,
  ChatChannel,
  ChatChannelId,
  ChatChannels,
  ChatConversationId,
  ChatDirectMessageEmail,
  ChatDirectMessageLookup,
  ChatDirectMessages,
  ChatHistory,
  ChatMembers,
  CreateChatChannel,
  FirstDirectMessageResult,
  PostChatMessage,
  PostFirstDirectMessage,
  PostProjectChatMessage,
  RenameChatChannel,
  chatAuthorPhotoApi,
  chatCandidatesApi,
  chatChannelApi,
  chatChannelsApi,
  chatDirectMessageLookupApi,
  chatDirectMessagesApi,
  chatFirstDirectMessageApi,
  chatMemberApi,
  chatMembersApi,
  chatMessagesApi,
  chatPeopleSearchLimit,
} from "../chat-contract.ts";
import {
  ProjectChatAction,
  ProjectChatBatch,
  ProjectChatClaimInput,
  ProjectChatId,
  ProjectChatImageLease,
  projectChatActionApi,
  projectChatClaimApi,
  projectChatEventsApi,
  projectChatImageApi,
  projectChatRunnerImageApi,
  projectChatRunnerUploadApi,
  projectChatStageImageApi,
} from "../project-chat-contract.ts";
import {
  canReadProjectAuthorPhoto,
  canReadProjectChat,
  changeProjectChat,
  claimProjectChat,
  listProjectChannels,
  nextProjectChat,
  postProjectMessage,
  readProjectHistory,
  updateProjectChat,
} from "./project-chat-store.ts";
import { requireCliScope } from "./cli-tokens.ts";
import { PersonId } from "../people-contract.ts";
import { jsonError, privateHeaders, readFileName } from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";
import { fileNameHeader } from "../files-contract.ts";
import { invalidImage } from "../image-upload.ts";
import { ItemId } from "../items-contract.ts";
import { readImageUpload } from "./image-upload.ts";
import {
  readProjectChatImage,
  replyImageRequest,
  stageProjectChatImage,
} from "./project-chat-images.ts";

export const conversationAccounts = async (
  db: D1Database,
  conversationId: string,
) => {
  const { results } = await db
    .prepare(
      "SELECT account_id AS id FROM chat_conversation_members WHERE conversation_id = ?",
    )
    .bind(conversationId)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

export const canReadConversation = async (
  db: D1Database,
  conversationId: string,
  accountId: string,
) =>
  Schema.is(ProjectChatId)(conversationId)
    ? canReadProjectChat(db, conversationId, accountId)
    : (await db
        .prepare(
          "SELECT 1 FROM chat_conversation_members WHERE conversation_id = ? AND account_id = ?",
        )
        .bind(conversationId, accountId)
        .first()) !== null;

const pageSize = 50;
const channelNotFound = () => jsonError(404, "Channel not found.");
const conversationNotFound = () => jsonError(404, "Conversation not found.");
const authorPhotoNotFound = () => jsonError(404, "Author photo not found.");
const screenshotNotFound = () => jsonError(404, "Screenshot not found.");
const screenshotResponse = ({
  object,
  mediaType,
}: NonNullable<Awaited<ReturnType<typeof readProjectChatImage>>>) =>
  HttpServerResponse.fromWeb(
    new Response(object.body as unknown as ReadableStream<Uint8Array>, {
      headers: {
        ...privateHeaders,
        "content-type": mediaType,
        "content-length": String(object.size),
        "x-content-type-options": "nosniff",
      },
    }),
  );
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });
const readBody = <A>(schema: Schema.Decoder<A>, maxKiB = 4) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(maxKiB),
    ),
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

const conversationParams = Effect.gen(function* () {
  const accountId = yield* sessionAccount;
  const { conversationId } = yield* HttpRouter.params;
  return { accountId, conversationId };
});

const cursorValue = (value: string) =>
  /^\d+$/u.test(value) && Number.isSafeInteger(Number(value));

// SQLite's binary ordering gives the pair the same key in either direction.
const pairKey =
  "participant_one_id = min(?1, ?2) AND participant_two_id = max(?1, ?2)";
const normalizeEmail = Schema.decodeUnknownOption(AuthSchema.Email);

// Authorization, cursor assignment, and deduplication run in one write.
const writeMessage = (
  db: D1Database,
  target: { conversationId: string } | { recipientId: string },
  accountId: string,
  input: typeof PostChatMessage.Type,
) => {
  const byId = "conversationId" in target;
  return db
    .prepare(
      `
    INSERT INTO chat_messages (conversation_id, sequence, author_id, request_id, body, sent_at)
    SELECT member.conversation_id,
      1 + (SELECT last_sequence FROM chat_conversations WHERE id = member.conversation_id),
      member.account_id, ?3, ?4, ?5
    FROM chat_conversation_members member
    WHERE member.conversation_id = ${
      byId ? "?1" : `(SELECT id FROM chat_conversations WHERE ${pairKey})`
    } AND member.account_id = ?2
    ON CONFLICT (conversation_id, author_id, request_id) DO NOTHING
    RETURNING sequence
  `,
    )
    .bind(
      byId ? target.conversationId : target.recipientId,
      accountId,
      input.requestId,
      input.body,
      Date.now(),
    );
};

export const chatRoutes = (
  http: ReturnType<typeof authHttp>,
  {
    DB: db,
    PROFILE_PHOTOS: photos,
    FILE_UPLOADS: files,
  }: { DB: D1Database } & Pick<WorkerEnv, "PROFILE_PHOTOS" | "FILE_UPLOADS">,
  notifyConversation: (conversationId: string) => void,
  notifyMemberships: (accountId: string) => void,
  notifyProject?: (id: string, wakeRunner: boolean) => void,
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
        if (tag === "AuthenticationRequired" || tag === "InvalidCliToken")
          return jsonError(401, "Sign in required.");
        if (tag === "HookDenied" || tag === "InsufficientCliScope")
          return jsonError(403, "Request not allowed.");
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
    const projects = yield* Effect.tryPromise(() =>
      listProjectChannels(db, accountId),
    );
    return yield* HttpServerResponse.schemaJson(ChatChannels)(
      [...results, ...projects],
      {
        headers: privateHeaders,
      },
    );
  });

  const listDirectMessages = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT c.id, a.id AS peerId, p.name, ${signInEmail} AS email
        FROM chat_conversations c
        JOIN accounts a ON a.id = CASE
          WHEN c.participant_one_id = ?1 THEN c.participant_two_id
          ELSE c.participant_one_id END
        LEFT JOIN people p ON p.account_id = a.id
        WHERE c.participant_one_id = ?1 OR c.participant_two_id = ?1
        ORDER BY coalesce(p.name, email) COLLATE NOCASE, c.id
      `,
        )
        .bind(accountId)
        .all<{
          id: string;
          peerId: string;
          name: string | null;
          email: string | null;
        }>(),
    );
    return yield* HttpServerResponse.schemaJson(ChatDirectMessages)(
      results.map(({ id, peerId, name, email }) => ({
        id,
        peer: { id: peerId, name, email },
      })),
      { headers: privateHeaders },
    );
  });

  const lookupDirectRecipient = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const input = yield* readBody(
      Schema.Struct({ email: ChatDirectMessageEmail }),
    );
    if (input._tag === "None")
      return yield* jsonError(400, "Enter an account email address.");
    const email = normalizeEmail(input.value.email);
    const recipient =
      email._tag === "Some"
        ? yield* Effect.tryPromise(() =>
            db
              .prepare(
                `
            SELECT a.id, p.name, i.value AS email, c.id AS conversationId
            FROM oneapp_auth_identifiers i
            JOIN accounts a ON a.id = i.subject_id
            LEFT JOIN people p ON p.account_id = a.id
            LEFT JOIN chat_conversations c
              ON c.participant_one_id = min(a.id, ?1)
              AND c.participant_two_id = max(a.id, ?1)
            WHERE i.namespace = 'email' AND i.value = ?2 AND i.active = 1
              AND a.active = 1 AND a.id <> ?1
          `,
              )
              .bind(accountId, email.value)
              .first<NonNullable<typeof ChatDirectMessageLookup.Type>>(),
          )
        : null;
    return yield* HttpServerResponse.schemaJson(ChatDirectMessageLookup)(
      recipient,
      { headers: privateHeaders },
    );
  });

  const postFirstDirectMessage = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const input = yield* readBody(PostFirstDirectMessage, 32);
    if (input._tag === "None")
      return yield* jsonError(400, "Enter a valid message and recipient.");
    const { recipientId } = input.value;
    const email = normalizeEmail(input.value.email);
    if (email._tag === "None" || recipientId === accountId)
      return yield* conversationNotFound();

    // The batch commits the conversation and its first message together.
    const [created, posted, selected] = yield* Effect.tryPromise(() =>
      db.batch<{ id?: string; sequence?: number }>([
        db
          .prepare(
            `
          INSERT INTO chat_conversations (id, participant_one_id, participant_two_id)
          SELECT ?3, min(?1, ?2), max(?1, ?2)
          FROM accounts a JOIN oneapp_auth_identifiers i ON i.subject_id = a.id
          WHERE a.id = ?1 AND a.active = 1
            AND i.namespace = 'email' AND i.value = ?4 AND i.active = 1
          ON CONFLICT (participant_one_id, participant_two_id) DO NOTHING
          RETURNING id
        `,
          )
          .bind(
            recipientId,
            accountId,
            crypto.randomUUID().replaceAll("-", ""),
            email.value,
          ),
        writeMessage(db, { recipientId }, accountId, input.value),
        db
          .prepare(`SELECT id FROM chat_conversations WHERE ${pairKey}`)
          .bind(recipientId, accountId),
      ]),
    );
    const id = selected?.results[0]?.id;
    if (!id) return yield* conversationNotFound();
    if (created?.results.length) {
      notifyMemberships(accountId);
      notifyMemberships(recipientId);
    } else if (posted?.results.length) {
      notifyConversation(id);
    }
    return yield* HttpServerResponse.schemaJson(FirstDirectMessageResult)(
      { id },
      { status: posted?.results.length ? 201 : 200, headers: privateHeaders },
    );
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
    const input = yield* readBody(CreateChatChannel);
    if (input._tag === "None")
      return yield* jsonError(400, "Enter a channel name.");
    const { id, name } = input.value;
    const [created] = yield* Effect.tryPromise(() =>
      db.batch<typeof ChatChannel.Type>([
        db
          .prepare(
            `INSERT INTO chat_channels (id, name, owner_id)
           SELECT ?1, ?2, ?3 WHERE NOT EXISTS (
             SELECT 1 FROM chat_conversations WHERE id = ?1 AND channel_id IS NULL
           )
           ON CONFLICT (id) DO UPDATE SET id = excluded.id WHERE owner_id = ?3
           RETURNING id, name, 'owner' AS role`,
          )
          .bind(id, name, ownerId),
        db
          .prepare(
            `INSERT INTO chat_conversations (id, channel_id)
           SELECT id, id FROM chat_channels WHERE id = ? AND owner_id = ?
           ON CONFLICT (id) DO NOTHING`,
          )
          .bind(id, ownerId),
      ]),
    );
    const channel = created?.results[0];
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
      const input = yield* readBody(RenameChatChannel);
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
        conversationAccounts(db, channelId),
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
    const { accountId, conversationId } = yield* conversationParams;
    if (!Schema.is(ChatConversationId)(conversationId))
      return yield* conversationNotFound();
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
    if (Schema.is(ProjectChatId)(conversationId)) {
      const history = yield* Effect.tryPromise(async () =>
        (await canReadProjectChat(db, conversationId, accountId))
          ? readProjectHistory(
              db,
              conversationId,
              accountId,
              (after ?? before ?? null) as string | null,
              ascending,
              pageSize,
            )
          : null,
      );
      return history
        ? yield* HttpServerResponse.schemaJson(ChatHistory)(history, {
            headers: privateHeaders,
          })
        : yield* conversationNotFound();
    }
    // The left join distinguishes an empty page from a missing membership.
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT m.sequence, m.author_id AS authorId, i.value AS authorEmail,
          p.name AS authorName, p.photo AS authorPhoto, m.body, m.sent_at AS sentAt
        FROM chat_conversation_members member
        LEFT JOIN chat_messages m ON m.conversation_id = member.conversation_id
          AND ${ascending ? "m.sequence > ?3" : "(?3 IS NULL OR m.sequence < ?3)"}
        LEFT JOIN oneapp_auth_identifiers i
          ON i.subject_id = m.author_id AND i.namespace = 'email' AND i.active = 1
        LEFT JOIN people p ON p.account_id = m.author_id
        WHERE member.conversation_id = ?1 AND member.account_id = ?2
        ORDER BY m.sequence ${ascending ? "ASC" : "DESC"}
        LIMIT ?4
      `,
        )
        .bind(conversationId, accountId, after ?? before ?? null, pageSize + 1)
        .all<(typeof ChatHistory.Type.messages)[number] | { sequence: null }>(),
    );
    if (!results.length) return yield* conversationNotFound();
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
    const { accountId, conversationId } = yield* conversationParams;
    const { authorId, key } = yield* HttpRouter.params;
    if (
      !Schema.is(ChatConversationId)(conversationId) ||
      !Schema.is(PersonId)(key)
    )
      return yield* authorPhotoNotFound();
    const image = yield* Effect.tryPromise(async () => {
      if (Schema.is(ProjectChatId)(conversationId))
        return authorId === accountId &&
          (await canReadProjectAuthorPhoto(db, conversationId, accountId, key))
          ? photos.get(key)
          : null;
      const permitted = await db
        .prepare(
          `
        SELECT 1 FROM chat_conversation_members member
        JOIN people p ON p.account_id = ?3 AND p.photo = ?4
        WHERE member.conversation_id = ?1 AND member.account_id = ?2
          AND EXISTS (
            SELECT 1 FROM chat_messages m
            WHERE m.conversation_id = member.conversation_id AND m.author_id = p.account_id
          )
      `,
        )
        .bind(conversationId, accountId, authorId, key)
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
    const { accountId, conversationId } = yield* conversationParams;
    if (!Schema.is(ChatConversationId)(conversationId))
      return yield* conversationNotFound();
    if (Schema.is(ProjectChatId)(conversationId)) {
      const input = yield* readBody(PostProjectChatMessage, 32);
      if (input._tag === "None")
        return yield* jsonError(
          400,
          "Enter a valid message or attach a screenshot.",
        );
      const result = yield* Effect.tryPromise(async () =>
        (await canReadProjectChat(db, conversationId, accountId))
          ? postProjectMessage(db, conversationId, accountId, input.value)
          : null,
      );
      if (!result) return yield* conversationNotFound();
      if (result === "images")
        return yield* jsonError(
          422,
          "A screenshot is unavailable. Try sending again.",
        );
      if (result === "busy")
        return yield* jsonError(
          409,
          "Resolve the current reply before sending another message.",
        );
      if (result === "queued") notifyProject?.(conversationId, true);
      return HttpServerResponse.empty({
        status: result === "queued" ? 201 : 204,
        headers: privateHeaders,
      });
    }
    const input = yield* readBody(PostChatMessage, 32);
    if (input._tag === "None")
      return yield* jsonError(400, "Enter a valid message.");
    const { results } = yield* Effect.tryPromise(() =>
      writeMessage(db, { conversationId }, accountId, input.value).all(),
    );
    if (results.length) notifyConversation(conversationId);
    else if (
      !(yield* Effect.tryPromise(() =>
        canReadConversation(db, conversationId, accountId),
      ))
    )
      return yield* conversationNotFound();
    return HttpServerResponse.empty({
      status: results.length ? 201 : 204,
      headers: privateHeaders,
    });
  });

  const stageImage = Effect.fnUntraced(function* (
    accountId: string,
    projectId: string,
    requestId: string,
    imageId: string,
    lease?: { sequence: number; tokenId: string },
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const name = readFileName(request.headers[fileNameHeader]);
    if (!name)
      return yield* jsonError(400, "Rename the screenshot and try again.");
    const image = yield* readImageUpload;
    if (image === "tooLarge") return yield* jsonError(413, invalidImage);
    if (image === "unsupported") return yield* jsonError(415, invalidImage);
    const result = yield* Effect.tryPromise(() =>
      stageProjectChatImage(
        db,
        files,
        accountId,
        projectId,
        requestId,
        imageId,
        name,
        image,
        lease,
      ),
    );
    if (result === "conflict")
      return yield* jsonError(409, "Screenshot ID already in use.");
    return result === "saved" ? noContent() : yield* screenshotNotFound();
  });

  const projectStageImage = Effect.gen(function* () {
    const { conversationId, accountId } = yield* conversationParams;
    const { requestId, imageId } = yield* HttpRouter.params;
    if (
      !Schema.is(ProjectChatId)(conversationId) ||
      !Schema.is(ItemId)(requestId) ||
      !Schema.is(ItemId)(imageId) ||
      !(yield* Effect.tryPromise(() =>
        canReadProjectChat(db, conversationId, accountId),
      ))
    )
      return yield* screenshotNotFound();
    return yield* stageImage(accountId, conversationId, requestId, imageId);
  });

  const runnerUpload = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const { projectId, sequence, leaseId, imageId } = yield* HttpRouter.params;
    if (
      !Schema.is(ProjectChatId)(projectId) ||
      !Schema.is(ItemId)(leaseId) ||
      !Schema.is(ItemId)(imageId) ||
      !sequence ||
      !cursorValue(sequence) ||
      !(yield* Effect.tryPromise(() =>
        canReadProjectChat(db, projectId, token.ownerId),
      ))
    )
      return yield* screenshotNotFound();
    return yield* stageImage(
      token.ownerId,
      projectId,
      replyImageRequest + leaseId,
      imageId,
      { sequence: Number(sequence), tokenId: token.id },
    );
  });

  const projectImage = Effect.gen(function* () {
    const { conversationId, accountId } = yield* conversationParams;
    const { sequence, imageId } = yield* HttpRouter.params;
    if (
      !Schema.is(ProjectChatId)(conversationId) ||
      !Schema.is(ItemId)(imageId) ||
      !sequence ||
      !cursorValue(sequence)
    )
      return yield* screenshotNotFound();
    const image = yield* Effect.tryPromise(async () =>
      (await canReadProjectChat(db, conversationId, accountId))
        ? readProjectChatImage(
            db,
            files,
            accountId,
            conversationId,
            Number(sequence),
            imageId,
          )
        : null,
    );
    return image ? screenshotResponse(image) : yield* screenshotNotFound();
  });

  const runnerImage = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const { projectId, imageId } = yield* HttpRouter.params;
    if (!Schema.is(ProjectChatId)(projectId) || !Schema.is(ItemId)(imageId))
      return yield* screenshotNotFound();
    const input = yield* readBody(ProjectChatImageLease);
    if (input._tag === "None")
      return yield* jsonError(400, "Invalid screenshot lease.");
    const { sequence, leaseId } = input.value;
    const image = yield* Effect.tryPromise(async () =>
      (await canReadProjectChat(db, projectId, token.ownerId))
        ? readProjectChatImage(
            db,
            files,
            token.ownerId,
            projectId,
            sequence,
            imageId,
            { leaseId, tokenId: token.id },
          )
        : null,
    );
    return image ? screenshotResponse(image) : yield* screenshotNotFound();
  });

  const projectAction = Effect.gen(function* () {
    const { conversationId, accountId } = yield* conversationParams;
    if (
      !Schema.is(ProjectChatId)(conversationId) ||
      !(yield* Effect.tryPromise(() =>
        canReadProjectChat(db, conversationId, accountId),
      ))
    )
      return yield* conversationNotFound();
    const input = yield* readBody(ProjectChatAction);
    if (input._tag === "None")
      return yield* jsonError(400, "Invalid chat action.");
    const changed = yield* Effect.tryPromise(() =>
      changeProjectChat(db, conversationId, accountId, input.value),
    );
    if (!changed)
      return yield* jsonError(409, "This reply has already changed.");
    notifyProject?.(conversationId, input.value.action !== "cancel");
    return noContent();
  });

  const runnerClaim = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const input = yield* readBody(ProjectChatClaimInput);
    if (input._tag === "None")
      return yield* jsonError(400, "Invalid project ID.");
    const supportsImages = input.value.supportsImages ?? false;
    const projectId =
      input.value.projectId ??
      (yield* Effect.tryPromise(() =>
        nextProjectChat(
          db,
          token.ownerId,
          input.value.skip ?? [],
          supportsImages,
        ),
      ));
    if (!projectId) return noContent();
    const claim = yield* Effect.tryPromise(async () =>
      (await canReadProjectChat(db, projectId, token.ownerId))
        ? claimProjectChat(
            db,
            projectId,
            token.ownerId,
            token.id,
            supportsImages,
          )
        : null,
    );
    if (!claim) return noContent();
    notifyProject?.(projectId, false);
    return yield* HttpServerResponse.json(claim, { headers: privateHeaders });
  });

  const runnerEvents = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const input = yield* readBody(ProjectChatBatch, 256);
    if (input._tag === "None")
      return yield* jsonError(400, "Invalid reply update.");
    const { projectId } = input.value;
    const update = yield* Effect.tryPromise(async () =>
      (await canReadProjectChat(db, projectId, token.ownerId))
        ? updateProjectChat(db, token.ownerId, token.id, input.value)
        : { result: "closed", changed: false },
    );
    if (update.changed) notifyProject?.(projectId, false);
    return yield* HttpServerResponse.json(update.result, {
      headers: privateHeaders,
    });
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "PUT",
      projectChatStageImageApi(":conversationId", ":requestId", ":imageId"),
      handle(http.protect(projectStageImage)),
    ),
    HttpRouter.add(
      "GET",
      projectChatImageApi(":conversationId", ":sequence", ":imageId"),
      handle(projectImage),
    ),
    HttpRouter.add(
      "POST",
      projectChatRunnerImageApi(":projectId", ":imageId"),
      handle(runnerImage),
    ),
    HttpRouter.add(
      "PUT",
      projectChatRunnerUploadApi(
        ":projectId",
        ":sequence",
        ":leaseId",
        ":imageId",
      ),
      handle(runnerUpload),
    ),
    HttpRouter.add(
      "POST",
      projectChatActionApi(":conversationId"),
      handle(http.protect(projectAction)),
    ),
    HttpRouter.add("POST", projectChatClaimApi, handle(runnerClaim)),
    HttpRouter.add("POST", projectChatEventsApi, handle(runnerEvents)),
    HttpRouter.add("GET", chatChannelsApi, handle(list)),
    HttpRouter.add("POST", chatChannelsApi, handle(http.protect(create))),
    HttpRouter.add("GET", chatDirectMessagesApi, handle(listDirectMessages)),
    HttpRouter.add(
      "POST",
      chatDirectMessageLookupApi,
      handle(http.protect(lookupDirectRecipient)),
    ),
    HttpRouter.add(
      "POST",
      chatFirstDirectMessageApi,
      handle(http.protect(postFirstDirectMessage)),
    ),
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
    HttpRouter.add("GET", chatMessagesApi(":conversationId"), handle(history)),
    HttpRouter.add(
      "GET",
      chatAuthorPhotoApi(":conversationId", ":authorId", ":key"),
      handle(authorPhoto),
    ),
    HttpRouter.add(
      "POST",
      chatMessagesApi(":conversationId"),
      handle(http.protect(post)),
    ),
    HttpRouter.add(
      "GET",
      `${chatChannelApi(":conversationId")}/messages`,
      handle(history),
    ),
    HttpRouter.add(
      "GET",
      `${chatChannelApi(":conversationId")}/authors/:authorId/photo/:key`,
      handle(authorPhoto),
    ),
    HttpRouter.add(
      "POST",
      `${chatChannelApi(":conversationId")}/messages`,
      handle(http.protect(post)),
    ),
  );
};
