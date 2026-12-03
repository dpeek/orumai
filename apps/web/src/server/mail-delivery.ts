import type { R2Bucket, RateLimit, SendEmail } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  ComposeRecipient,
  inboxChanged,
  splitRecipients,
  type InboxDraft,
  type ReplyCompletion,
} from "../inbox-contract.ts";
import { mailDomains } from "../mail-settings-contract.ts";
import { indexMail, setThreadArchived } from "./mail-index.ts";
import { searchableMailText } from "./mail-body-index.ts";
import { ownerId } from "./auth.ts";
import {
  defaultMailboxId,
  findMailbox,
  mailboxReaders,
  type MailDatabase,
} from "./mailbox.ts";
import { workspaceSocketName } from "./workspace-events.ts";
import { describeSent, saveSent, type SentReply } from "./sent-mail.ts";

export type MailSenderBindings = {
  INBOX_EMAIL_FROM?: string | undefined;
  INBOX_SENDING_DOMAINS?: readonly string[];
  INBOX_SEND?: SendEmail;
  INBOX_SEND_LIMIT?: RateLimit;
};

type MailDeliveryStore = Pick<WorkerEnv, "INBOX_UPDATES"> &
  Pick<MailSenderBindings, "INBOX_SENDING_DOMAINS"> & {
    DB: MailDatabase;
    SENT_MESSAGES: R2Bucket;
  };

export const sendRateLimitMessage = "Sending limit reached. Try again later.";
export const uncertainDelivery = { status: "uncertain" } as const;
export const rejectedDelivery = (httpStatus: number, message: string) => ({
  status: "rejected" as const,
  httpStatus,
  message,
});

export const notifyInbox = async ({
  INBOX_UPDATES,
  DB,
}: Pick<WorkerEnv, "INBOX_UPDATES"> & { DB: MailDatabase }) => {
  if (!INBOX_UPDATES) return;
  try {
    if (DB.readerAccount) {
      const account = DB.readerAccount;
      await Promise.all(
        [workspaceSocketName(account), DB.mailboxId].map((name) =>
          INBOX_UPDATES.getByName(name).publish(
            inboxChanged,
            account,
            DB.mailboxId,
          ),
        ),
      );
      return;
    }
    const ids = [DB.mailboxId];
    if (
      DB.mailboxId !== defaultMailboxId &&
      (await findMailbox(DB, DB.mailboxId, ownerId))
    )
      ids.push(defaultMailboxId);
    const readers = await mailboxReaders(DB);
    await Promise.all([
      ...ids.map((id) => INBOX_UPDATES.getByName(id).publish()),
      ...readers.map((account) =>
        INBOX_UPDATES.getByName(workspaceSocketName(account)).publish(
          inboxChanged,
          account,
          DB.mailboxId,
        ),
      ),
    ]);
  } catch {
    console.warn("Could not notify Inbox subscribers");
  }
};

// R2 lists keys in ascending order, so new messages sort newest first.
const newestFirstKey = (date: number) => {
  const time = String(9_999_999_999_999 - date).padStart(13, "0");
  return `0-${time}-${crypto.randomUUID()}`;
};

export const inboxMessageKey = () => `${newestFirstKey(Date.now())}.eml`;

export const inboxSender = (env: MailSenderBindings) => {
  const {
    INBOX_EMAIL_FROM: from,
    INBOX_SEND: binding,
    INBOX_SEND_LIMIT: limit,
  } = env;
  return from && binding && limit ? { from, binding, limit } : null;
};

const isMailboxAddress = Schema.is(ComposeRecipient);

export const activeSendingDomains = (env: MailSenderBindings) =>
  mailDomains.filter((domain) => env.INBOX_SENDING_DOMAINS?.includes(domain));

export const activeSenderAddress = (
  address: string,
  env: MailSenderBindings,
) => {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  return (
    isMailboxAddress(address) &&
    activeSendingDomains(env).some((active) => active === domain)
  );
};

