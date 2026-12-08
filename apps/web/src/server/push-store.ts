import type { D1Database } from "@cloudflare/workers-types";
import {
  defaultMailboxId,
  mailboxAccess,
  type MailDatabase,
} from "./mailbox.ts";

export const pushLifetimeMs = 24 * 60 * 60 * 1000;
// Check the device session both when enqueueing and immediately before sending.
export const livePushSession = `EXISTS (
  SELECT 1 FROM oneapp_auth_sessions s
  JOIN accounts a ON a.id = s.subject_id AND a.security_revision = s.security_revision
  WHERE s.session_id = p.session_id AND s.subject_id = p.account_id
    AND s.security_revision = p.security_revision AND a.active = 1
    AND s.expires_at > ? AND s.absolute_expires_at > ?
)`;

// The caller joins the target mailbox b to the subscription's account.
export const mailPushBinding = `p.mailbox_id IN (b.id, '${defaultMailboxId}')
  AND ${mailboxAccess("b.id", "p.account_id")}
  AND EXISTS (SELECT 1 FROM mailboxes bound
    WHERE bound.id = p.mailbox_id AND bound.owner_account_id = p.account_id)`;

export const enqueueMailPush = (
  db: MailDatabase,
  id: string,
  timestamp: number,
  now = Date.now(),
) =>
  db
    .prepare(
      `INSERT OR IGNORE INTO mail_push_outbox
    (mailbox_id, message_id, subscription_id, created_at, next_attempt_at)
    SELECT b.id, ?, p.id, ?, ? FROM push_subscriptions p
    JOIN mailboxes b ON b.id = ? AND b.owner_account_id = p.account_id
    WHERE ${mailPushBinding}
      AND p.created_at <= ? AND ? > ? AND ${livePushSession}`,
    )
    .bind(
      id,
      timestamp,
      now,
      db.mailboxId,
      timestamp,
      timestamp,
      now - pushLifetimeMs,
      now,
      now,
    );

export const removeSessionPush = (db: D1Database, sessionId: string) =>
  db
    .prepare("DELETE FROM push_subscriptions WHERE session_id = ?")
    .bind(sessionId)
    .run();
