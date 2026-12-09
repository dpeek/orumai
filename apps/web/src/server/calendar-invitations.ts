import {
  defaultCalendarId,
  defaultCalendarName,
} from "../calendar-contract.ts";
import type { InvitationStatus } from "../inbox-contract.ts";
import { calendarTimeZone } from "../calendar-time.ts";
import {
  savedInvitationEvent,
  type readCalendarMessage,
} from "./calendar-ical.ts";
import { calendarEventDeletion } from "./calendar-tables.ts";
import { mailboxSql, mailboxAccess, type MailDatabase } from "./mailbox.ts";

type CalendarMessage = ReturnType<typeof readCalendarMessage>;
type Invitation = Extract<CalendarMessage, { method: "REQUEST" }>;
type Receipt = {
  receipt_id: string | null;
  event_id: string | null;
  revision: string | null;
  ics: string | null;
  calendar_name: string | null;
  sequence: number | null;
  dtstamp: string | null;
  recurring: number | null;
};

const orderingUnknown = (row: Receipt) =>
  row.sequence === null || row.dtstamp === null;

const reviewUpdate = (row: Receipt, invitation: Invitation) => {
  const { version } = invitation;
  if (row.recurring || invitation.recurring || !version || row.ics === null)
    return null;
  if (
    row.sequence !== null &&
    row.dtstamp !== null &&
    (version.sequence < row.sequence ||
      (version.sequence === row.sequence && version.dtstamp <= row.dtstamp))
  )
    return null;
  return savedInvitationEvent(row.ics);
};

const status = (
  row: Receipt | null,
  invitation: CalendarMessage,
): InvitationStatus => {
  if (row === null || row.receipt_id === null) return { state: "available" };
  if (row.event_id === null || row.revision === null)
    return { state: "removed" };
  if (invitation.method === "CANCEL") {
    const saved = !row.recurring && row.ics && savedInvitationEvent(row.ics);
    if (saved && row.calendar_name !== null)
      return {
        state: "cancellation",
        eventId: row.event_id,
        revision: row.revision,
        calendar: row.calendar_name,
        current: saved.current,
        eligibility:
          row.sequence === null || row.dtstamp === null
            ? "unknown"
            : invitation.version.sequence > row.sequence
              ? "remove"
              : "stale",
      };
    return { state: "saved", eventId: row.event_id };
  }
  const comparison = reviewUpdate(row, invitation);
  if (comparison)
    return {
      state: "update",
      eventId: row.event_id,
      revision: row.revision,
      orderingUnknown: orderingUnknown(row),
      current: comparison.current,
    };
  return {
    state: "saved",
    eventId: row.event_id,
    ...(orderingUnknown(row) ? { orderingUnknown: true } : {}),
  };
};

const receiptFields =
  "i.event_id AS receipt_id, e.id AS event_id, e.revision, e.ics, i.sequence, i.dtstamp, i.recurring, c.name AS calendar_name";
const receiptEvent = `LEFT JOIN calendar_events e
    ON e.id = i.event_id AND e.account_id = i.account_id AND e.deleted = 0
    LEFT JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id`;

const readableMessage = (db: MailDatabase) => {
  const mailbox = mailboxSql(db);
  return `EXISTS (
    SELECT 1 FROM mailboxes b JOIN accounts a ON a.id = ?1 AND a.active = 1
    WHERE b.id = ${mailbox}
      AND ${mailboxAccess("b.id", "?1")}
  ) AND NOT EXISTS (
    SELECT 1 FROM mail_index_messages WHERE mailbox_id = ${mailbox} AND id = ?2 AND deleted <> 0
  )`;
};

export const invitationStatuses = async (
  db: MailDatabase,
  account: string,
  invitations: readonly CalendarMessage[],
) => {
  const { results } = await db
    .prepare(
      `SELECT input.key AS position, ${receiptFields}
     FROM json_each(?2) AS input
     JOIN calendar_invitations i ON i.account_id = ?1
       AND i.organizer = input.value ->> '$.organizer' AND i.uid = input.value ->> '$.uid'
     ${receiptEvent}`,
    )
    .bind(account, JSON.stringify(invitations.map(({ identity }) => identity)))
    .all<Receipt & { position: number }>();
  const rows = new Map(results.map((row) => [row.position, row]));
  return invitations.map((invitation, index) =>
    status(rows.get(index) ?? null, invitation),
  );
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
  const { version } = invitation;
  const readable = readableMessage(db);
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
        `INSERT INTO calendar_invitations (account_id, organizer, uid, event_id, sequence, dtstamp, recurring)
       SELECT ?1, ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${readable}
         AND EXISTS (SELECT 1 FROM calendars WHERE account_id = ?1 AND id = ?3 AND feed_url IS NULL)
       ON CONFLICT (account_id, organizer, uid) DO NOTHING`,
      )
      .bind(
        account,
        messageId,
        calendarId,
        organizer,
        uid,
        id,
        version?.sequence ?? null,
        version?.dtstamp ?? null,
        Number(invitation.recurring),
      ),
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
        `SELECT ${receiptFields}
       FROM calendar_invitations i
       ${receiptEvent}
       WHERE i.account_id = ?1 AND i.organizer = ?4 AND i.uid = ?5 AND ${readable}
         AND EXISTS (SELECT 1 FROM calendars WHERE account_id = ?1 AND id = ?3 AND feed_url IS NULL)`,
      )
      .bind(account, messageId, calendarId, organizer, uid),
  ];
  const result = (await db.batch<Receipt>(writes)).at(-1)?.results[0];
  return result ? status(result, invitation) : null;
};

