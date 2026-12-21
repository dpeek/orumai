import {
  mailDatabase,
  mailboxSql,
  mailScopeSql,
  type MailDatabase,
  canAccessMailbox,
} from "./mailbox.ts";
import type { R2Object, R2Bucket, R2Objects } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { decodeWords, type Email } from "postal-mime";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { writableCalendars } from "./calendar.ts";
import {
  applyCalendarInvitation,
  invitationStatuses,
  saveCalendarInvitation,
} from "./calendar-invitations.ts";
import {
  allMailApiPath,
  trashApiPath,
  trashBatchApiPath,
  TrashBatchId,
  TrashBatchMembers,
  TrashedConversation,
  archiveApiPath,
  CalendarInvitationWrite,
  Conversation,
  ConversationArchiveUpdate,
  ConversationPage,
  conversationsApiPath,
  folderApiPath,
  inboxApiPath,
  InboxDraft,
  DeletedMailCursor,
  InboxEntry,
  InboxMessageId,
  inboxInvitationRoute,
  InboxPage,
  InboxReadStatus,
  InboxReadUpdate,
  InboxSend,
  InboxSenders,
  inboxSendPath,
  inboxSendersPath,
  InboxUnread,
  inboxUnreadPath,
  InboxVersion,
  inboxVersionPath,
  InlineReply,
  InvitationStatus,
  MailFilters,
  type MailFolder,
  MailboxView,
  MailMessageId,
  noiseApiPath,
  NoiseSenders,
  noiseSendersApiPath,
  replyCompletionHeader,
  replySubject,
  SentEntry,
  SentPage,
  senderRuleApiPath,
  senderAppearanceApiPath,
  SenderAppearanceUpdate,
  SenderRule,
  SenderUnavailable,
  sentCopyHeader,
  sentMailboxHeader,
  sentMessageHeader,
  supportsMailFilters,
} from "../inbox-contract.ts";
import {
  hiddenMail,
  recoverableMail,
  visibleMail,
  trashMail,
  trashConversation,
  restoreMail,
  restoreTrashBatch,
  listTrash,
  emptyMailTrash,
} from "./mail-trash.ts";
import { mailPreview } from "./mail-preview.ts";
import {
  readableMessage,
  readMailMime,
  readHeaders,
  readRawMailPreview,
} from "./mail-content.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { ownerId, type authHttp } from "./auth.ts";
import {
  indexMail,
  isMailingList,
  inboxMessageUnread,
  conversationCursor,
  inboxUnread,
  inboxVersionSql,
  linkedReplyThreads,
  listConversations,
  listIndexedFolder,
  readNoiseSenders,
  readThread,
  scanMail,
  setInboxUnreadStatus,
  setSenderRule,
  setThreadArchived,
} from "./mail-index.ts";
import {
  attachmentResponse,
  attachmentInvitation,
  describeAttachments,
  mailMimeOptions as mimeOptions,
} from "./mail-attachments.ts";
import { mailHtmlPreview, type MailImageOptions } from "./mail-html-preview.ts";
import {
  inboxSender,
  notifyInbox,
  sendDraft,
  sendRateLimitMessage,
  type MailSenderBindings,
} from "./mail-delivery.ts";
import { readReplyTarget } from "./mail-reply-target.ts";
import {
  webSenderCapabilities,
  type WebMailSender,
} from "./mail-web-senders.ts";
import { prepareMailBody } from "./mail-authoring.ts";
import {
  conversationMessageIds,
  parentMessageId,
  replyHeaders,
  replyRecipient,
  replyAllRecipients,
} from "./mail-reply.ts";
import {
  setSenderAppearance,
  withSenderAppearances,
} from "./mail-sender-appearance.ts";
import { mailPeople } from "./mail-people.ts";
import {
  describeRawMail,
  describeStoredRawMail,
  rawMailFormat,
  storedMailTimestamp,
} from "./raw-mail.ts";
import { normalizePersonEmail } from "../people-contract.ts";
import { managedPersonAddresses, matchMailPeople } from "./people-store.ts";
import {
  describeStoredSent,
  isSentMessageId,
  listSent,
  readSent,
  type SentReply,
} from "./sent-mail.ts";

type InboxEnv = Pick<
  WorkerEnv,
  "APP_ORIGIN" | "INBOX_MESSAGES" | "INBOX_UPDATES" | "SENT_MESSAGES"
> & {
  DB: MailDatabase;
  receivingAddress?: string;
  mailboxAddresses: readonly string[];
  accountId?: string;
} & MailSenderBindings;
type InboxBucket = InboxEnv["INBOX_MESSAGES"];
type Sending = {
  senders: readonly WebMailSender[];
  loadSenders: () => Promise<Sending["senders"]>;
  storeFor: (id: string) => Parameters<typeof sendDraft>[1];
  defaultFrom?: string | undefined;
  sharedReplyStore?: (id: string) => Promise<InboxEnv | null>;
  sourceStore?: InboxEnv;
  includeSenderIdentities?: boolean;
};
type InboxView = {
  stores: readonly InboxEnv[];
  replyStore: (id: string) => Promise<InboxEnv>;
};

const isInboxMessageId = Schema.is(InboxMessageId);
const isMailMessageId = Schema.is(MailMessageId);
const headerLimit = 64 * 1024;
const textLimit = 256 * 1024;
const htmlLimit = 1024 * 1024;

const readBodyPreview = async (env: InboxEnv, id: string) => {
  if (isSentMessageId(id)) {
    const entry = await readSent(env.SENT_MESSAGES, id);
    return entry ? mailPreview(entry) : undefined;
  }
  return readRawMailPreview(env.INBOX_MESSAGES, id);
};

const withBodyPreviews = async <
  Message extends { id: string; lastMessageId?: string },
>(
  env: InboxEnv,
  messages: ReadonlyArray<Message>,
) => {
  if (!messages.length) return [];
  const previewId = (message: Message) => message.lastMessageId ?? message.id;
  const ids = [...new Set(messages.map(previewId))];
  const { results }: { results: { id: string; bodyPreview: string }[] } =
    await env.DB.prepare(
      `SELECT id, body_preview AS bodyPreview FROM mail_index_messages
     WHERE mailbox_id = ${mailboxSql(env.DB)} AND deleted = 0 AND body_preview IS NOT NULL
       AND id IN (SELECT value FROM json_each(?))`,
    )
      .bind(JSON.stringify(ids))
      .all<{ id: string; bodyPreview: string }>();
  const previews = new Map(
    results.map(({ id, bodyPreview }) => [id, bodyPreview]),
  );
  const missing = ids.filter((id) => !previews.has(id));
  const loaded = await Effect.runPromise(
    Effect.forEach(
      missing,
      (id) =>
        Effect.promise(
          async () =>
            [
              id,
              await readBodyPreview(env, id).catch(() => undefined),
            ] as const,
        ),
      { concurrency: 4 },
    ),
  );
  const updates = loaded.flatMap(([id, bodyPreview]) => {
    if (bodyPreview === undefined) return [];
    previews.set(id, bodyPreview);
    return [
      env.DB.prepare(
        `UPDATE mail_index_messages SET body_preview = ?
         WHERE mailbox_id = ${mailboxSql(env.DB)} AND id = ? AND deleted = 0 AND body_preview IS NULL`,
      ).bind(bodyPreview, id),
    ];
  });
  for (let start = 0; start < updates.length; start += 20)
    await env.DB.batch(updates.slice(start, start + 20));
  return messages.map((message) => {
    const bodyPreview = previews.get(previewId(message));
    return bodyPreview ? { ...message, bodyPreview } : message;
  });
};

