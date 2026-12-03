import {
  defaultCalendarId,
  defaultCalendarName,
} from "../calendar-contract.ts";
import type { InvitationStatus } from "../inbox-contract.ts";
import type { readCalendarInvitation } from "./calendar-ical.ts";
import { ownerId } from "./auth.ts";
import {
  mailboxSql,
  sharedMailboxGrant,
  type MailDatabase,
} from "./mailbox.ts";

type Invitation = ReturnType<typeof readCalendarInvitation>;
type Receipt = { event_id: string | null };
const status = (row: Receipt | null): InvitationStatus =>
  row === null
    ? { state: "available" }
    : row.event_id === null
      ? { state: "removed" }
      : { state: "saved", eventId: row.event_id };

export const invitationStatuses = async (
  db: MailDatabase,
  account: string,
  identities: readonly Invitation["identity"][],
) => {
  const { results } = await db
    .prepare(
      `SELECT input.key AS position, e.id AS event_id
     FROM json_each(?2) AS input
     JOIN calendar_invitations i ON i.account_id = ?1
       AND i.organizer = input.value ->> '$.organizer' AND i.uid = input.value ->> '$.uid'
     LEFT JOIN calendar_events e ON e.id = i.event_id AND e.account_id = i.account_id AND e.deleted = 0`,
    )
    .bind(account, JSON.stringify(identities))
    .all<Receipt & { position: number }>();
  const rows = new Map(results.map((row) => [row.position, row]));
  return identities.map((_, index) => status(rows.get(index) ?? null));
};

export const saveCalendarInvitation = async (
  db: MailDatabase,
  account: string,
  calendarId: string,
  messageId: string,
  invitation: Invitation,
) => {
  const id = crypto.randomUUID();
  const { ics, firstDay, lastDay } = invitation.localCopy(id);
  const { organizer, uid } = invitation.identity;
  const mailbox = mailboxSql(db);
  const readable = `EXISTS (
    SELECT 1 FROM mailboxes b WHERE b.id = ${mailbox}
      AND CASE WHEN ?1 = '${ownerId}' THEN b.owner_account_id = ?1
               ELSE ${sharedMailboxGrant("b.id", "?1")} END
  ) AND NOT EXISTS (
    SELECT 1 FROM mail_index_messages WHERE mailbox_id = ${mailbox} AND id = ?2 AND deleted <> 0
  )`;
  const writes = [
    ...(calendarId === defaultCalendarId
      ? [
          db
            .prepare(
              `INSERT INTO calendars (account_id, id, name, name_key)
           SELECT ?1, ?3, ?4, ?5 WHERE ${readable}
           ON CONFLICT (account_id, id) DO NOTHING`,
            )
            .bind(
              account,
              messageId,
              defaultCalendarId,
              defaultCalendarName,
              defaultCalendarName.toLowerCase(),
            ),
        ]
      : []),
    db
      .prepare(
        `INSERT INTO calendar_invitations (account_id, organizer, uid, event_id)
       SELECT ?1, ?4, ?5, ?6 WHERE ${readable}
         AND EXISTS (SELECT 1 FROM calendars WHERE account_id = ?1 AND id = ?3)
       ON CONFLICT (account_id, organizer, uid) DO NOTHING`,
      )
      .bind(account, messageId, calendarId, organizer, uid, id),
    // Only the winning receipt inserts an event. A failed insert rolls back
    // the receipt in the same D1 transaction.
    db
      .prepare(
        `INSERT INTO calendar_events (account_id, calendar_id, uid, id, revision, ics, first_day, last_day)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE EXISTS (
         SELECT 1 FROM calendar_invitations WHERE account_id = ?1
           AND organizer = ?9 AND uid = ?10 AND event_id = ?4
       )`,
      )
      .bind(
        account,
        calendarId,
        `${id}@oneapp`,
        id,
        crypto.randomUUID(),
        ics,
        firstDay,
        lastDay,
        organizer,
        uid,
      ),
    db
      .prepare(
        `SELECT e.id AS event_id
       FROM calendar_invitations i
       LEFT JOIN calendar_events e ON e.id = i.event_id AND e.account_id = i.account_id AND e.deleted = 0
       WHERE i.account_id = ?1 AND i.organizer = ?4 AND i.uid = ?5 AND ${readable}
         AND EXISTS (SELECT 1 FROM calendars WHERE account_id = ?1 AND id = ?3)`,
      )
      .bind(account, messageId, calendarId, organizer, uid),
  ];
  const result = (await db.batch<Receipt>(writes)).at(-1)?.results[0];
  return result ? status(result) : null;
};