export const applyCalendarInvitation = async (
  db: MailDatabase,
  account: string,
  messageId: string,
  invitation: CalendarMessage,
  revision: string,
) => {
  const {
    identity: { organizer, uid },
    version,
  } = invitation;
  const readable = readableMessage(db);
  const keys = [account, messageId, organizer, uid] as const;
  const receipt = db
    .prepare(
      `SELECT ${receiptFields}
     FROM (SELECT 1) LEFT JOIN calendar_invitations i
       ON i.account_id = ?1 AND i.organizer = ?3 AND i.uid = ?4
     ${receiptEvent}
     WHERE ${readable}`,
    )
    .bind(...keys);
  // The outer join distinguishes an absent receipt from lost mailbox access.
  const row = await receipt.first<Receipt>();
  if (!row) return null;
  const unchanged = () => ({ applied: false, status: status(row, invitation) });
  if (row.revision !== revision || !version || !row.event_id)
    return unchanged();

  const nextRevision = crypto.randomUUID();
  const guard = `WHERE account_id = ?1 AND id = ?5 AND revision = ?6 AND deleted = 0
    AND ${readable}
    AND EXISTS (
      SELECT 1 FROM calendar_invitations i
      WHERE i.account_id = ?1 AND i.organizer = ?3 AND i.uid = ?4
        AND i.event_id = ?5 AND i.sequence IS ?7 AND i.dtstamp IS ?8 AND i.recurring = 0
    )`;
  const args = [
    ...keys,
    row.event_id,
    revision,
    row.sequence,
    row.dtstamp,
    nextRevision,
  ] as const;
  let write;
  if (invitation.method === "CANCEL") {
    const currentStatus = status(row, invitation);
    if (
      currentStatus.state !== "cancellation" ||
      currentStatus.eligibility !== "remove"
    )
      return { applied: false, status: currentStatus };
    write = db
      .prepare(
        `UPDATE calendar_events SET ${calendarEventDeletion}, revision = ?9 ${guard}`,
      )
      .bind(...args);
  } else {
    const comparison = reviewUpdate(row, invitation);
    if (!comparison) return unchanged();
    let floatingZone = "UTC";
    if (comparison.current.timeZone) {
      try {
        floatingZone = calendarTimeZone(comparison.current.timeZone);
      } catch {
        // Embedded zone IDs may have no equivalent in the runtime's zone data.
      }
    }
    const next = invitation.localCopy(
      row.event_id,
      comparison.reminder,
      floatingZone,
    );
    write = db
      .prepare(
        `UPDATE calendar_events SET revision = ?9, ics = ?10,
         remind_at = ?11, reminder_ends_at = ?12, first_day = ?13, last_day = ?14
         ${guard}`,
      )
      .bind(
        ...args,
        next.ics,
        next.remindAt,
        next.reminderEndsAt,
        next.firstDay,
        next.lastDay,
      );
  }
  const [event, , refreshed] = await db.batch<Receipt>([
    write,
    // Advance the organizer version only for the event write that won.
    db
      .prepare(
        `UPDATE calendar_invitations SET sequence = ?5, dtstamp = ?6
      WHERE account_id = ?1 AND organizer = ?2 AND uid = ?3 AND event_id = ?4
        AND EXISTS (
          SELECT 1 FROM calendar_events
          WHERE account_id = ?1 AND id = ?4 AND revision = ?7
        )`,
      )
      .bind(
        account,
        organizer,
        uid,
        row.event_id,
        version.sequence,
        version.dtstamp,
        nextRevision,
      ),
    receipt,
  ]);
  const latest = refreshed?.results[0];
  return latest
    ? {
        applied: Boolean(event?.meta.changes),
        status: status(latest, invitation),
      }
    : null;
};
