import { Schema } from "effect";
import { accountPath } from "./account-contract.ts";
import { RequestPasswordReset } from "./password-recovery-contract.ts";

export const acceptInvitationPage = "/accept-invitation";
export const invitationsPath = `${accountPath}/invitations`;
export const redeemInvitationPath = `${invitationsPath}/redeem`;
export const disablePilotPath = `${accountPath}/disable-pilot`;

export const InviteAccount = RequestPasswordReset;
export const InvitationSecret = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
export const RedeemInvitation = Schema.Struct({
  secret: Schema.RedactedFromValue(InvitationSecret),
  newPassword: Schema.RedactedFromValue(
    Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  ),
});
export const DisablePilot = Schema.Struct({
  accountId: Schema.String.check(Schema.isUUID(4)),
});
