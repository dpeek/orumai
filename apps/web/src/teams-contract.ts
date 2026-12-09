import { Schema } from "effect";
import { InviteAccount } from "./account-invitation-contract.ts";
import { RequestPasswordReset } from "./password-recovery-contract.ts";

export const teamsApi = "/api/teams";
export const teamApi = (id: string) => `${teamsApi}/${id}` as const;
export const teamInvitationsApi = (id: string) =>
  `${teamApi(id)}/invitations` as const;
export const acceptTeamInvitationApi = (id: string) =>
  `${teamsApi}/invitations/${id}/accept` as const;
export const teamMembersApi = (teamId: string) =>
  `${teamApi(teamId)}/members` as const;
export const teamMemberApi = (teamId: string, accountId: string) =>
  `${teamMembersApi(teamId)}/${accountId}` as const;

export const TeamId = Schema.String.check(Schema.isUUID(4));
export const teamNameLimit = 100;
export const TeamNameInput = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(teamNameLimit),
);
const TeamNameRevision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const CreateTeam = Schema.Struct({ name: TeamNameInput });
export const RenameTeam = Schema.Struct({
  name: TeamNameInput,
  revision: TeamNameRevision,
});
export const TeamName = Schema.Struct({
  name: Schema.String,
  revision: TeamNameRevision,
});
export const InviteTeamMember = InviteAccount;
export const AddTeamMember = RequestPasswordReset;
export const teamInviteRecipientUnavailable =
  "team-invite-recipient-unavailable";

const Team = Schema.Struct({
  id: TeamId,
  name: Schema.String,
  role: Schema.Literals(["owner", "member"]),
});
export const TeamList = Schema.Struct({
  teams: Schema.Array(Team),
  invitations: Schema.Array(Schema.Struct({ id: TeamId, name: Schema.String })),
});
export const TeamDetail = Schema.Struct({
  ...Team.fields,
  revision: TeamNameRevision,
  members: Schema.Array(
    Schema.Struct({
      accountId: Schema.String,
      email: Schema.NullOr(Schema.String),
      role: Team.fields.role,
    }),
  ),
  invitations: Schema.Array(
    Schema.Struct({ id: TeamId, email: Schema.NullOr(Schema.String) }),
  ),
});
