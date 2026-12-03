import type { D1Database } from "@cloudflare/workers-types";
import { ownerId } from "./auth.ts";
import {
  activeSenderAddress,
  type MailSenderBindings,
} from "./mail-delivery.ts";

// Legacy sending identities can still point at Personal after the receiving
// routes were split. Use the exact route for new web Sent copies when it exists.
export const webMailSenders = async (
  env: MailSenderBindings & { DB: D1Database },
) => {
  if (!env.INBOX_SEND || !env.INBOX_SEND_LIMIT) return [];
  const { results } = await env.DB.prepare(
    `SELECT a.address, b.id AS mailboxId
     FROM mailbox_addresses a
     JOIN mailboxes identity ON identity.id = a.mailbox_id
     LEFT JOIN mail_inbound_routes r ON r.address = a.address
     JOIN mailboxes b ON b.id = coalesce(r.mailbox_id, a.mailbox_id)
     WHERE a.can_send = 1 AND identity.owner_account_id = ?1
       AND b.owner_account_id = ?1 AND (r.address IS NOT NULL OR a.address = ?2)
     ORDER BY (a.address = ?2) DESC, a.address`,
  )
    .bind(ownerId, env.INBOX_EMAIL_FROM ?? "")
    .all<{ address: string; mailboxId: string }>();
  return results.filter(({ address }) => activeSenderAddress(address, env));
};