export const inboxSubject = (header: string | null) =>
  decodeWords(header?.slice(0, 4096) ?? "")
    .trim()
    .slice(0, 200);

const summary = (object: R2Object, subject: string) => ({
  id: object.key,
  receivedAt: storedMailTimestamp(object),
  from: object.customMetadata?.envelopeFrom ?? "",
  subject,
});

const readSubject = async (bucket: InboxBucket, object: R2Object) => {
  if (object.customMetadata?.subject !== undefined)
    return object.customMetadata.subject;
  // Messages saved before subjects were indexed only need a header-sized read.
  if (!object.size) return "";
  const headers = await readHeaders(
    bucket,
    object.key,
    Math.min(object.size, headerLimit),
  );
  return headers?.email?.subject?.trim().slice(0, 200) ?? "";
};

const describeStoredInbox = async (bucket: InboxBucket, object: R2Object) => {
  if (!isInboxMessageId(object.key) || !object.size) return null;
  if (object.customMetadata?.format === rawMailFormat)
    return describeStoredRawMail(bucket, object, "inbox");
  const headers = await readHeaders(
    bucket,
    object.key,
    Math.min(object.size, mimeOptions.maxHeadersSize),
  );
  if (!headers) return null;
  const { email } = headers;
  const from =
    object.customMetadata?.envelopeFrom ?? email?.from?.address ?? "";
  const to = object.customMetadata?.envelopeTo ?? "";
  return {
    id: object.key,
    folder: "inbox" as const,
    timestamp: object.uploaded.getTime(),
    unread: object.customMetadata?.initialUnread === "1",
    notifyIncoming: object.customMetadata?.notifyIncoming === "1",
    from,
    to,
    envelopeRecipient: object.customMetadata?.envelopeTo,
    people: describePeople(email, from, to),
    listMail: isMailingList(
      email?.headers.find(({ key }) => key === "list-id")?.value,
    ),
    subject:
      object.customMetadata?.subject ??
      email?.subject?.trim().slice(0, 200) ??
      "",
    messageIds: conversationMessageIds(
      (name) => email?.headers.find(({ key }) => key === name)?.value,
    ),
  };
};

const describePeople = (email: Email | null, from: string, to: string) =>
  mailPeople(
    (name) =>
      email?.headers
        .filter(({ key }) => key === name)
        .map(({ value }) => value)
        .join(", "),
    from,
    to,
  );

export const recoverIncomingMail = (env: InboxEnv) =>
  scanMail(
    env.DB,
    "inbox",
    env.INBOX_MESSAGES,
    (object) => describeStoredInbox(env.INBOX_MESSAGES, object),
    true,
    true,
  );

export const syncMailIndex = async (
  env: InboxEnv,
  reconcile = false,
  requirePeople = false,
) => {
  const inbox = await scanMail(
    env.DB,
    "inbox",
    env.INBOX_MESSAGES,
    (object) => describeStoredInbox(env.INBOX_MESSAGES, object),
    reconcile,
    false,
    requirePeople,
  );
  const sent = await scanMail(
    env.DB,
    "sent",
    env.SENT_MESSAGES,
    (object) => describeStoredSent(env.SENT_MESSAGES, object),
    reconcile,
  );
  return inbox || sent;
};

const loadConversation = async (env: InboxEnv, id: string) => {
  const thread = await readThread(env.DB, id);
  if (thread.messages.some((message) => message.id === id)) return thread;
  const inbox = isInboxMessageId(id);
  const bucket = inbox ? env.INBOX_MESSAGES : env.SENT_MESSAGES;
  const object = await bucket.head(id);
  if (!object) return thread;
  const mail = inbox
    ? await describeStoredInbox(bucket, object)
    : await describeStoredSent(bucket, object);
  if (!mail) return thread;
  await indexMail(env.DB, mail);
  return readThread(env.DB, id);
};

const profilesFor = async (env: InboxEnv, addresses: string[]) =>
  addresses.length && env.accountId === ownerId
    ? matchMailPeople(env.DB, addresses, await managedPersonAddresses(env.DB))
    : [];

const replyInfo = (
  email: Email | null,
  envelopeFrom: string,
  env: InboxEnv,
  envelopeRecipient?: string,
) => {
  const to = email && replyRecipient(email, envelopeFrom);
  return to && email
    ? {
        reply: {
          to,
          ...replyAllRecipients(email, envelopeFrom, [
            ...env.mailboxAddresses,
            ...(envelopeRecipient ? [envelopeRecipient] : []),
          ]),
          threaded: parentMessageId(email) !== undefined,
          ...(envelopeRecipient ? { deliveryAddress: envelopeRecipient } : {}),
        },
      }
    : {};
};

const listMessages = async (env: InboxEnv, cursor: string | undefined) => {
  const bucket = env.INBOX_MESSAGES;
  const page: R2Objects = await bucket.list({
    limit: 20,
    cursor,
    include: ["customMetadata"],
  });
  return {
    messages: await visibleMail(
      env.DB,
      await Promise.all(
        page.objects
          .filter(({ key }) => isInboxMessageId(key))
          .map(async (object) => {
            if (object.customMetadata?.format === rawMailFormat) {
              const mail = await describeStoredRawMail(bucket, object, "inbox");
              if (mail)
                return { ...summary(object, mail.subject), from: mail.from };
            }
            return summary(object, await readSubject(bucket, object));
          }),
      ),
    ),
    cursor: page.truncated ? page.cursor : null,
  };
};

