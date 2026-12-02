import type { D1Database } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { InvitationId } from "../account-invitation-contract.ts";
import {
  defaultMailboxId,
  exactInboundAddress,
  inboundRoutesApiPath,
  Mailbox,
  MailboxAssignments,
  mailboxAssignmentsPath,
  MailboxGrant,
  mailboxesApiPath,
  mailDomains,
  MailSettings,
  mailSettingsApiPath,
  NewMailbox,
} from "../mail-settings-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { ownerId, requireOwnerSession, type authHttp } from "./auth.ts";
import { inboxSender } from "./mail-delivery.ts";
import { ensureDefaultMailbox } from "./mailbox.ts";

const ownedMailboxes = (db: D1Database, accountId: string) =>
  db
    .prepare(
      `SELECT b.id, b.name, r.address FROM mailboxes b
       LEFT JOIN mail_inbound_routes r ON r.mailbox_id = b.id
       WHERE b.owner_account_id = ?
       ORDER BY r.address IS NULL, r.address, b.name COLLATE NOCASE, b.id`,
    )
    .bind(accountId)
    .all<Mailbox>();

// The route makes the mailbox assignable. Send-as additionally requires an
// authorized transport address owned by this instance.
const assignableMailboxes = `
  SELECT b.id, r.address, r.address = ?1 AND EXISTS (
    SELECT 1 FROM mailbox_addresses a JOIN mailboxes sender ON sender.id = a.mailbox_id
    WHERE a.address = r.address AND a.can_send = 1 AND sender.owner_account_id = ?2
  ) AS sendAvailable
  FROM mail_inbound_routes r JOIN mailboxes b ON b.id = r.mailbox_id
  WHERE b.owner_account_id = ?2 AND b.id <> '${defaultMailboxId}'
`;

export const mailSettingsRoutes = (
  http: ReturnType<typeof authHttp>,
  env: Pick<
    WorkerEnv,
    "DB" | "INBOX_EMAIL_FROM" | "INBOX_SEND" | "INBOX_SEND_LIMIT"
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
  const sender = inboxSender(env)?.from ?? "";

  const readMailboxes = (includeDomains: boolean) =>
    Effect.gen(function* () {
      const { subjectId } = yield* requireOwnerSession;
      const { results } = yield* Effect.tryPromise(async () => {
        await bootstrap();
        return ownedMailboxes(db, subjectId);
      });
      return includeDomains
        ? yield* HttpServerResponse.schemaJson(MailSettings)(
            { domains: mailDomains, mailboxes: results },
            { headers: privateHeaders },
          )
        : yield* HttpServerResponse.json(
            { mailboxes: results },
            { headers: privateHeaders },
          );
    }).pipe(Effect.catchTags(errors));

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
    const [created] = yield* Effect.tryPromise(() =>
      db.batch([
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
      ]),
    );
    if (!created?.results.length)
      return yield* jsonError(409, "That address already has a mailbox.");
    return yield* HttpServerResponse.schemaJson(Mailbox)(mailbox, {
      status: 201,
      headers: privateHeaders,
    });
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
    const [mailboxes, grants] = yield* Effect.tryPromise(async () => {
      await bootstrap();
      return Promise.all([
        db
          .prepare(`${assignableMailboxes} ORDER BY r.address`)
          .bind(sender, ownerId)
          .all<{ id: string; address: string; sendAvailable: number }>(),
        db
          .prepare(
            `SELECT g.mailbox_id AS mailboxId, g.can_read AS canRead,
             g.can_send_as AND m.sendAvailable AS canSendAs, g.can_manage AS canManage
           FROM mailbox_grants g JOIN (${assignableMailboxes}) m ON m.id = g.mailbox_id
           WHERE g.account_id = ?3`,
          )
          .bind(sender, ownerId, accountId)
          .all<{
            mailboxId: string;
            canRead: number;
            canSendAs: number;
            canManage: number;
          }>(),
      ]);
    });
    return yield* HttpServerResponse.schemaJson(MailboxAssignments)(
      {
        mailboxes: mailboxes.results.map((mailbox) => ({
          ...mailbox,
          sendAvailable: mailbox.sendAvailable === 1,
        })),
        grants: grants.results.map(
          ({ mailboxId, canRead, canSendAs, canManage }) => ({
            mailboxId,
            canRead: canRead === 1,
            canSendAs: canSendAs === 1,
            canManage: canManage === 1,
          }),
        ),
      },
      { headers: privateHeaders },
    );
  });

  const mutateGrant = (method: "POST" | "PUT" | "DELETE") =>
    Effect.gen(function* () {
      const accountId = yield* accountFor;
      if (!accountId) return yield* jsonError(404, "Account not found.");
      if (accountId === ownerId)
        return yield* jsonError(
          409,
          "The owner has access through mailbox ownership.",
        );
      if (method === "DELETE") {
        const body = yield* HttpServerRequest.schemaBodyJson(
          Schema.Struct({ mailboxId: MailboxGrant.fields.mailboxId }),
        ).pipe(Effect.option);
        if (body._tag === "None")
          return yield* jsonError(400, "Choose a mailbox.");
        yield* Effect.tryPromise(() =>
          db
            .prepare(
              "DELETE FROM mailbox_grants WHERE account_id = ? AND mailbox_id = ?",
            )
            .bind(accountId, body.value.mailboxId)
            .run(),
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
      const eligible = `SELECT id FROM (${assignableMailboxes})
        WHERE id = ?4 AND (?6 = 0 OR sendAvailable = 1)`;
      const sql =
        method === "POST"
          ? `INSERT INTO mailbox_grants (account_id, mailbox_id, can_read, can_send_as, can_manage)
           SELECT ?3, id, ?5, ?6, ?7 FROM (${eligible})
           WHERE true ON CONFLICT (account_id, mailbox_id) DO NOTHING RETURNING mailbox_id`
          : `UPDATE mailbox_grants SET can_read = ?5, can_send_as = ?6, can_manage = ?7
           WHERE account_id = ?3 AND mailbox_id IN (${eligible}) RETURNING mailbox_id`;
      const saved = yield* Effect.tryPromise(async () => {
        await bootstrap();
        return db
          .prepare(sql)
          .bind(
            sender,
            ownerId,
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
