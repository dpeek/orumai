import type { McpServer } from "@modelcontextprotocol/server";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { InboxMessageId, mailMessageLink } from "../inbox-contract.ts";
import { ownerId } from "./auth.ts";
import { notifyInbox } from "./mail-delivery.ts";
import { setInboxUnread, setThreadArchived } from "./mail-index.ts";
import {
  mailDatabase,
  sharedMailboxGrant,
  type MailDatabase,
} from "./mailbox.ts";
import { result, runTool, standardSchema, toolFailure } from "./mcp-tool.ts";

const ReadInput = Schema.Struct({
  messageId: InboxMessageId,
  read: Schema.Boolean,
});
const ArchiveInput = Schema.Struct({
  latestIncomingId: InboxMessageId,
  archived: Schema.Boolean,
});
const annotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

type MailStore = Pick<WorkerEnv, "INBOX_UPDATES"> & { DB: MailDatabase };

export const registerMailReadStateTool = (
  server: McpServer,
  origin: string,
  ownedMailStore: (messageId: string) => Promise<MailStore>,
  defer: (work: Promise<unknown>) => void,
) => {
  const url = (id: string) => new URL(mailMessageLink(id), origin).href;
  server.registerTool(
    "set_mail_read",
    {
      title: "Set whether an incoming message is read",
      description:
        "Set read to true to mark one incoming message read, or false to mark it unread.",
      inputSchema: standardSchema(ReadInput),
      outputSchema: standardSchema(
        Schema.Struct({ ...ReadInput.fields, url: Schema.String }),
      ),
      annotations,
    },
    ({ messageId, read }) =>
      runTool("Could not change the mail read state.", async () => {
        const store = await ownedMailStore(messageId);
        const update = await setInboxUnread(store.DB, messageId, !read);
        if (update === "missing") return toolFailure("Mail message not found.");
        if (update === "changed") defer(notifyInbox(store));
        return result({ messageId, read, url: url(messageId) });
      }),
  );
};

export const registerMailArchiveTool = (
  server: McpServer,
  {
    APP_ORIGIN,
    DB,
    INBOX_UPDATES,
  }: Pick<WorkerEnv, "APP_ORIGIN" | "DB" | "INBOX_UPDATES">,
  accountId: string,
  defer: (work: Promise<unknown>) => void,
) => {
  const readerAccount = accountId === ownerId ? undefined : accountId;
  const readable = readerAccount
    ? sharedMailboxGrant("b.id", "?2")
    : "b.owner_account_id = ?2";
  server.registerTool(
    "set_mail_archived",
    {
      title: "Archive a conversation or move it back to Inbox",
      description:
        "Set archived to true to archive a conversation, or false to move it back to Inbox. Use the latestIncomingId from search_mail or get_mail_thread after reviewing the conversation. If it has changed, review the new mail before retrying.",
      inputSchema: standardSchema(ArchiveInput),
      outputSchema: standardSchema(
        Schema.Struct({ ...ArchiveInput.fields, url: Schema.String }),
      ),
      annotations,
    },
    ({ latestIncomingId, archived }) =>
      runTool("Could not change the mail archive state.", async () => {
        const { results } = await DB.prepare(
          `SELECT b.id FROM mailboxes b
           WHERE ${readable} AND EXISTS (
             SELECT 1 FROM mail_index_messages m
             WHERE m.mailbox_id = b.id AND m.id = ?1
               AND m.folder = 'inbox' AND m.deleted = 0
           )
           LIMIT 2`,
        )
          .bind(latestIncomingId, accountId)
          .all<{ id: string }>();
        const [mailbox] = results;
        if (!mailbox) return toolFailure("Mail message not found.");
        if (results.length > 1)
          return toolFailure(
            "Ambiguous mail message ID. It matches more than one readable mailbox.",
          );
        const update = await setThreadArchived(
          mailDatabase(DB, mailbox.id, readerAccount),
          latestIncomingId,
          archived,
          { requireLatest: true },
        );
        if (update === "missing") return toolFailure("Mail message not found.");
        if (update === "forbidden")
          return toolFailure("Mail archive access is not allowed.");
        if (update === "stale")
          return toolFailure(
            "Mail triage conflict. Review the newest incoming message before retrying.",
          );
        if (update === "changed")
          defer(
            notifyInbox({ DB: mailDatabase(DB, mailbox.id), INBOX_UPDATES }),
          );
        return result({
          latestIncomingId,
          archived,
          url: new URL(mailMessageLink(latestIncomingId), APP_ORIGIN).href,
        });
      }),
  );
};