const readMessage = async (
  env: InboxEnv,
  id: string,
  images: MailImageOptions,
  includeInvitations: boolean,
): Promise<typeof InboxEntry.Type | null> => {
  const bucket = env.INBOX_MESSAGES;
  const object = await bucket.get(id);
  if (!object) return null;
  const unread =
    (await inboxMessageUnread(env.DB, id)) ??
    (Boolean(env.DB.readerAccount) ||
      object.customMetadata?.initialUnread === "1");
  const imported = object.customMetadata?.format === rawMailFormat;
  const to =
    object.customMetadata?.envelopeTo ??
    (imported ? "" : env.receivingAddress) ??
    "";
  const envelopeFrom = object.customMetadata?.envelopeFrom ?? "";
  const fallback = async (preview: "tooLarge" | "unreadable") => {
    const length = Math.min(object.size, mimeOptions.maxHeadersSize);
    const headers = length ? await readHeaders(bucket, id, length) : null;
    const subject =
      object.customMetadata?.subject ??
      headers?.email?.subject?.trim().slice(0, 200) ??
      "";
    const mail =
      imported && headers?.email
        ? describeRawMail(object, headers.email, "inbox")
        : null;
    return {
      ...summary(object, subject),
      ...(mail ? { from: mail.from } : {}),
      ...replyInfo(
        headers?.email ?? null,
        envelopeFrom,
        env,
        object.customMetadata?.envelopeTo,
      ),
      people: describePeople(headers?.email ?? null, envelopeFrom, to),
      to: mail?.to ?? to,
      unread,
      text: "",
      preview,
    };
  };
  const mime = await readMailMime(object);
  if (mime.status !== "complete") return fallback(mime.status);
  try {
    const { email } = mime;
    const { text } = readableMessage(email, htmlLimit);
    const html = email.html ?? "";
    const from = email.from?.address;
    const attachments = describeAttachments(email.attachments);
    const pending = includeInvitations
      ? email.attachments.flatMap((attachment, part) => {
          const invitation = attachmentInvitation(attachment, part);
          return invitation ? [{ part, ...invitation }] : [];
        })
      : [];
    const invitationFields =
      pending.length && env.accountId
        ? await Promise.all([
            invitationStatuses(env.DB, env.accountId, pending),
            writableCalendars(env.DB, env.accountId),
          ]).then(([statuses, invitationCalendars]) => ({
            invitations: pending.map(({ part, details, method }, index) => ({
              part,
              ...details,
              ...(method === "CANCEL" ? { kind: "cancellation" as const } : {}),
              status: statuses[index]!,
            })),
            invitationCalendars,
          }))
        : {};
    return {
      ...summary(object, email.subject?.trim().slice(0, 200) ?? ""),
      ...replyInfo(email, envelopeFrom, env, object.customMetadata?.envelopeTo),
      people: describePeople(email, envelopeFrom, to),
      from: from
        ? email.from?.name
          ? `${email.from.name} <${from}>`
          : from
        : envelopeFrom,
      to: imported ? describeRawMail(object, email, "inbox").to : to,
      unread,
      ...(attachments.length ? { attachments } : {}),
      ...invitationFields,
      text: text.slice(0, textLimit),
      ...(html && html.length <= htmlLimit
        ? await mailHtmlPreview(html, email.attachments, images)
        : {}),
      preview:
        html.length > htmlLimit || text.length > textLimit
          ? "truncated"
          : "complete",
    };
  } catch {
    return fallback("unreadable");
  }
};

const downloadOriginal = async (bucket: InboxBucket, id: string) => {
  const object = await bucket.get(id);
  if (!object) return null;
  return HttpServerResponse.fromWeb(
    new Response(object.body, {
      headers: {
        ...privateHeaders,
        "content-type": "application/octet-stream",
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${id}"`,
        "x-content-type-options": "nosniff",
      },
    }),
  );
};

const inboxErrors = {
  UnknownError: () => jsonError(503, "Could not load your mail. Try again."),
};

const notFound = () => jsonError(404, "Message not found");
const listCursor = Schema.optional(
  Schema.String.check(Schema.isMaxLength(4096)),
);
const listQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ cursor: listCursor }),
);
const conversationListQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    cursor: listCursor,
    filters: Schema.optional(Schema.fromJsonString(MailFilters)),
  }),
);
const conversationThreadQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    view: Schema.optional(MailboxView),
    filters: Schema.optional(Schema.fromJsonString(MailFilters)),
  }),
);

const sendRateLimit = () => jsonError(429, sendRateLimitMessage);

const isJsonRequest = Effect.map(
  HttpServerRequest.HttpServerRequest,
  (request) =>
    request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() ===
    "application/json",
);

const senderUnavailable = (sending: Sending, senders: Sending["senders"]) =>
  HttpServerResponse.schemaJson(SenderUnavailable)(
    {
      ...webSenderCapabilities(
        senders,
        Boolean(sending.includeSenderIdentities),
      ),
      error: "This sender is unavailable. Choose another From address.",
    },
    { status: 409, headers: privateHeaders },
  );

const visibleSharedOriginal = async (
  store: NonNullable<Sending["sharedReplyStore"]>,
  id: string,
) => {
  const original = await store(id);
  return original &&
    !(await hiddenMail(original.DB, id)) &&
    (await original.INBOX_MESSAGES.head(id))
    ? original
    : null;
};

const visibleSource = async (env: InboxEnv, id: string) =>
  (await canAccessMailbox(env.DB)) &&
  !(await hiddenMail(env.DB, id)) &&
  Boolean(
    await (isSentMessageId(id) ? env.SENT_MESSAGES : env.INBOX_MESSAGES).head(
      id,
    ),
  );

const deliverMail = Effect.fnUntraced(function* (
  env: InboxEnv,
  defer: (work: Promise<unknown>) => void,
  sending: Sending,
  from: string | undefined,
  message: typeof InboxDraft.Type,
  reply: SentReply | undefined,
  completeThrough?: string,
  completionStore: InboxEnv & { anchorId?: string } = env,
  sourceId?: string,
) {
  const body = prepareMailBody(message);
  if (!body)
    return yield* jsonError(400, "Enter a message within the form limits.");
  const resolve = (senders: Sending["senders"]) =>
    senders.find(
      ({ address, mailboxId }) =>
        address === from && (!sourceId || mailboxId === env.DB.mailboxId),
    );
  const eligible = resolve(sending.senders);
  const sender =
    eligible && inboxSender({ ...env, INBOX_EMAIL_FROM: eligible.address });
  if (!sender) return yield* senderUnavailable(sending, sending.senders);
  if (
    !(yield* Effect.tryPromise(() =>
      sender.limit.limit({ key: env.accountId ?? ownerId }),
    )).success
  )
    return yield* sendRateLimit();
  const sharedReply = !sourceId && reply && sending.sharedReplyStore;
  const original = sharedReply
    ? yield* Effect.tryPromise(() =>
        visibleSharedOriginal(sharedReply, reply.originalId),
      )
    : undefined;
  if (
    sourceId &&
    !(yield* Effect.tryPromise(() => visibleSource(env, sourceId)))
  )
    return yield* notFound();
  if (
    !sourceId &&
    reply &&
    !(yield* Effect.tryPromise(() => canAccessMailbox(env.DB)))
  )
    return yield* notFound();
  const current = yield* Effect.tryPromise(sending.loadSenders);
  const selected = resolve(current);
  if (!selected) return yield* senderUnavailable(sending, current);
  if (sharedReply) {
    if (!original) return yield* notFound();
    if (
      selected.mailboxId !== original.DB.mailboxId ||
      selected.mailboxId !== env.DB.mailboxId
    )
      return yield* senderUnavailable(sending, current);
  }
  const work = Effect.runPromiseExit(
    sendDraft(
      sender.binding,
      sending.storeFor(selected.mailboxId),
      defer,
      { ...message, ...body, from: sender.from },
      reply,
      completeThrough,
      completionStore,
    ),
  );
  // Keep the send and its archive write together if the client disconnects.
  defer(work);
  const result = yield* Effect.promise(() => work);
  const delivery = yield* result;
  if (delivery.status === "uncertain")
    return yield* jsonError(
      502,
      "Could not confirm whether the email was sent.",
    );
  if (delivery.status === "rejected")
    return yield* jsonError(delivery.httpStatus, delivery.message);
  return HttpServerResponse.empty({
    status: 204,
    headers: {
      ...privateHeaders,
      ...(delivery.messageId
        ? {
            [sentMessageHeader]: delivery.messageId,
            [sentMailboxHeader]: selected.mailboxId,
          }
        : { [sentCopyHeader]: "failed" }),
      ...(delivery.completion
        ? { [replyCompletionHeader]: delivery.completion }
        : {}),
    },
  });
});

