import type { D1Database } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { InvitationId } from "../account-invitation-contract.ts";
import {
  exactInboundAddress,
  inboundRoutesApiPath,
  Mailbox,
  MailboxAssignments,
  mailboxAssignmentsPath,
  MailboxGrant,
  mailboxSendingApiPath,
  MailboxSendingUpdate,
  mailboxesApiPath,
  mailDomains,
  MailSettings,
  MailSettingsMailbox,
  mailSettingsApiPath,
  NewMailbox,
} from "../mail-settings-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { ownerId, requireOwnerSession, type authHttp } from "./auth.ts";
import { activeSendingDomains } from "./mail-delivery.ts";
import { activeWebSender, assignableMailboxesSql } from "./mail-web-senders.ts";
import {
  ensureDefaultMailbox,
  mailDatabase,
  mailboxReaders,
  signInMailbox,
} from "./mailbox.ts";

const ownedMailboxes = (db: D1Database, accountId: string) =>
  db
    .prepare(
      `SELECT b.id, b.name, r.address, coalesce((
         SELECT a.can_send FROM mailbox_addresses a
         JOIN mailboxes identity ON identity.id = a.mailbox_id
         WHERE a.address = r.address AND identity.owner_account_id = b.owner_account_id
       ), 0) AS sendingEnabled FROM mailboxes b
       LEFT JOIN mail_inbound_routes r ON r.mailbox_id = b.id
       WHERE b.owner_account_id = ?
       ORDER BY r.address IS NULL, r.address, b.name COLLATE NOCASE, b.id`,
    )
    .bind(accountId)
    .all<Mailbox & { sendingEnabled: number }>();

