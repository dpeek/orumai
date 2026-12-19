import { selectedMailbox } from "./mailbox-client.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import {
  ReplyCompletion,
  replyCompletionHeader,
  sentCopyHeader,
  sentMailboxHeader,
  sentMessageHeader,
  SentMessageId,
  SenderUnavailable,
} from "./inbox-contract.ts";

const uncertainSend = "Could not confirm whether the email was sent.";
const decodeError = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.String }),
);

export const SentConfirmation = {
  saved: Schema.Boolean,
  sentId: Schema.NullOr(SentMessageId),
  sentMailboxId: Schema.optionalKey(MailboxId),
  completion: Schema.NullOr(ReplyCompletion),
};
const decodeSentId = Schema.decodeUnknownOption(SentMessageId);
const decodeMailboxId = Schema.decodeUnknownOption(MailboxId);
const decodeCompletion = Schema.decodeUnknownOption(ReplyCompletion);
const decodeSenderUnavailable = Schema.decodeUnknownOption(SenderUnavailable);

export const senderOptions = (
  senders: readonly string[],
  selected: string | null,
) => [
  {
    value: "",
    label:
      selected && !senders.includes(selected)
        ? `${selected} (unavailable)`
        : "Choose a sender",
  },
  ...senders.map((address) => ({ value: address, label: address })),
];

type SendResult =
  | { _tag: "SessionExpired" }
  | {
      _tag: "Sent";
      saved: boolean;
      sentId: string | null;
      sentMailboxId?: string;
      completion: typeof ReplyCompletion.Type | null;
    }
  | { _tag: "Failed"; error: string }
  | ({ _tag: "SenderUnavailable" } & typeof SenderUnavailable.Type);

export const sentNotice = (
  saved: boolean,
  completion: typeof ReplyCompletion.Type | null,
) =>
  [
    "Email sent.",
    ...(saved ? [] : ["Could not save a copy in Sent."]),
    ...(completion === "new-mail"
      ? ["New mail arrived. The conversation is still in Inbox."]
      : []),
    ...(completion === "failed"
      ? ["Could not mark the conversation done. You can mark it done manually."]
      : []),
  ].join(" ");

export const sendInboxRequest = async (
  path: string,
  message: object,
  signal: AbortSignal,
  mailboxId = selectedMailbox(),
): Promise<SendResult> => {
  try {
    const response = await fetch(mailboxUrl(path, mailboxId), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify(message),
      signal,
    });
    if (response.status === 401) return { _tag: "SessionExpired" };
    if (response.status === 204) {
      const sentId = decodeSentId(response.headers.get(sentMessageHeader));
      const mailbox = decodeMailboxId(response.headers.get(sentMailboxHeader));
      const completion = decodeCompletion(
        response.headers.get(replyCompletionHeader),
      );
      return {
        _tag: "Sent",
        saved: response.headers.get(sentCopyHeader) !== "failed",
        sentId: sentId._tag === "Some" ? sentId.value : null,
        ...(mailbox._tag === "Some" ? { sentMailboxId: mailbox.value } : {}),
        completion: completion._tag === "Some" ? completion.value : null,
      };
    }
    const body = await response.json();
    if (response.status === 409) {
      const unavailable = decodeSenderUnavailable(body);
      if (unavailable._tag === "Some")
        return { _tag: "SenderUnavailable", ...unavailable.value };
    }
    const result = decodeError(body);
    if (result._tag === "Some")
      return { _tag: "Failed", error: result.value.error };
  } catch {
    return { _tag: "Failed", error: uncertainSend };
  }
  return { _tag: "Failed", error: uncertainSend };
};
