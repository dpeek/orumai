import type { D1Database } from "@cloudflare/workers-types";
import type { InboxSenders } from "../inbox-contract.ts";
import { defaultMailboxId } from "../mail-settings-contract.ts";
import { ownerId } from "./auth.ts";
import {
  activeSenderAddress,
  type MailSenderBindings,
} from "./mail-delivery.ts";

// An exact receiving route makes a mailbox assignable. Older sending
// identities may still belong to Personal even when their route does not.
export const assignableMailboxesSql = `
  SELECT b.id, r.address, coalesce(a.can_send = 1 AND identity.owner_account_id = ?1, 0) AS canSend
  FROM mail_inbound_routes r
  JOIN mailboxes b ON b.id = r.mailbox_id
  LEFT JOIN mailbox_addresses a ON a.address = r.address
  LEFT JOIN mailboxes identity ON identity.id = a.mailbox_id
  WHERE b.owner_account_id = ?1 AND b.id <> '${defaultMailboxId}'
`;

export const activeWebSender = (address: string, env: MailSenderBindings) =>
  Boolean(
    env.INBOX_SEND && env.INBOX_SEND_LIMIT && activeSenderAddress(address, env),
  );

export type WebMailSender = { address: string; mailboxId: string };

export const webSenderCapabilities = (
  senders: readonly WebMailSender[],
  shared: boolean,
): typeof InboxSenders.Type => ({
  senders: senders.map(({ address }) => address),
  ...(shared ? { senderIdentities: senders } : {}),
});

// Legacy sending identities can still point at Personal after the receiving
// routes were split. Use the exact route for new web Sent copies when it exists.
export const webMailSenders = async (
  env: MailSenderBindings & { DB: D1Database },
  accountId: string,
) => {
  if (!env.INBOX_SEND || !env.INBOX_SEND_LIMIT) return [];
  const query =
    accountId === ownerId
      ? env.DB.prepare(
          `SELECT a.address, b.id AS mailboxId
     FROM mailbox_addresses a
     JOIN mailboxes identity ON identity.id = a.mailbox_id
     LEFT JOIN mail_inbound_routes r ON r.address = a.address
     JOIN mailboxes b ON b.id = coalesce(r.mailbox_id, a.mailbox_id)
     WHERE a.can_send = 1 AND identity.owner_account_id = ?1
       AND b.owner_account_id = ?1 AND (r.address IS NOT NULL OR a.address = ?2)
     ORDER BY (a.address = ?2) DESC, a.address`,
        ).bind(ownerId, env.INBOX_EMAIL_FROM ?? "")
      : env.DB.prepare(
          `SELECT m.address, m.id AS mailboxId
       FROM (${assignableMailboxesSql}) m
       JOIN mailbox_grants g ON g.mailbox_id = m.id
       JOIN accounts a ON a.id = g.account_id
       WHERE g.account_id = ?2 AND a.active = 1 AND g.can_read = 1
         AND g.can_send_as = 1 AND m.canSend = 1
       ORDER BY (m.address = ?3) DESC, m.address`,
        ).bind(ownerId, accountId, env.INBOX_EMAIL_FROM ?? "");
  const { results } = await query.all<WebMailSender>();
  return results.filter(({ address }) => activeWebSender(address, env));
};