const sendEmail = (
  defaultEnv: InboxEnv,
  defer: (work: Promise<unknown>) => void,
  sending: Sending,
  replyStore?: (id: string) => Promise<InboxEnv>,
) =>
  Effect.gen(function* () {
    if (!(yield* isJsonRequest))
      return yield* jsonError(415, "Expected a JSON request");

    const draft = yield* HttpServerRequest.schemaBodyJson(InboxSend, {
      onExcessProperty: "error",
    }).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.mebibytes(15),
      ),
      Effect.option,
    );
    if (draft._tag === "None")
      return yield* jsonError(
        400,
        "Enter valid recipients, a subject, and a message within the form limits.",
      );
    const { from, replyToId, sourceId, ...message } = draft.value;
    const isOwner = defaultEnv.accountId === ownerId;
    let env = defaultEnv;
    let reply: SentReply | undefined;
    let deliveryAddress: string | undefined;
    if (sourceId) {
      const source = sending.sourceStore;
      if (!source || (replyToId && replyToId !== sourceId))
        return yield* notFound();
      if (!replyToId && !isOwner)
        return yield* jsonError(403, "Request not allowed.");
      if (!(yield* Effect.tryPromise(() => visibleSource(source, sourceId))))
        return yield* notFound();
      env = source;
    }
    if (replyToId) {
      if (!sourceId && isOwner) {
        if (replyStore)
          env = yield* Effect.tryPromise(() => replyStore(replyToId));
        if (yield* Effect.tryPromise(() => hiddenMail(env.DB, replyToId)))
          return yield* notFound();
      } else if (!sourceId) {
        const store = sending.sharedReplyStore;
        const selected = sending.senders.find(
          ({ address }) => address === from,
        );
        if (!selected)
          return yield* senderUnavailable(sending, sending.senders);
        const original =
          store &&
          (yield* Effect.tryPromise(() =>
            visibleSharedOriginal(store, replyToId),
          ));
        if (!original) return yield* notFound();
        if (selected.mailboxId !== original.DB.mailboxId)
          return yield* senderUnavailable(sending, sending.senders);
        env = original;
      }
      const original = yield* Effect.tryPromise(() =>
        readHeaders(env.INBOX_MESSAGES, replyToId, mimeOptions.maxHeadersSize),
      );
      if (!original)
        return yield* jsonError(
          404,
          "The original email is no longer in Inbox.",
        );
      const headers = original.email ? replyHeaders(original.email) : undefined;
      reply = { originalId: replyToId, ...(headers ? { headers } : {}) };
      deliveryAddress = original.metadata?.envelopeTo;
    }
    return yield* deliverMail(
      env,
      defer,
      sending,
      from ??
        (isOwner
          ? preferredReplySender(deliveryAddress, sending.defaultFrom)
          : undefined),
      message,
      reply,
      isOwner ? replyToId : undefined,
      env,
      sourceId,
    );
  });

const preferredReplySender = (deliveryAddress?: string, fallback?: string) =>
  normalizePersonEmail(deliveryAddress ?? "") || fallback;

const sendInlineReply = (
  env: InboxEnv,
  defer: (work: Promise<unknown>) => void,
  sending: Sending,
  view?: InboxView,
) =>
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.params;
    if (!isMailMessageId(id)) return yield* notFound();
    if (!(yield* isJsonRequest))
      return yield* jsonError(415, "Expected a JSON request");
    const body = yield* HttpServerRequest.schemaBodyJson(InlineReply, {
      onExcessProperty: "error",
    }).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(256),
      ),
      Effect.option,
    );
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a reply within the form limits.");
    if (yield* Effect.tryPromise(() => hiddenMail(env.DB, id)))
      return yield* notFound();
    const target = yield* Effect.tryPromise(() => readReplyTarget(env, id));
    if (!target) return yield* notFound();
    const draft = Schema.decodeUnknownOption(InboxDraft)({
      to: target.to,
      subject: replySubject(target.subject),
      text: body.value.text,
      ...(body.value.html !== undefined ? { html: body.value.html } : {}),
    });
    if (draft._tag === "None")
      return yield* jsonError(422, "This email has no usable reply address.");
    const completeThrough = isInboxMessageId(id)
      ? id
      : body.value.completeThrough;
    let completionStore: InboxEnv & { anchorId?: string } = env;
    if (completeThrough && isSentMessageId(id) && view) {
      const original = yield* Effect.tryPromise(() =>
        view.replyStore(completeThrough),
      );
      if (original.DB.mailboxId !== env.DB.mailboxId) {
        const linked = yield* Effect.tryPromise(async () => {
          const [related, thread] = await Promise.all([
            linkedReplyThreads(
              env.DB,
              id,
              view.stores.map(({ DB }) => DB.mailboxId),
            ),
            readThread(original.DB, completeThrough),
          ]);
          return related.some(
            ({ mailboxId, id }) =>
              mailboxId === original.DB.mailboxId &&
              thread.messages.some((message) => message.id === id),
          );
        });
        if (linked)
          completionStore = { ...original, anchorId: completeThrough };
      }
    }
    return yield* deliverMail(
      env,
      defer,
      sending,
      body.value.from ??
        preferredReplySender(target.deliveryAddress, sending.defaultFrom),
      draft.value,
      {
        originalId: id,
        ...(target.headers ? { headers: target.headers } : {}),
      },
      completeThrough,
      completionStore,
    );
  });