export const sendDraft = Effect.fnUntraced(function* (
  binding: SendEmail,
  env: MailDeliveryStore,
  defer: (work: Promise<unknown>) => void,
  message: typeof InboxDraft.Type & { from: string },
  reply: SentReply | undefined,
  completeThrough: string | undefined,
  originalStore: Pick<MailDeliveryStore, "DB" | "INBOX_UPDATES"> & {
    anchorId?: string;
  } = env,
) {
  const { attachments, cc, ...body } = message;
  const address = message.from.trim();
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1).toLowerCase();
  if (!activeSenderAddress(address, env))
    return rejectedDelivery(503, "Sending is unavailable for this address.");
  const from = `${address.slice(0, at)}@${domain}`;

  const sent = yield* Effect.tryPromise({
    try: () =>
      binding.send({
        ...body,
        from,
        to: message.to.includes(",") ? splitRecipients(message.to) : message.to,
        ...(cc ? { cc: splitRecipients(cc) } : {}),
        ...(attachments
          ? {
              attachments: attachments.map((file) => ({
                ...file,
                disposition: "attachment" as const,
                content: Uint8Array.fromBase64(file.content),
              })),
            }
          : {}),
        ...(reply?.headers ? { headers: reply.headers } : {}),
      }),
    catch: (error) =>
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : undefined,
  }).pipe(Effect.result);
  if (sent._tag === "Success") {
    if (!sent.success?.messageId) return uncertainDelivery;
    const sentAt = Date.now();
    const record = {
      ...message,
      from,
      id: newestFirstKey(sentAt),
      sentAt,
      providerMessageId: sent.success.messageId,
      ...(reply ? { reply } : {}),
    };
    const saved = yield* saveSent(env.SENT_MESSAGES, record);
    if (saved)
      yield* Effect.promise(() =>
        indexMail(env.DB, {
          ...describeSent(record),
          bodyText: searchableMailText(record),
        }).catch(() => {
          console.warn("Could not index sent email");
        }),
      );
    let completion: typeof ReplyCompletion.Type | null = null;
    if (reply && completeThrough) {
      const result = yield* Effect.promise(() =>
        setThreadArchived(originalStore.DB, completeThrough, true, {
          anchorId: originalStore.anchorId ?? reply.originalId,
        }).catch(() => {
          console.warn("Could not mark replied conversation done");
          return "missing" as const;
        }),
      );
      completion =
        result === "stale"
          ? "new-mail"
          : result === "missing"
            ? "failed"
            : "done";
    }
    if (saved) defer(notifyInbox(env));
    if (
      completion === "done" &&
      (!saved || env.DB.mailboxId !== originalStore.DB.mailboxId)
    )
      defer(notifyInbox(originalStore));
    return {
      status: "sent" as const,
      messageId: saved ? record.id : null,
      completion,
    };
  }
  switch (sent.failure) {
    case "E_VALIDATION_ERROR":
      return rejectedDelivery(400, "Cloudflare rejected the email format.");
    case "E_RECIPIENT_SUPPRESSED":
      return rejectedDelivery(
        422,
        "Cloudflare has suppressed this recipient address.",
      );
    case "E_RECIPIENT_NOT_ALLOWED":
    case "E_RECIPIENT_PLAN_RESTRICTED":
      return rejectedDelivery(
        422,
        "Cloudflare does not allow sending to this address.",
      );
    case "E_DELIVERY_FAILED":
      return rejectedDelivery(
        422,
        "Cloudflare could not deliver the email to this address.",
      );
    case "E_RATE_LIMIT_EXCEEDED":
    case "E_DAILY_LIMIT_EXCEEDED":
      return rejectedDelivery(429, sendRateLimitMessage);
    default:
      return uncertainDelivery;
  }
}, Effect.withTracerEnabled(false));

export type MailDelivery = Effect.Success<ReturnType<typeof sendDraft>>;
