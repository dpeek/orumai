import { Schema } from "effect";
import { accountPath } from "./account-contract.ts";
import { RequestPasswordReset } from "./password-recovery-contract.ts";
import { PersonSummary } from "./people-contract.ts";

export const acceptInvitationPage = "/accept-invitation";
export const invitationsPath = `${accountPath}/invitations`;
export const redeemInvitationPath = `${invitationsPath}/redeem`;
export const resendInvitationPath = (id: string) =>
  `${invitationsPath}/${id}/resend` as const;
export const withdrawInvitationPath = (id: string) =>
  `${invitationsPath}/${id}` as const;
export const usersPath = `${accountPath}/users`;
export const deleteAccountPath = `${accountPath}/delete-user`;
export const disablePilotPath = `${accountPath}/disable-pilot`;

export const InvitationId = Schema.String.check(Schema.isUUID(4));
export const PendingInvitations = Schema.Array(
  Schema.Struct({
    id: InvitationId,
    email: Schema.String,
    expiresAt: Schema.Int,
  }),
);
export const PlatformUsers = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    email: Schema.NullOr(Schema.String),
    active: Schema.Boolean,
    canDisable: Schema.Boolean,
    deleting: Schema.optionalKey(Schema.Boolean),
    profile: Schema.NullOr(PersonSummary),
  }),
);

export const InviteAccount = Schema.Struct({
  ...RequestPasswordReset.fields,
  createOnly: Schema.optionalKey(Schema.Boolean),
});
const InitialPassword = Schema.RedactedFromValue(
  Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
);
export const CreateAccount = Schema.Struct({
  ...RequestPasswordReset.fields,
  newPassword: InitialPassword,
});
export const PendingInvitationConflict = Schema.Struct({
  code: Schema.Literal("pending-invitation"),
  email: Schema.String,
  error: Schema.NonEmptyString,
});
export const InvitationSecret = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
export const RedeemInvitation = Schema.Struct({
  secret: Schema.RedactedFromValue(InvitationSecret),
  newPassword: InitialPassword,
});
export const DeleteAccount = Schema.Struct({
  accountId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
});
export const DisablePilot = Schema.Struct({
  accountId: InvitationId,
});