export const inboxRoutes = (
  http: ReturnType<typeof authHttp>,
  env: InboxEnv,
  defer: (work: Promise<unknown>) => void,
  sending: Sending,
  view?: InboxView,
) => {
  const stores = view?.stores ?? [env];
  const ids = view?.stores.map(({ DB }) => DB.mailboxId);
  const syncView = async (requirePeople = false) => {
    const indexing = await Promise.all(
      stores.map((store) => syncMailIndex(store, false, requirePeople)),
    );
    return indexing.some(Boolean);
  };
  const viewBodyPreviews = async <
    T extends { id: string; mailboxId: string; lastMessageId?: string },
  >(
    messages: readonly T[],
  ) => {
    if (!view) return withBodyPreviews(env, messages);
    const previews = await Promise.all(
      stores.map(async (store) => {
        const rows = messages.filter(
          ({ mailboxId }) => mailboxId === store.DB.mailboxId,
        );
        const enriched = await withBodyPreviews(store, rows);
        return new Map(rows.map((row, index) => [row, enriched[index]!]));
      }),
    );
    const byMailbox = new Map(
      stores.map(({ DB }, index) => [DB.mailboxId, previews[index]!]),
    );
    return messages.map((row) => byMailbox.get(row.mailboxId)?.get(row) ?? row);
  };

  const conversationThread = async (id: string) => {
    const thread = await loadConversation(env, id);
    const mailboxId = env.DB.mailboxId;
    const related =
      ids && env.accountId === ownerId && thread.messages.length
        ? await linkedReplyThreads(env.DB, id, ids)
        : [];
    if (!related.length)
      return {
        ...thread,
        messages: thread.messages.map((message) => ({ ...message, mailboxId })),
      };
    const groups = [
      { mailboxId, thread },
      ...(await Promise.all(
        related.map(async ({ mailboxId, id }) => ({
          mailboxId,
          thread: await readThread(sending.storeFor(mailboxId).DB, id),
        })),
      )),
    ];
    const messages = groups
      .flatMap(({ mailboxId, thread }) =>
        thread.messages.map((message) => ({ ...message, mailboxId })),
      )
      .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
    const incoming = messages.findLast(({ folder }) => folder === "inbox");
    const senderRule = groups.find(
      (group) => group.mailboxId === incoming?.mailboxId,
    )?.thread.senderRule;
    return {
      messages,
      archived: incoming?.archived ?? false,
      ...(senderRule ? { senderRule } : {}),
    };
  };

  const list = (folder: MailFolder) =>
    Effect.gen(function* () {
      const query = yield* listQuery.pipe(Effect.option);
      if (query._tag === "None")
        return yield* jsonError(400, "Invalid page cursor");
      const sender = inboxSender(env);
      const mailbox = {
        address: env.receivingAddress ?? null,
        ...(sender ? { sender: sender.from } : {}),
      };
      if (ids) {
        const cursor = conversationCursor(
          query.value.cursor,
          folder === "sent" ? "all" : "inbox",
        );
        if (!cursor) return yield* jsonError(400, "Invalid page cursor");
        const indexing = yield* Effect.tryPromise(() => syncView());
        const page = yield* Effect.tryPromise(() =>
          listIndexedFolder(env.DB, ids, folder, cursor),
        );
        const common = {
          cursor: page.cursor,
          ...mailbox,
          ...(indexing ? { indexing } : {}),
        };
        if (folder === "sent") {
          const messages = yield* Effect.tryPromise(() =>
            viewBodyPreviews(
              page.messages.map(({ timestamp, bodyPreview, ...message }) => ({
                ...message,
                sentAt: timestamp,
                ...(bodyPreview ? { bodyPreview } : {}),
              })),
            ),
          );
          return yield* HttpServerResponse.schemaJson(SentPage)(
            { ...common, messages },
            { headers: privateHeaders },
          );
        }
        return yield* HttpServerResponse.schemaJson(InboxPage)(
          {
            ...common,
            messages: page.messages.map(({ timestamp, id, from, subject }) => ({
              id,
              from,
              subject,
              receivedAt: timestamp,
            })),
          },
          { headers: privateHeaders },
        );
      }
      if (folder === "sent") {
        const indexing = yield* Effect.tryPromise(() => syncMailIndex(env));
        const page = yield* Effect.tryPromise(async () => {
          const page = await listSent(env.SENT_MESSAGES, query.value.cursor);
          return {
            ...page,
            messages: await withBodyPreviews(
              env,
              await visibleMail(env.DB, page.messages),
            ),
          };
        });
        return yield* HttpServerResponse.schemaJson(SentPage)(
          { ...page, ...mailbox, ...(indexing ? { indexing } : {}) },
          { headers: privateHeaders },
        );
      }
      const page = yield* Effect.tryPromise(() =>
        listMessages(env, query.value.cursor),
      );
      return yield* HttpServerResponse.schemaJson(InboxPage)(
        { ...page, ...mailbox },
        { headers: privateHeaders },
      );
    }).pipe(Effect.catchTags(inboxErrors));

  const read = (folder: MailFolder | "trash", original = false) =>
    Effect.gen(function* () {
      const query = yield* HttpServerRequest.schemaSearchParams(
        Schema.Struct({
          images: Schema.optionalKey(Schema.Literals(["safe", "all"])),
        }),
      ).pipe(Effect.option);
      if (query._tag === "None")
        return yield* jsonError(400, "Invalid image mode");
      if (
        query.value.images &&
        (yield* HttpServerRequest.HttpServerRequest).headers[
          "x-effect-auth-csrf"
        ] !== "1"
      )
        return yield* jsonError(403, "Image loading requires an app request");
      const images: MailImageOptions = {
        origin: env.APP_ORIGIN,
        mode: query.value.images,
      };
      const { id } = yield* HttpRouter.params;
      const available = yield* Effect.tryPromise(async () =>
        folder === "trash"
          ? recoverableMail(env.DB, id ?? "")
          : !(await hiddenMail(env.DB, id ?? "")),
      );
      if (!available) return yield* notFound();
      const storageFolder =
        folder === "trash" ? (isSentMessageId(id) ? "sent" : "inbox") : folder;
      if (storageFolder === "sent") {
        if (!isSentMessageId(id)) return yield* notFound();
        const message = yield* Effect.tryPromise(() =>
          readSent(env.SENT_MESSAGES, id, images),
        );
        return message
          ? yield* HttpServerResponse.schemaJson(SentEntry)(
              (yield* Effect.tryPromise(() =>
                withSenderAppearances(env.DB, [
                  { ...message, mailboxId: env.DB.mailboxId },
                ]),
              ))[0]!,
              {
                headers: privateHeaders,
              },
            )
          : yield* notFound();
      }
      if (!isInboxMessageId(id)) return yield* notFound();
      if (original) {
        const file = yield* Effect.tryPromise(() =>
          downloadOriginal(env.INBOX_MESSAGES, id),
        );
        return file ?? (yield* notFound());
      }
      const message = yield* Effect.tryPromise(() =>
        readMessage(env, id, images, folder !== "trash" && !query.value.images),
      );
      return message
        ? yield* HttpServerResponse.schemaJson(InboxEntry)(
            {
              ...(yield* Effect.tryPromise(() =>
                withSenderAppearances(env.DB, [message]),
              ))[0]!,
              ...(env.DB.readerAccount ? { mailboxId: env.DB.mailboxId } : {}),
            },
            {
              headers: privateHeaders,
            },
          )
        : yield* notFound();
    }).pipe(Effect.catchTags(inboxErrors));

  const remove = (folder: MailFolder) => {
    const bucket: R2Bucket =
      folder === "sent" ? env.SENT_MESSAGES : env.INBOX_MESSAGES;
    const validId = folder === "sent" ? isSentMessageId : isInboxMessageId;
    const deleteMessage = Effect.gen(function* () {
      const { id } = yield* HttpRouter.params;
      if (!validId(id)) return yield* notFound();
      if (yield* Effect.tryPromise(() => hiddenMail(env.DB, id)))
        return HttpServerResponse.empty({
          status: 204,
          headers: privateHeaders,
        });
      const indexed = yield* Effect.tryPromise(() =>
        env.DB.prepare(
          `SELECT id FROM mail_index_messages WHERE mailbox_id = ${mailboxSql(env.DB)} AND id = ?`,
        )
          .bind(id)
          .first(),
      );
      if (!indexed) {
        const object = yield* Effect.tryPromise(() => bucket.head(id));
        if (!object) return yield* notFound();
        const mail = yield* Effect.tryPromise(() =>
          folder === "sent"
            ? describeStoredSent(bucket, object)
            : describeStoredInbox(bucket, object),
        );
        yield* Effect.tryPromise(() =>
          indexMail(
            env.DB,
            mail ?? {
              id,
              folder,
              from:
                object.customMetadata?.envelopeFrom ??
                object.customMetadata?.from ??
                "",
              to:
                object.customMetadata?.envelopeTo ??
                object.customMetadata?.to ??
                "",
              subject: object.customMetadata?.subject ?? "",
              timestamp: storedMailTimestamp(object),
              messageIds: [],
            },
          ),
        );
      }
      if (!(yield* Effect.tryPromise(() => canAccessMailbox(env.DB, "manage"))))
        return yield* jsonError(403, "Request not allowed");
      yield* Effect.tryPromise(() => trashMail(env.DB, id));
      yield* Effect.sync(() => defer(notifyInbox(env)));
      return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
    });
    return Effect.gen(function* () {
      return yield* http.protect(deleteMessage);
    }).pipe(
      Effect.catchTags({
        ...inboxErrors,
        HookDenied: () => jsonError(403, "Request not allowed"),
        UnknownError: () =>
          jsonError(503, "Could not delete this email. Try again."),
      }),
    );
  };

  const readAttachment = (preview: boolean) =>
    Effect.gen(function* () {
      const { id, part } = yield* HttpRouter.params;
      if (
        !isMailMessageId(id) ||
        typeof part !== "string" ||
        !/^(?:0|[1-9]\d{0,2})$/u.test(part)
      )
        return yield* notFound();
      const query = yield* HttpServerRequest.schemaSearchParams(
        Schema.Struct({ trash: Schema.optionalKey(Schema.Literal("1")) }),
      ).pipe(Effect.option);
      if (query._tag === "None")
        return yield* jsonError(400, "Invalid mailbox");
      if (query.value.trash && env.DB.readerAccount) return yield* notFound();
      const available = yield* Effect.tryPromise(async () =>
        query.value.trash
          ? recoverableMail(env.DB, id)
          : !(await hiddenMail(env.DB, id)),
      );
      if (!available) return yield* notFound();
      const position = Number(part);
      if (position >= mimeOptions.maxPartCount) return yield* notFound();
      const response = yield* Effect.tryPromise(() =>
        attachmentResponse(
          isSentMessageId(id) ? env.SENT_MESSAGES : env.INBOX_MESSAGES,
          id,
          position,
          preview,
        ),
      );
      return response
        ? HttpServerResponse.fromWeb(response)
        : yield* notFound();
    }).pipe(Effect.catchTags(inboxErrors));

  const writeInvitation = http
    .protect(
      Effect.gen(function* () {
        const { id, part } = yield* HttpRouter.params;
        const account = env.accountId;
        const position = Number(part);
        if (
          !isInboxMessageId(id) ||
          !part ||
          !/^(?:0|[1-9]\d{0,2})$/u.test(part) ||
          position >= mimeOptions.maxPartCount ||
          !account
        )
          return yield* notFound();
        const body = yield* HttpServerRequest.schemaBodyJson(
          CalendarInvitationWrite,
          { onExcessProperty: "error" },
        ).pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.kibibytes(1),
          ),
          Effect.option,
        );
        if (body._tag === "None")
          return yield* jsonError(
            400,
            "Choose a calendar or review the update again.",
          );
        const invitation = yield* Effect.tryPromise(async () => {
          if (await hiddenMail(env.DB, id)) return null;
          const object = await env.INBOX_MESSAGES.get(id);
          if (!object) return null;
          const mime = await readMailMime(object);
          const attachment =
            mime.status === "complete" && mime.email.attachments[position];
          return attachment ? attachmentInvitation(attachment, position) : null;
        });
        if (!invitation) return yield* notFound();
        const write = body.value;
        if ("revision" in write || "removeRevision" in write) {
          const removing = "removeRevision" in write;
          if (removing !== (invitation.method === "CANCEL"))
            return yield* jsonError(400, "Review the calendar message again.");
          const result = yield* Effect.tryPromise(() =>
            applyCalendarInvitation(
              env.DB,
              account,
              id,
              invitation,
              removing ? write.removeRevision : write.revision,
            ),
          );
          return result
            ? yield* HttpServerResponse.schemaJson(InvitationStatus)(
                result.status,
                {
                  status: result.applied ? 200 : 409,
                  headers: privateHeaders,
                },
              )
            : yield* notFound();
        }
        if (invitation.method !== "REQUEST")
          return yield* jsonError(400, "Review the calendar message again.");
        const result = yield* Effect.tryPromise(() =>
          saveCalendarInvitation(
            env.DB,
            account,
            write.calendarId,
            id,
            invitation,
          ),
        );
        return result
          ? yield* HttpServerResponse.schemaJson(InvitationStatus)(result, {
              headers: privateHeaders,
            })
          : yield* jsonError(404, "The message or calendar is unavailable.");
      }),
    )
    .pipe(
      Effect.catchTags({
        ...inboxErrors,
        HookDenied: () => jsonError(403, "Request not allowed"),
        UnknownError: () =>
          jsonError(503, "Could not save this invitation. Try again."),
      }),
    );

  const updateReadStatus = Effect.gen(function* () {
    const { id } = yield* HttpRouter.params;
    if (!isInboxMessageId(id)) return yield* notFound();
    const body = yield* HttpServerRequest.schemaBodyJson(InboxReadUpdate, {
      onExcessProperty: "error",
    }).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(1),
      ),
      Effect.option,
    );
    if (body._tag === "None")
      return yield* jsonError(400, "Invalid read status");
    const { unread, conversation } = body.value;
    const markConversationRead = !unread && conversation === true;
    const result = yield* Effect.tryPromise(async () => {
      const updated = await setInboxUnreadStatus(
        env.DB,
        id,
        unread,
        ids,
        markConversationRead,
      );
      if (updated) return updated;
      const thread = await loadConversation(env, id);
      return thread.messages.some((message) => message.id === id)
        ? setInboxUnreadStatus(env.DB, id, unread, ids, markConversationRead)
        : null;
    });
    if (!result) return yield* notFound();
    if (result.changed) yield* Effect.sync(() => defer(notifyInbox(env)));
    return yield* HttpServerResponse.schemaJson(InboxReadStatus)(result, {
      headers: privateHeaders,
    });
  });

  const updateArchive = Effect.gen(function* () {
    const { id } = yield* HttpRouter.params;
    if (!isInboxMessageId(id)) return yield* notFound();
    const body = yield* HttpServerRequest.schemaBodyJson(
      ConversationArchiveUpdate,
      {
        onExcessProperty: "error",
      },
    ).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(1),
      ),
      Effect.option,
    );
    if (body._tag === "None")
      return yield* jsonError(400, "Invalid archive status");
    const result = yield* Effect.tryPromise(() =>
      setThreadArchived(env.DB, id, body.value.archived),
    );
    if (result === "forbidden")
      return yield* jsonError(403, "Request not allowed");
    if (result === "missing") return yield* notFound();
    if (result === "stale")
      return yield* jsonError(
        409,
        "A new reply arrived. Review it before archiving.",
      );
    if (result === "changed")
      defer(
        notifyInbox({ ...env, DB: mailDatabase(env.DB, env.DB.mailboxId) }),
      );
    return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
  });

  const recover = Effect.gen(function* () {
    const { id } = yield* HttpRouter.params;
    if (!isMailMessageId(id)) return yield* notFound();
    if (!(yield* Effect.tryPromise(() => canAccessMailbox(env.DB, "manage"))))
      return yield* jsonError(403, "Request not allowed");
    const restored = yield* Effect.tryPromise(() => restoreMail(env.DB, id));
    if (!restored) return yield* notFound();
    defer(notifyInbox(env));
    return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
  });
  const recoverBatch = Effect.gen(function* () {
    const { batchId } = yield* HttpRouter.params;
    if (!Schema.is(TrashBatchId)(batchId)) return yield* notFound();
    if (!(yield* Effect.tryPromise(() => canAccessMailbox(env.DB, "manage"))))
      return yield* jsonError(403, "Request not allowed");
    const restored = yield* Effect.tryPromise(() =>
      restoreTrashBatch(env.DB, batchId),
    );
    if (restored.ids.length) defer(notifyInbox(env));
    return yield* HttpServerResponse.schemaJson(TrashBatchMembers)(restored, {
      headers: privateHeaders,
    });
  });
  const recoveryRoutes = Layer.mergeAll(
    HttpRouter.add(
      "DELETE",
      trashApiPath,
      Effect.gen(function* () {
        return yield* http.protect(
          Effect.gen(function* () {
            yield* Effect.tryPromise(() =>
              Promise.allSettled(
                stores.map(async (store) => {
                  try {
                    if (!(await canAccessMailbox(store.DB, "manage"))) return;
                    await emptyMailTrash(store);
                  } finally {
                    defer(notifyInbox(store));
                  }
                }),
              ).then((results) => {
                if (results.some((result) => result.status === "rejected"))
                  throw new Error("Could not empty all mailboxes");
              }),
            );
            return HttpServerResponse.empty({
              status: 204,
              headers: privateHeaders,
            });
          }),
        );
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not finish emptying Trash. Try again."),
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      trashApiPath,
      Effect.gen(function* () {
        const query = yield* listQuery.pipe(Effect.option);
        if (query._tag === "None")
          return yield* jsonError(400, "Invalid page cursor");
        let cursor: typeof DeletedMailCursor.Type | undefined;
        if (query.value.cursor) {
          const decoded = yield* Effect.try(() =>
            Schema.decodeUnknownSync(DeletedMailCursor)(
              JSON.parse(query.value.cursor!),
            ),
          ).pipe(Effect.option);
          if (decoded._tag === "None")
            return yield* jsonError(400, "Invalid page cursor");
          cursor = decoded.value;
        }
        const page = yield* Effect.tryPromise(() =>
          listTrash(env.DB, cursor, ids),
        );
        return yield* HttpServerResponse.schemaJson(ConversationPage)(
          {
            ...page,
            address: env.receivingAddress ?? null,
            ...(env.INBOX_SEND && env.INBOX_EMAIL_FROM
              ? { sender: env.INBOX_EMAIL_FROM }
              : {}),
            messages: page.messages.map(({ trashBatch, ...mail }) => ({
              ...mail,
              ...(trashBatch ? { trashBatch } : {}),
              latestIncomingId: mail.folder === "inbox" ? mail.id : null,
              lastMessageAt: mail.deletedAt,
              archived: false,
              messageCount: 1,
              unreadCount: 0,
              participants: [{ address: mail.from, name: "" }],
              profiles: [],
            })),
          },
          { headers: privateHeaders },
        );
      }).pipe(Effect.catchTags(inboxErrors)),
    ),
    HttpRouter.add("GET", `${trashApiPath}/:id`, read("trash")),
    HttpRouter.add("GET", `${trashApiPath}/:id/original`, read("trash", true)),
    HttpRouter.add(
      "POST",
      `${trashBatchApiPath}/:batchId/restore`,
      Effect.gen(function* () {
        return yield* http.protect(recoverBatch);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${inboxApiPath}/trash/:id/restore`,
      Effect.gen(function* () {
        return yield* http.protect(recover);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
        }),
      ),
    ),
  );

  const folderRoutes = (folder: MailFolder) => {
    const path = folderApiPath(folder);
    return Layer.mergeAll(
      HttpRouter.add("GET", path, list(folder)),
      HttpRouter.add("GET", `${path}/:id`, read(folder)),
      HttpRouter.add("DELETE", `${path}/:id`, remove(folder)),
    );
  };

  const send = (
    path: HttpRouter.PathInput,
    action: ReturnType<typeof sendEmail> | ReturnType<typeof sendInlineReply>,
  ) =>
    HttpRouter.add(
      "POST",
      path,
      Effect.gen(function* () {
        return yield* http.protect(action);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Sending is temporarily unavailable."),
        }),
      ),
    );

  const conversationPage = async (
    ...args: Parameters<typeof listConversations>
  ) => {
    const page = await listConversations(...args);
    if (!page.messages.length) return { ...page, messages: [] };
    const [matches, messages] = await Promise.all([
      profilesFor(
        env,
        page.messages.flatMap(({ participants }) =>
          participants.map(({ address }) => address),
        ),
      ),
      viewBodyPreviews(page.messages),
    ]);
    const profiles = new Map(matches.map((match) => [match.email, match]));
    return {
      ...page,
      messages: messages.map((message) => ({
        ...message,
        profiles: message.participants.flatMap(({ address }) => {
          const match = profiles.get(normalizePersonEmail(address));
          return match ? [match] : [];
        }),
      })),
    };
  };

  const listThreads = (view: Parameters<typeof listConversations>[2]) =>
    Effect.gen(function* () {
      const query = yield* conversationListQuery.pipe(Effect.option);
      if (query._tag === "None")
        return yield* jsonError(400, "Invalid conversation list parameters");
      const cursor = conversationCursor(query.value.cursor, view);
      if (!cursor) return yield* jsonError(400, "Invalid page cursor");
      const { filters } = query.value;
      const requirePeople = Boolean(
        filters?.people.length || filters?.companies.length,
      );
      const indexing = yield* Effect.tryPromise(() => syncView(requirePeople));
      const page = yield* Effect.tryPromise(() =>
        conversationPage(
          env.DB,
          cursor,
          view,
          filters,
          env.mailboxAddresses,
          undefined,
          ids,
        ),
      );
      const sender = inboxSender(env);
      return yield* HttpServerResponse.schemaJson(ConversationPage)(
        {
          ...page,
          address: env.receivingAddress ?? null,
          ...(sender ? { sender: sender.from } : {}),
          ...(indexing ? { indexing } : {}),
        },
        { headers: privateHeaders },
      );
    }).pipe(Effect.catchTags(inboxErrors));

  const updateSenderRule = Effect.gen(function* () {
    if (!(yield* isJsonRequest))
      return yield* jsonError(415, "Expected a JSON request");
    const rule = yield* HttpServerRequest.schemaBodyJson(SenderRule, {
      onExcessProperty: "error",
    }).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(1),
      ),
      Effect.option,
    );
    if (rule._tag === "None")
      return yield* jsonError(400, "Invalid sender priority");
    if (!(yield* Effect.tryPromise(() => canAccessMailbox(env.DB, "manage"))))
      return yield* jsonError(403, "Request not allowed");
    yield* Effect.tryPromise(() => setSenderRule(env.DB, rule.value, ids));
    yield* Effect.sync(() => defer(notifyInbox(env)));
    return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
  });

  const updateSenderAppearance = Effect.gen(function* () {
    if (!(yield* isJsonRequest))
      return yield* jsonError(415, "Expected a JSON request");
    const body = yield* HttpServerRequest.schemaBodyJson(
      SenderAppearanceUpdate,
      { onExcessProperty: "error" },
    ).pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(1),
      ),
      Effect.option,
    );
    if (body._tag === "None")
      return yield* jsonError(400, "Invalid sender appearance");
    if (!(yield* Effect.tryPromise(() => canAccessMailbox(env.DB, "manage"))))
      return yield* jsonError(403, "Request not allowed");
    yield* Effect.tryPromise(() =>
      setSenderAppearance(env.DB, body.value, ids),
    );
    defer(notifyInbox(env));
    return HttpServerResponse.empty({ status: 204, headers: privateHeaders });
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      inboxSendersPath,
      HttpServerResponse.schemaJson(InboxSenders)(
        webSenderCapabilities(
          sending.senders,
          Boolean(sending.includeSenderIdentities),
        ),
        { headers: privateHeaders },
      ),
    ),
    env.DB.readerAccount ? Layer.empty : recoveryRoutes,
    HttpRouter.add(
      "PATCH",
      senderAppearanceApiPath,
      Effect.gen(function* () {
        return yield* http.protect(updateSenderAppearance);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not update sender appearance."),
        }),
      ),
    ),
    folderRoutes("inbox"),
    folderRoutes("sent"),
    HttpRouter.add(
      "GET",
      inboxVersionPath,
      Effect.gen(function* () {
        const { since } = yield* HttpServerRequest.ParsedSearchParams;
        const row = yield* Effect.tryPromise(() =>
          env.DB.prepare(
            `SELECT ${inboxVersionSql(env.DB, mailScopeSql(env.DB, ids))} AS version`,
          ).first<{ version: number }>(),
        );
        const version = row?.version ?? 0;
        return since === String(version)
          ? HttpServerResponse.empty({ status: 204, headers: privateHeaders })
          : yield* HttpServerResponse.schemaJson(InboxVersion)(
              { version },
              { headers: privateHeaders },
            );
      }).pipe(Effect.catchTags(inboxErrors)),
    ),
    HttpRouter.add(
      "GET",
      inboxUnreadPath,
      Effect.gen(function* () {
        const unread = yield* Effect.tryPromise(() => inboxUnread(env.DB, ids));
        const sender = inboxSender(env);
        return yield* HttpServerResponse.schemaJson(InboxUnread)(
          {
            ...unread,
            ...(sender
              ? {
                  sender: sender.from,
                  senders: sending.senders.map(({ address }) => address),
                }
              : {}),
          },
          { headers: privateHeaders },
        );
      }).pipe(Effect.catchTags(inboxErrors)),
    ),
    HttpRouter.add(
      "PATCH",
      `${inboxApiPath}/:id/read`,
      Effect.gen(function* () {
        return yield* http.protect(updateReadStatus);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not update read status. Try again."),
        }),
      ),
    ),
    HttpRouter.add("GET", conversationsApiPath, listThreads("inbox")),
    HttpRouter.add("GET", noiseApiPath, listThreads("noise")),
    env.DB.readerAccount
      ? Layer.empty
      : HttpRouter.add(
          "GET",
          noiseSendersApiPath,
          Effect.gen(function* () {
            const senders = yield* Effect.tryPromise(() =>
              readNoiseSenders(env.DB),
            );
            return yield* HttpServerResponse.schemaJson(NoiseSenders)(senders, {
              headers: privateHeaders,
            });
          }).pipe(Effect.catchTags(inboxErrors)),
        ),
    HttpRouter.add("GET", archiveApiPath, listThreads("archive")),
    HttpRouter.add("GET", allMailApiPath, listThreads("all")),
    HttpRouter.add(
      "PATCH",
      senderRuleApiPath,
      Effect.gen(function* () {
        return yield* http.protect(updateSenderRule);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not update sender priority."),
        }),
      ),
    ),
    HttpRouter.add(
      "PATCH",
      `${conversationsApiPath}/:id/archive`,
      Effect.gen(function* () {
        return yield* http.protect(updateArchive);
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not update Archive. Try again."),
        }),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      `${conversationsApiPath}/:id`,
      Effect.gen(function* () {
        return yield* http.protect(
          Effect.gen(function* () {
            const { id } = yield* HttpRouter.params;
            if (!isMailMessageId(id)) return yield* notFound();
            if (
              !(yield* Effect.tryPromise(() =>
                canAccessMailbox(env.DB, "manage"),
              ))
            )
              return yield* jsonError(403, "Request not allowed");
            const deleted = yield* Effect.tryPromise(() =>
              trashConversation(env.DB, id),
            );
            if (!deleted.ids.length) return yield* notFound();
            defer(notifyInbox(env));
            return yield* HttpServerResponse.schemaJson(TrashedConversation)(
              deleted,
              { headers: privateHeaders },
            );
          }),
        );
      }).pipe(
        Effect.catchTags({
          ...inboxErrors,
          HookDenied: () => jsonError(403, "Request not allowed"),
          UnknownError: () =>
            jsonError(503, "Could not delete this conversation. Try again."),
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      `${conversationsApiPath}/:id`,
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!isMailMessageId(id)) return yield* notFound();
        const query = yield* conversationThreadQuery.pipe(Effect.option);
        if (query._tag === "None")
          return yield* jsonError(400, "Invalid conversation parameters");
        const { view, filters } = query.value;
        const thread = yield* Effect.tryPromise(() => conversationThread(id));
        if (!thread.messages.length) return yield* notFound();
        const addresses = thread.messages.flatMap(
          ({ people }) => people?.members.map(({ address }) => address) ?? [],
        );
        const [profiles, messages, page] = yield* Effect.tryPromise(() =>
          Promise.all([
            profilesFor(env, addresses),
            viewBodyPreviews(thread.messages),
            view && supportsMailFilters(view)
              ? conversationPage(
                  env.DB,
                  { id: "", timestamp: null },
                  view,
                  filters && { ...filters, status: "all" },
                  env.mailboxAddresses,
                  id,
                )
              : undefined,
          ]),
        );
        const summary = page?.messages[0];
        return yield* HttpServerResponse.schemaJson(Conversation)(
          { ...thread, messages, profiles, ...(summary ? { summary } : {}) },
          { headers: privateHeaders },
        );
      }).pipe(Effect.catchTags(inboxErrors)),
    ),
    HttpRouter.add("GET", `${inboxApiPath}/:id/original`, read("inbox", true)),
    HttpRouter.add(
      "GET",
      `${inboxApiPath}/:id/attachments/:part`,
      readAttachment(false),
    ),
    HttpRouter.add(
      "GET",
      `${inboxApiPath}/:id/attachments/:part/preview`,
      readAttachment(true),
    ),
    HttpRouter.add("POST", inboxInvitationRoute, writeInvitation),
    send(inboxSendPath, sendEmail(env, defer, sending, view?.replyStore)),
    send(
      `${inboxApiPath}/:id/reply`,
      sendInlineReply(env, defer, sending, view),
    ),
  );
};
