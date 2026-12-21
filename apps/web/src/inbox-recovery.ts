import { matchMessage } from "@orumai/ui/match-message";
import { selectedMailbox } from "./mailbox-client.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { MailboxId } from "@orumai/core/mail-import";
import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import {
  MailMessageId,
  trashApiPath,
  TrashBatchId,
  TrashBatchMembers,
  trashBatchRestoreApi,
} from "./inbox-contract.ts";

// Shared by Trash's Restore action and notification Undo.
export const Model = Schema.Struct({
  restoring: Schema.NullOr(MailMessageId),
  subject: Schema.optional(Schema.String),
  batchId: Schema.optionalKey(TrashBatchId),
  mailboxId: Schema.optionalKey(MailboxId),
  request: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;
export const initial: Model = {
  restoring: null,
  request: null,
};
export const Message = MessageSchema.TaggedEnum({
  Restore: {
    id: MailMessageId,
    subject: Schema.optional(Schema.String),
    batchId: Schema.optionalKey(TrashBatchId),
    mailboxId: Schema.optionalKey(MailboxId),
  },
  Restored: {
    request: Schema.String,
    id: MailMessageId,
    members: Schema.optionalKey(TrashBatchMembers),
  },
  Failed: { request: Schema.String },
  SessionExpired: { request: Schema.String },
});
type Message = typeof Message.Type;
const Restore = Command.define("RestoreDeletedMail", {
  args: {
    request: Schema.String,
    id: MailMessageId,
    batchId: Schema.optionalKey(TrashBatchId),
    mailboxId: Schema.optionalKey(MailboxId),
  },
  messages: [Message.Restored, Message.Failed, Message.SessionExpired],
  execute: ({ request, id, batchId, mailboxId }) =>
    Effect.tryPromise(async (signal) => {
      const path = batchId
        ? trashBatchRestoreApi(batchId)
        : `${trashApiPath}/${id}/restore`;
      const response = await fetch(
        mailboxUrl(path, mailboxId ?? selectedMailbox()),
        {
          method: "POST",
          headers: { "x-effect-auth-csrf": "1" },
          signal,
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.Failed({ request });
      if (!batchId) return Message.Restored({ request, id });
      const members = Schema.decodeUnknownSync(TrashBatchMembers)(
        await response.json(),
      );
      return Message.Restored({ request, id, members });
    }).pipe(Effect.catch(() => Effect.succeed(Message.Failed({ request })))),
});
export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  matchMessage<Update.Return<Model, Message>>()(message, {
    Restore: ({ id, subject, batchId, mailboxId }) => {
      if (model.request) return { model };
      const request = crypto.randomUUID();
      const scope = {
        ...(batchId && { batchId }),
        ...(mailboxId && { mailboxId }),
      };
      return {
        model: { ...model, request, restoring: id, subject, ...scope },
        commands: [Restore({ request, id, ...scope })],
      };
    },
    Restored: ({ request, id }) => ({
      model:
        model.request === request && model.restoring === id ? initial : model,
    }),
    Failed: ({ request }) => ({
      model: model.request === request ? initial : model,
    }),
    SessionExpired: () => ({ model }),
  });
