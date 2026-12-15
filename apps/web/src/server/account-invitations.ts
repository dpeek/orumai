import type { D1Database } from "@cloudflare/workers-types";
import { appName } from "@orumai/core";
import {
  Auth,
  EmailDelivery,
  Password,
  Schema as AuthSchema,
} from "@yielded/auth";
import { ByteSize, Effect, Layer, Redacted, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  acceptInvitationPage,
  CreateAccount,
  DeleteAccount,
  deleteAccountPath,
  DisablePilot,
  disablePilotPath,
  InviteAccount,
  InvitationId,
  invitationsPath,
  PendingInvitationConflict,
  PendingInvitations,
  PlatformUsers,
  RedeemInvitation,
  redeemInvitationPath,
  resendInvitationPath,
  usersPath,
  withdrawInvitationPath,
} from "../account-invitation-contract.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import {
  AppAuth,
  ownerId,
  requireOwnerSession,
  type authHttp,
} from "./auth.ts";
import { deleteAccount } from "./account-deletion.ts";
import { digest } from "./digest.ts";
import { newPasswordRejectionMessage } from "./password-policy.ts";
import { workspaceSocketName } from "./workspace-events.ts";

const invitationLifetime = 24 * 60 * 60_000;
const unavailable = () =>
  jsonError(
    410,
    "This invitation is no longer valid. Ask the administrator for a new link.",
  );
const noLongerPending = () =>
  jsonError(
    409,
    "This invitation is no longer pending. Check the refreshed list.",
  );
