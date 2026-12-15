import { Schema } from "effect";
import {
  Workspace,
  WorkspaceDetail,
  WorkspaceList,
  workspaceMembershipPaths,
} from "./workspaces-contract.ts";

// Shipped clients still use these routes and response shapes.
export const teamsApi = "/api/teams";
export const {
  detail: teamApi,
  invitations: teamInvitationsApi,
  accept: acceptTeamInvitationApi,
  members: teamMembersApi,
  member: teamMemberApi,
} = workspaceMembershipPaths(teamsApi);
export const teamInviteRecipientUnavailable =
  "team-invite-recipient-unavailable";

export const TeamList = Schema.Struct({
  teams: WorkspaceList.fields.workspaces,
  invitations: WorkspaceList.fields.invitations,
});
export const TeamDetail = Schema.Struct({
  ...Workspace.fields,
  revision: WorkspaceDetail.fields.revision,
  members: WorkspaceDetail.fields.members,
  invitations: WorkspaceDetail.fields.invitations,
});
