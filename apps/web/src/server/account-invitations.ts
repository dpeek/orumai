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
  DisablePilot,
  disablePilotPath,
  InviteAccount,
  invitationsPath,
  RedeemInvitation,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { AppAuth, requireOwnerSession, type authHttp } from "./auth.ts";
import { digest } from "./digest.ts";
import { newPasswordRejectionMessage } from "./password-policy.ts";
import { workspaceSocketName } from "./workspace-events.ts";

const invitationLifetime = 24 * 60 * 60_000;
const unavailable = () =>
  jsonError(410, "This invitation has expired or has already been used.");
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });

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
  env: Pick<WorkerEnv, "APP_ORIGIN" | "DB" | "INBOX_UPDATES">,
  emailEnabled: boolean,
) => {
  const db: D1Database = env.DB;
  const local =
    new URL(env.APP_ORIGIN).hostname === "localhost" ||
    new URL(env.APP_ORIGIN).hostname === "127.0.0.1";
  const handle = <E, R>(
    effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    http.protect(effect).pipe(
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
        return jsonError(
          503,
          "The invitation service is unavailable. Try again.",
        );
      }),
      Effect.withTracerEnabled(false),
    );

  const issue = Effect.gen(function* () {
    yield* requireOwnerSession;
    const body = yield* readBody(InviteAccount);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a valid email address.");
    if (!local && !emailEnabled)
      return yield* jsonError(503, "Account email delivery is unavailable.");
    const { email } = body.value;
    const accountId = crypto.randomUUID();
    const secret = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    const hash = yield* Effect.promise(() => digest(secret));
    const expiresAt = Date.now() + invitationLifetime;
    const [, inserted] = yield* Effect.tryPromise(() =>
      db.batch([
        db
          .prepare(
            `
        UPDATE account_invitations SET expires_at = 0
        WHERE email = ? AND consumed_at IS NULL
      `,
          )
          .bind(email),
        db
          .prepare(
            `
        INSERT INTO account_invitations (account_id, email, digest, expires_at)
        SELECT ?1, ?2, ?3, ?4
        WHERE NOT EXISTS (
          SELECT 1 FROM oneapp_auth_identifiers WHERE namespace = 'email' AND value = ?2
        )
        RETURNING account_id
      `,
          )
          .bind(accountId, email, hash, expiresAt),
      ]),
    );
    if (inserted?.results.length !== 1)
      return yield* jsonError(
        409,
        "That email address already belongs to an account.",
      );

    const link = new URL(acceptInvitationPage, env.APP_ORIGIN);
    link.hash = secret;
    if (!local) {
      const delivery = yield* EmailDelivery.EmailDelivery;
      yield* delivery.send({
        to: email,
        subject: `Your invitation to ${appName}`,
        text: Redacted.make(
          `Open this link to verify your email and set your Orumai password: ${link.href}\n\nThe link expires in 24 hours and can be used once.`,
        ),
      });
    }
    return yield* HttpServerResponse.json(
      { accountId, expiresAt, ...(local ? { link: link.href } : {}) },
      { status: 201, headers: privateHeaders },
    );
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
          invitation: {
            accountId: AuthSchema.SubjectId.make(invite.accountId),
            redemptionId,
          },
        },
      })
      .pipe(
        Effect.provideService(Auth.AuthRequest, {
          invocation: { _tag: "Guest" },
          credentials: {},
          credentialCommandSink: () => Effect.void,
        }),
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
      return yield* jsonError(400, "Enter the pilot account ID.");
    const { accountId } = body.value;
    const pilot = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
      SELECT account_id FROM account_invitations WHERE account_id = ? AND consumed_at IS NOT NULL
    `,
        )
        .bind(accountId)
        .first(),
    );
    if (!pilot) return yield* jsonError(404, "Pilot account not found.");
    const now = Date.now();
    const revision = crypto.randomUUID();
    const [account] = yield* Effect.tryPromise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE accounts SET active = 0, security_revision = ?
        WHERE id = ? RETURNING id`,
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
    if (account?.results.length !== 1)
      return yield* jsonError(404, "Pilot account not found.");
    yield* Effect.tryPromise(() =>
      env.INBOX_UPDATES.getByName(
        workspaceSocketName(accountId),
      ).disconnectAccount(accountId),
    );
    return noContent();
  });

  return Layer.mergeAll(
    HttpRouter.add("POST", invitationsPath, handle(issue)),
    HttpRouter.add("POST", redeemInvitationPath, handle(redeem)),
    HttpRouter.add("POST", disablePilotPath, handle(disable)),
  );
};