export const mailSettingsRoutes = (
  http: ReturnType<typeof authHttp>,
  env: Pick<
    WorkerEnv,
    | "DB"
    | "INBOX_EMAIL_FROM"
    | "INBOX_SEND"
    | "INBOX_SEND_LIMIT"
    | "INBOX_SENDING_DOMAINS"
  >,
  notifyMailboxAccess: (accountId: string) => void,
) => {
  const db: D1Database = env.DB;
  const errors = {
    AuthenticationRequired: () => jsonError(401, "Sign in required"),
    HookDenied: () => jsonError(403, "Request not allowed"),
    UnknownError: () => jsonError(503, "Mail settings are unavailable."),
  };
  const bootstrap = () => ensureDefaultMailbox(db, env.INBOX_EMAIL_FROM);

  const settingsResponse = (
    rows: Awaited<ReturnType<typeof ownedMailboxes>>["results"],
  ) =>
    HttpServerResponse.schemaJson(MailSettings)(
      {
        domains: mailDomains,
        sendingDomains: activeSendingDomains(env),
        mailboxes: rows.map((mailbox) => ({
          ...mailbox,
          sendingEnabled: mailbox.sendingEnabled === 1,
        })),
      },
      { headers: privateHeaders },
    );

  const readMailboxes = (includeDomains: boolean) =>
    Effect.gen(function* () {
      const { subjectId } = yield* requireOwnerSession;
      const { results } = yield* Effect.tryPromise(async () => {
        await bootstrap();
        return ownedMailboxes(db, subjectId);
      });
      return includeDomains
        ? yield* settingsResponse(results)
        : yield* HttpServerResponse.json(
            {
              mailboxes: results.map(({ id, name, address }) => ({
                id,
                name,
                address,
              })),
            },
            { headers: privateHeaders },
          );
    }).pipe(Effect.catchTags(errors));

  const updateSending = Effect.gen(function* () {
    const { subjectId } = yield* requireOwnerSession;
    const body = yield* HttpServerRequest.schemaBodyJson(MailboxSendingUpdate, {
      onExcessProperty: "error",
    }).pipe(Effect.option);
    if (body._tag === "None")
      return yield* jsonError(400, "Choose a mailbox address.");
    const { address, enabled } = body.value;
    const changed = yield* Effect.tryPromise(async () => {
      await bootstrap();
      const sender = await db
        .prepare(
          `INSERT INTO mailbox_addresses (address, mailbox_id, can_send)
         SELECT r.address, r.mailbox_id, ?3
         FROM mail_inbound_routes r JOIN mailboxes b ON b.id = r.mailbox_id
         WHERE r.address = ?1 AND b.owner_account_id = ?2
         ON CONFLICT(address) DO UPDATE SET can_send = excluded.can_send
         WHERE EXISTS (
           SELECT 1 FROM mailboxes identity
           WHERE identity.id = mailbox_addresses.mailbox_id AND identity.owner_account_id = ?2
         )
         RETURNING (SELECT mailbox_id FROM mail_inbound_routes WHERE address = ?1) AS mailboxId`,
        )
        .bind(address, subjectId, Number(enabled))
        .first<{ mailboxId: string }>();
      if (sender)
        for (const accountId of await mailboxReaders(
          mailDatabase(db, sender.mailboxId),
        ))
          notifyMailboxAccess(accountId);
      return sender;
    });
    if (!changed)
      return yield* jsonError(404, "Mailbox address is unavailable.");
    const { results } = yield* Effect.tryPromise(() =>
      ownedMailboxes(db, subjectId),
    );
    return yield* settingsResponse(results);
  });

  const create = Effect.gen(function* () {
    const { subjectId } = yield* requireOwnerSession;
    const body = yield* HttpServerRequest.schemaBodyJson(NewMailbox, {
      onExcessProperty: "error",
    }).pipe(Effect.option);
    const address =
      body._tag === "Some"
        ? exactInboundAddress(body.value.name, body.value.domain)
        : null;
    if (!address)
      return yield* jsonError(
        400,
        "Enter a valid mailbox name and receiving domain.",
      );
    const mailbox = { id: crypto.randomUUID(), name: address, address };
    const [created] = yield* Effect.tryPromise(async () => {
      await bootstrap();
      return db.batch([
        db
          .prepare(
            `INSERT INTO mailboxes (id, owner_account_id, name)
             SELECT ?1, ?2, ?3 WHERE NOT EXISTS (
               SELECT 1 FROM mail_inbound_routes WHERE address = ?3
             ) RETURNING id`,
          )
          .bind(mailbox.id, subjectId, address),
        db
          .prepare(
            `INSERT INTO mail_inbound_routes (address, mailbox_id)
             SELECT ?, id FROM mailboxes WHERE id = ?`,
          )
          .bind(address, mailbox.id),
      ]);
    });
    if (!created?.results.length)
      return yield* jsonError(409, "That address already has a mailbox.");
    notifyMailboxAccess(subjectId);
    const { results } = yield* Effect.tryPromise(() =>
      ownedMailboxes(db, subjectId),
    );
    return yield* HttpServerResponse.schemaJson(MailSettingsMailbox)(
      {
        ...mailbox,
        sendingEnabled:
          results.find(({ id }) => id === mailbox.id)?.sendingEnabled === 1,
      },
      { status: 201, headers: privateHeaders },
    );
  });

  const assignmentsPath = `${mailboxAssignmentsPath}/:accountId` as const;
  const accountFor = Effect.gen(function* () {
    yield* requireOwnerSession;
    const { accountId } = yield* HttpRouter.params;
    if (accountId !== ownerId && !Schema.is(InvitationId)(accountId))
      return null;
    const row = yield* Effect.tryPromise(() =>
      db
        .prepare("SELECT id FROM accounts WHERE id = ?")
        .bind(accountId)
        .first<{ id: string }>(),
    );
    return row?.id ?? null;
  });

  const readAssignments = Effect.gen(function* () {
    const accountId = yield* accountFor;
    if (!accountId) return yield* jsonError(404, "Account not found.");
    const { results } = yield* Effect.tryPromise(async () => {
      await bootstrap();
      return db
        .prepare(
          `SELECT m.*, g.mailbox_id AS mailboxId, g.can_read AS canRead,
          g.can_send_as AS canSendAs, g.can_manage AS canManage
         FROM (${assignableMailboxesSql}) m
         LEFT JOIN mailbox_grants g ON g.mailbox_id = m.id AND g.account_id = ?2
         ORDER BY m.address`,
        )
        .bind(ownerId, accountId)
        .all<{
          id: typeof MailboxGrant.Type.mailboxId;
          address: string;
          canSend: number;
          signInProtected: number;
          mailboxId: string | null;
          canRead: number | null;
          canSendAs: number | null;
          canManage: number | null;
        }>();
    });
    const owner = accountId === ownerId;
    const mailboxes = results.map(
      ({ id, address, canSend, signInProtected }) => ({
        id,
        address,
        signInProtected: signInProtected === 1,
        sendAvailable: canSend === 1 && activeWebSender(address, env),
      }),
    );
    return yield* HttpServerResponse.schemaJson(MailboxAssignments)(
      {
        mailboxes,
        grants: results.flatMap((row, index) => {
          const mailbox = mailboxes[index]!;
          if (!row.mailboxId && !(owner && mailbox.signInProtected)) return [];
          return [
            {
              mailboxId: mailbox.id,
              canRead: mailbox.signInProtected ? owner : row.canRead === 1,
              canSendAs: row.canSendAs === 1 && mailbox.sendAvailable,
              canManage: row.canManage === 1,
            },
          ];
        }),
      },
      { headers: privateHeaders },
    );
  });

  const mutateGrant = (method: "POST" | "PUT" | "DELETE") =>
    Effect.gen(function* () {
      const accountId = yield* accountFor;
      if (!accountId) return yield* jsonError(404, "Account not found.");
      if (method === "DELETE") {
        const body = yield* HttpServerRequest.schemaBodyJson(
          Schema.Struct({ mailboxId: MailboxGrant.fields.mailboxId }),
        ).pipe(Effect.option);
        if (body._tag === "None")
          return yield* jsonError(400, "Choose a mailbox.");
        const { mailboxId } = body.value;
        const protectedOwner = `?1 = '${ownerId}' AND ${signInMailbox("?2")}`;
        const [, guard] = yield* Effect.tryPromise(() =>
          db.batch<{ locked: number }>([
            db
              .prepare(
                `DELETE FROM mailbox_grants WHERE account_id = ?1 AND mailbox_id = ?2
                 AND NOT (${protectedOwner})`,
              )
              .bind(accountId, mailboxId),
            db
              .prepare(`SELECT (${protectedOwner}) AS locked`)
              .bind(accountId, mailboxId),
          ]),
        );
        if (guard?.results[0]?.locked)
          return yield* jsonError(
            409,
            "The owner's sign-in mailbox always has Read access.",
          );
        notifyMailboxAccess(accountId);
        return HttpServerResponse.empty({
          status: 204,
          headers: privateHeaders,
        });
      }
      const body = yield* HttpServerRequest.schemaBodyJson(MailboxGrant, {
        onExcessProperty: "error",
      }).pipe(Effect.option);
      if (body._tag === "None")
        return yield* jsonError(400, "Choose a mailbox and permissions.");
      const { mailboxId, canRead, canSendAs, canManage } = body.value;
      const eligible = `SELECT id, signInProtected FROM (${assignableMailboxesSql})
        WHERE id = ?4 AND (?6 = 0 OR (canSend = 1 AND address = ?2))
          AND (signInProtected = 0 OR ?5 = (?3 = ?1))`;
      const sql = `INSERT INTO mailbox_grants (account_id, mailbox_id, can_read, can_send_as, can_manage)
        SELECT ?3, id, ?5, ?6, ?7 FROM (${eligible})
        WHERE ${
          method === "POST"
            ? "true"
            : `(signInProtected = 1 AND ?3 = ?1) OR EXISTS (
          SELECT 1 FROM mailbox_grants g WHERE g.account_id = ?3 AND g.mailbox_id = ?4
        )`
        }
        ON CONFLICT (account_id, mailbox_id) DO ${
          method === "POST"
            ? "NOTHING"
            : "UPDATE SET can_read = excluded.can_read, can_send_as = excluded.can_send_as, can_manage = excluded.can_manage"
        }
        RETURNING mailbox_id`;
      const saved = yield* Effect.tryPromise(async () => {
        await bootstrap();
        const route = canSendAs
          ? await db
              .prepare(
                `SELECT address FROM (${assignableMailboxesSql}) WHERE id = ?2`,
              )
              .bind(ownerId, mailboxId)
              .first<{ address: string }>()
          : null;
        return db
          .prepare(sql)
          .bind(
            ownerId,
            route && activeWebSender(route.address, env) ? route.address : null,
            accountId,
            mailboxId,
            Number(canRead),
            Number(canSendAs),
            Number(canManage),
          )
          .first();
      });
      if (saved) notifyMailboxAccess(accountId);
      return saved
        ? yield* HttpServerResponse.schemaJson(MailboxGrant)(body.value, {
            headers: privateHeaders,
          })
        : yield* jsonError(
            409,
            "The mailbox or permissions are unavailable, or the assignment changed. Reload Users and try again.",
          );
    });

  return Layer.mergeAll(
    HttpRouter.add("GET", mailSettingsApiPath, readMailboxes(true)),
    HttpRouter.add("GET", mailboxesApiPath, readMailboxes(false)),
    HttpRouter.add(
      "PUT",
      mailboxSendingApiPath,
      http.protect(updateSending).pipe(Effect.catchTags(errors)),
    ),
    HttpRouter.add(
      "POST",
      mailboxesApiPath,
      http.protect(create).pipe(Effect.catchTags(errors)),
    ),
    HttpRouter.add(
      "GET",
      assignmentsPath,
      readAssignments.pipe(Effect.catchTags(errors)),
    ),
    ...(["POST", "PUT", "DELETE"] as const).map((method) =>
      HttpRouter.add(
        method,
        assignmentsPath,
        http.protect(mutateGrant(method)).pipe(Effect.catchTags(errors)),
      ),
    ),
    ...(["POST", "PUT", "DELETE"] as const).map((method) =>
      HttpRouter.add(
        method,
        inboundRoutesApiPath,
        http
          .protect(
            Effect.gen(function* () {
              yield* requireOwnerSession;
              return yield* jsonError(
                405,
                "Inbound routes are created with their mailboxes.",
              );
            }),
          )
          .pipe(
            Effect.catchTags({
              AuthenticationRequired: errors.AuthenticationRequired,
              HookDenied: errors.HookDenied,
            }),
          ),
      ),
    ),
  );
};