const emailUnavailable = () =>
  jsonError(503, "Account email delivery is unavailable. Try again later.");
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });
const isInvitationId = Schema.is(InvitationId);
const pending =
  "consumed_at IS NULL AND expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const canDisableAccount = `a.active = 1 AND a.id <> ?1 AND EXISTS (
  SELECT 1 FROM oneapp_auth_identifiers
  WHERE subject_id = a.id AND namespace = 'email' AND active = 1
)`;
const emailInUse = () =>
  jsonError(409, "That email address already belongs to an account.");
const guestRegistration = {
  invocation: { _tag: "Guest" as const },
  credentials: {},
  credentialCommandSink: () => Effect.void,
};

const createInvitation = Effect.fnUntraced(function* () {
  const accountId = crypto.randomUUID();
  const secret = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const hash = yield* Effect.promise(() => digest(secret));
  return {
    accountId,
    secret,
    hash,
    expiresAt: Date.now() + invitationLifetime,
  };
});

const readBody = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(32),
    ),
    Effect.option,
  );

export const restoreInvitationVerification = (
  db: D1Database,
  accountId: string,
) =>
  db
    .prepare(
      `
    UPDATE oneapp_auth_identifiers AS i SET verified_at = (
      SELECT consumed_at FROM account_invitations WHERE account_id = ?1
    )
    WHERE i.subject_id = ?1 AND i.namespace = 'email' AND i.active = 1
      AND i.verified_at IS NULL AND EXISTS (
        SELECT 1 FROM account_invitations
        WHERE account_id = ?1 AND email = i.value AND consumed_at IS NOT NULL
      )
  `,
    )
    .bind(accountId)
    .run();

export const accountInvitationRoutes = (
  http: ReturnType<typeof authHttp>,
  env: WorkerEnv,
  emailEnabled: boolean,
  notify: NotifyItemChange,
) => {
  const db: D1Database = env.DB;
  const local =
    new URL(env.APP_ORIGIN).hostname === "localhost" ||
    new URL(env.APP_ORIGIN).hostname === "127.0.0.1";
  const handle = <E, R>(
    effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    fallback = "The invitation service is unavailable. Try again.",
  ) =>
    effect.pipe(
      Effect.catch((error) => {
        const failure: unknown = error;
        const tag =
          typeof failure === "object" && failure !== null && "_tag" in failure
            ? failure._tag
            : null;
        if (tag === "AuthenticationRequired")
          return jsonError(401, "Sign in required");
        if (tag === "HookDenied") return jsonError(403, "Request not allowed");
        if (tag === "PasswordCheckUnavailable")
          return jsonError(
            503,
            "Password screening is unavailable. Try again shortly.",
          );
        if (Schema.is(Password.NewPasswordRejected)(error))
          return jsonError(400, newPasswordRejectionMessage(error.reason));
        return jsonError(503, fallback);
      }),
      Effect.withTracerEnabled(false),
    );

  const listUsers = Effect.gen(function* () {
    yield* requireOwnerSession;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT * FROM (
        SELECT a.id AS id, a.active, ${canDisableAccount} AS canDisable,
          (SELECT value FROM oneapp_auth_identifiers
            WHERE subject_id = a.id AND namespace = 'email' AND active = 1
            ORDER BY value LIMIT 1) AS email,
          p.id AS profileId, p.name, p.photo, 0 AS deleting
        FROM accounts a LEFT JOIN people p ON p.account_id = a.id
        UNION ALL
        SELECT account_id, 0, 0, email, NULL, NULL, NULL, 1
        FROM account_deletions
        ) ORDER BY id = ?1 DESC, email IS NULL, email, id
      `,
        )
        .bind(ownerId)
        .all<{
          id: string;
          email: string | null;
          active: number;
          canDisable: number;
          deleting: number;
          profileId: string | null;
          name: string | null;
          photo: string | null;
        }>(),
    );
    return yield* HttpServerResponse.schemaJson(PlatformUsers)(
      results.map(
        ({
          id,
          email,
          active,
          canDisable,
          deleting,
          profileId,
          name,
          photo,
        }) => ({
          id,
          email,
          active: active === 1,
          canDisable: canDisable === 1 && isInvitationId(id),
          ...(deleting === 1 ? { deleting: true } : {}),
          profile: profileId
            ? { id: profileId, name: name ?? "", photo, self: id === ownerId }
            : null,
        }),
      ),
      { headers: privateHeaders },
    );
  });

  const createUser = Effect.gen(function* () {
    yield* requireOwnerSession;
    const body = yield* readBody(CreateAccount);
    if (body._tag === "None")
      return yield* jsonError(
        400,
        "Enter a valid email address and initial password.",
      );
    const { email, newPassword } = body.value;
    const findAccount = Effect.tryPromise(() =>
      db
        .prepare(
          `SELECT subject_id AS id FROM oneapp_auth_identifiers
           WHERE namespace = 'email' AND value = ?`,
        )
        .bind(email)
        .first<{ id: string }>(),
    );
    if (yield* findAccount) return yield* emailInUse();

    const auth = yield* AppAuth;
    const accountId = AuthSchema.SubjectId.make(crypto.randomUUID());
    const result = yield* auth
      .register({
        email,
        newPassword: Redacted.value(newPassword),
        requestId: Password.PasswordCommandId.make(accountId),
        registration: { _tag: "Direct", accountId },
      })
      .pipe(
        Effect.provideService(Auth.AuthRequest, guestRegistration),
        Effect.result,
      );

    // Registration can suppress duplicates, and a concurrent registration can
    // win the unique email after the first read.
    const account = yield* findAccount;
    if (account?.id === accountId) return noContent();
    if (account) return yield* emailInUse();
    if (result._tag === "Failure") return yield* Effect.fail(result.failure);
    return yield* jsonError(503, "Could not create the account. Try again.");
  });

  const listInvitations = Effect.gen(function* () {
    yield* requireOwnerSession;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT account_id AS id, email, expires_at AS expiresAt
        FROM account_invitations WHERE ${pending}
        ORDER BY expires_at DESC, email, account_id
      `,
        )
        .all<(typeof PendingInvitations.Type)[number]>(),
    );
    return yield* HttpServerResponse.schemaJson(PendingInvitations)(results, {
      headers: privateHeaders,
    });
  });

  const deliver = Effect.fnUntraced(function* (
    email: string,
    {
      accountId,
      secret,
      expiresAt,
    }: Effect.Success<ReturnType<typeof createInvitation>>,
  ) {
    const link = new URL(acceptInvitationPage, env.APP_ORIGIN);
    link.hash = secret;
    if (!local) {
      const delivery = yield* EmailDelivery.EmailDelivery;
      const result = yield* delivery
        .send({
          to: AuthSchema.Email.make(email),
          subject: `Your invitation to ${appName}`,
          text: Redacted.make(
            `Open this link to verify your email and set your Orumai password: ${link.href}\n\nThe link expires in 24 hours and can be used once.`,
          ),
        })
        .pipe(Effect.result);
      if (result._tag === "Failure")
        return yield* jsonError(
          503,
          "Could not confirm email delivery. Use Resend on the pending invitation to try again.",
        );
    }
    return yield* HttpServerResponse.json(
      { accountId, expiresAt, ...(local ? { link: link.href } : {}) },
      { status: 201, headers: privateHeaders },
    );
  });

  const issue = Effect.gen(function* () {
    yield* requireOwnerSession;
    const body = yield* readBody(InviteAccount);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a valid email address.");
    if (!local && !emailEnabled) return yield* emailUnavailable();
    const { email, createOnly } = body.value;
    const invitation = yield* createInvitation();
    const { accountId, hash, expiresAt } = invitation;
    const [existing, inserted] = yield* Effect.tryPromise(() =>
      db.batch([
        createOnly
          ? db
              .prepare(
                `SELECT account_id FROM account_invitations
                 WHERE email = ? AND ${pending} LIMIT 1`,
              )
              .bind(email)
          : db
              .prepare(
                `UPDATE account_invitations SET expires_at = 0
                 WHERE email = ? AND consumed_at IS NULL`,
              )
              .bind(email),
        db
          .prepare(
            `
        INSERT INTO account_invitations (account_id, email, digest, expires_at)
        SELECT ?1, ?2, ?3, ?4
        WHERE NOT EXISTS (
          SELECT 1 FROM oneapp_auth_identifiers WHERE namespace = 'email' AND value = ?2
        ) AND NOT EXISTS (
          SELECT 1 FROM account_invitations WHERE email = ?2 AND ${pending}
        )
        RETURNING account_id
      `,
          )
          .bind(accountId, email, hash, expiresAt),
      ]),
    );
    if (inserted?.results.length !== 1) {
      if (createOnly && existing?.results.length)
        return yield* HttpServerResponse.schemaJson(PendingInvitationConflict)(
          {
            error: "That email address already has a pending invitation.",
            code: "pending-invitation",
            email,
          },
          { status: 409, headers: privateHeaders },
        );
      return yield* emailInUse();
    }

    return yield* deliver(email, invitation);
  });

  const resend = Effect.gen(function* () {
    yield* requireOwnerSession;
    const { id } = yield* HttpRouter.params;
    if (!isInvitationId(id)) return yield* noLongerPending();
    if (!local && !emailEnabled) return yield* emailUnavailable();
    const invitation = yield* createInvitation();
    // Keep the old row so a redemption that already read it still reaches
    // the registration trigger and is rejected after the link is superseded.
    const [inserted] = yield* Effect.tryPromise(() =>
      db.batch<{ email: string }>([
        db
          .prepare(
            `
          INSERT INTO account_invitations (account_id, email, digest, expires_at)
          SELECT ?1, email, ?2, ?3 FROM account_invitations
          WHERE account_id = ?4 AND ${pending}
          RETURNING email
        `,
          )
          .bind(
            invitation.accountId,
            invitation.hash,
            invitation.expiresAt,
            id,
          ),
        db
          .prepare(
            `
          UPDATE account_invitations SET expires_at = 0 WHERE account_id = ?1
          AND EXISTS (SELECT 1 FROM account_invitations WHERE account_id = ?2)
        `,
          )
          .bind(id, invitation.accountId),
      ]),
    );
    const replacement = inserted?.results[0];
    if (!replacement) return yield* noLongerPending();
    return yield* deliver(replacement.email, invitation);
  });

  const withdraw = Effect.gen(function* () {
    yield* requireOwnerSession;
    const { id } = yield* HttpRouter.params;
    if (!isInvitationId(id)) return yield* noLongerPending();
    const result = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        UPDATE account_invitations SET expires_at = 0
        WHERE account_id = ? AND ${pending} RETURNING account_id
      `,
        )
        .bind(id)
        .first(),
    );
    return result ? noContent() : yield* noLongerPending();
  });

  const redeem = Effect.gen(function* () {
    const body = yield* readBody(RedeemInvitation);
    if (body._tag === "None")
      return yield* jsonError(400, "Check the invitation and password.");
    const hash = yield* Effect.promise(() =>
      digest(Redacted.value(body.value.secret)),
    );
    const readInvite = () =>
      db
        .prepare(
          `
      SELECT account_id AS accountId, email, expires_at AS expiresAt, consumed_at AS consumedAt, redemption_id AS redemptionId
      FROM account_invitations WHERE digest = ?
    `,
        )
        .bind(hash)
        .first<{
          accountId: string;
          email: string;
          expiresAt: number;
          consumedAt: number | null;
          redemptionId: string | null;
        }>();
    const invite = yield* Effect.tryPromise(readInvite);
    if (!invite) return yield* unavailable();
    if (invite.consumedAt !== null) {
      // If delivery of the first response failed, finish recording verification.
      yield* Effect.tryPromise(() =>
        restoreInvitationVerification(db, invite.accountId),
      );
      return yield* unavailable();
    }
    if (invite.expiresAt <= Date.now()) return yield* unavailable();

    const auth = yield* AppAuth;
    const redemptionId = crypto.randomUUID();
    const registration = yield* auth
      .register({
        email: AuthSchema.Email.make(invite.email),
        newPassword: Redacted.value(body.value.newPassword),
        requestId: Password.PasswordCommandId.make(redemptionId),
        registration: {
          _tag: "Invited",
          accountId: AuthSchema.SubjectId.make(invite.accountId),
          redemptionId,
        },
      })
      .pipe(
        Effect.provideService(Auth.AuthRequest, guestRegistration),
        Effect.result,
      );
    const current = yield* Effect.tryPromise(readInvite);
    if (registration._tag === "Failure") {
      if (
        !current ||
        current.consumedAt !== null ||
        current.expiresAt <= Date.now()
      )
        return yield* unavailable();
      return yield* Effect.fail(registration.failure);
    }
    if (current?.redemptionId !== redemptionId) return yield* unavailable();

    yield* Effect.tryPromise(() =>
      restoreInvitationVerification(db, invite.accountId),
    );
    return noContent();
  });

  const disable = Effect.gen(function* () {
    yield* requireOwnerSession;
    const body = yield* readBody(DisablePilot);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a valid account ID.");
    const { accountId } = body.value;
    const ineligible = () =>
      jsonError(
        409,
        "This account is no longer eligible to be disabled. Check the refreshed list.",
      );
    const eligible = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
      SELECT a.id FROM accounts a WHERE a.id = ?2 AND ${canDisableAccount}
    `,
        )
        .bind(ownerId, accountId)
        .first(),
    );
    if (!eligible) return yield* ineligible();
    const now = Date.now();
    const revision = crypto.randomUUID();
    const [account] = yield* Effect.tryPromise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE accounts SET active = 0, security_revision = ?
        WHERE id = ? AND active = 1 RETURNING id`,
          )
          .bind(revision, accountId),
        db
          .prepare("DELETE FROM push_subscriptions WHERE account_id = ?")
          .bind(accountId),
        db
          .prepare("DELETE FROM oneapp_auth_sessions WHERE subject_id = ?")
          .bind(accountId),
        db
          .prepare("DELETE FROM oneapp_auth_pending WHERE subject_id = ?")
          .bind(accountId),
        db
          .prepare("DELETE FROM account_email_changes WHERE subject_id = ?")
          .bind(accountId),
        db.prepare("DELETE FROM cli_logins WHERE owner_id = ?").bind(accountId),
        db.prepare("DELETE FROM cli_tokens WHERE owner_id = ?").bind(accountId),
        db
          .prepare(
            `DELETE FROM bitwarden_authorizations WHERE vault_id IN (
        SELECT id FROM personal_vaults WHERE owner_id = ?
      )`,
          )
          .bind(accountId),
        db
          .prepare(
            `DELETE FROM bitwarden_device_sessions WHERE vault_id IN (
        SELECT id FROM personal_vaults WHERE owner_id = ?
      )`,
          )
          .bind(accountId),
        db
          .prepare(
            "UPDATE extension_tokens SET revoked_at = ? WHERE owner_id = ? AND revoked_at IS NULL",
          )
          .bind(now, accountId),
        db
          .prepare(
            "UPDATE yielded_oauth_server SET revoked = 1 WHERE revoked = 0 AND json_extract(payload, '$.subjectId') = ?",
          )
          .bind(accountId),
      ]),
    );
    if (account?.results.length !== 1) return yield* ineligible();
    yield* Effect.tryPromise(() =>
      env.INBOX_UPDATES.getByName(
        workspaceSocketName(accountId),
      ).disconnectAccount(accountId),
    );
    return noContent();
  });

  const removeUser = Effect.gen(function* () {
    yield* requireOwnerSession;
    const body = yield* readBody(DeleteAccount);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a valid account ID.");
    if (body.value.accountId === ownerId)
      return yield* jsonError(403, "The instance owner cannot be deleted.");
    const result = yield* Effect.tryPromise(() =>
      deleteAccount(env, body.value.accountId, notify),
    );
    if (result === "workspace-conflict")
      return yield* jsonError(
        409,
        "This account owns a shared or populated workspace. Ask its owner to transfer ownership in Workspace Settings before deleting the account.",
      );
    return noContent();
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "POST",
      deleteAccountPath,
      handle(
        http.protect(removeUser),
        "Could not finish deleting the account. Try again to resume cleanup.",
      ),
    ),
    HttpRouter.add(
      "GET",
      usersPath,
      handle(listUsers, "Could not load users. Try again."),
    ),
    HttpRouter.add(
      "POST",
      usersPath,
      handle(
        http.protect(createUser),
        "Could not create the account. Try again.",
      ),
    ),
    HttpRouter.add("GET", invitationsPath, handle(listInvitations)),
    HttpRouter.add("POST", invitationsPath, handle(http.protect(issue))),
    HttpRouter.add(
      "POST",
      resendInvitationPath(":id"),
      handle(http.protect(resend)),
    ),
    HttpRouter.add(
      "DELETE",
      withdrawInvitationPath(":id"),
      handle(http.protect(withdraw)),
    ),
    HttpRouter.add("POST", redeemInvitationPath, handle(http.protect(redeem))),
    HttpRouter.add(
      "POST",
      disablePilotPath,
      handle(
        http.protect(disable),
        "Could not confirm that the account was disabled. Check the refreshed list.",
      ),
    ),
  );
};
