import { Schema } from "effect";
import { RequestPasswordReset } from "./password-recovery-contract.ts";

export const workspaceMembershipPaths = <Base extends `/${string}`>(
  base: Base,
) => {
  const detail = (id: string) => `${base}/${id}` as const;
  const members = (id: string) => `${detail(id)}/members` as const;
  return {
    detail,
    invitations: (id: string) => `${detail(id)}/invitations` as const,
    accept: (id: string) => `${base}/invitations/${id}/accept` as const,
    members,
    leave: (id: string) => `${detail(id)}/leave` as const,
    member: (id: string, accountId: string) =>
      `${members(id)}/${accountId}` as const,
  };
};

export const workspacesApi = "/api/workspaces";
export const workspaceIdHeader = "x-orumai-workspace-id";
export const {
  detail: workspaceApi,
  invitations: workspaceInvitationsApi,
  accept: acceptWorkspaceInvitationApi,
  members: workspaceMembersApi,
  member: workspaceMemberApi,
  leave: leaveWorkspaceApi,
} = workspaceMembershipPaths(workspacesApi);
export const workspaceInvitationApi = (
  workspaceId: string,
  invitationId: string,
) => `${workspaceInvitationsApi(workspaceId)}/${invitationId}` as const;
export const transferWorkspaceApi = (id: string) =>
  `${workspaceApi(id)}/transfer` as const;
export const initialWorkspaceSharingApi = (id: string) =>
  `${workspaceApi(id)}/sharing` as const;

export const WorkspaceId = Schema.String.check(Schema.isUUID(4));
export const workspaceNameLimit = 100;
export const WorkspaceNameInput = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(workspaceNameLimit),
);
const WorkspaceNameRevision = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
export const CreateWorkspace = Schema.Struct({ name: WorkspaceNameInput });
export const RenameWorkspace = Schema.Struct({
  name: WorkspaceNameInput,
  revision: WorkspaceNameRevision,
});
export const WorkspaceName = Schema.Struct({
  name: Schema.String,
  revision: WorkspaceNameRevision,
});
export const WorkspaceContentConsent = Schema.Struct({
  confirmSharedContent: Schema.Literal(true),
});
export const InitialWorkspaceSharingConsent = Schema.Struct({
  name: WorkspaceNameInput,
  confirmPrivateCapture: Schema.Literal(true),
});
export const InviteWorkspaceMember = Schema.Struct({
  ...RequestPasswordReset.fields,
  confirmSharedContent: Schema.optionalKey(Schema.Literal(true)),
});
export const AddWorkspaceMember = InviteWorkspaceMember;
export const TransferWorkspace = Schema.Struct({
  accountId: Schema.NonEmptyString,
  email: Schema.String,
  revision: WorkspaceNameRevision,
  confirmSharedContent: Schema.optionalKey(Schema.Literal(true)),
});
export const workspaceInviteRecipientUnavailable =
  "workspace-invite-recipient-unavailable";

export const Workspace = Schema.Struct({
  id: WorkspaceId,
  name: Schema.String,
  role: Schema.Literals(["owner", "member"]),
});
export const WorkspaceList = Schema.Struct({
  initialWorkspace: Schema.NullOr(Workspace),
  workspaces: Schema.Array(Workspace),
  invitations: Schema.Array(
    Schema.Struct({
      id: WorkspaceId,
      name: Schema.String,
      sharesContent: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export const WorkspaceDetail = Schema.Struct({
  ...Workspace.fields,
  membershipOpen: Schema.Boolean,
  privateItemCount: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  sharedArea: Schema.optionalKey(Workspace),
  initialWorkspaceArea: Schema.optionalKey(Schema.Literal(true)),
  revision: WorkspaceNameRevision,
  members: Schema.Array(
    Schema.Struct({
      accountId: Schema.String,
      email: Schema.NullOr(Schema.String),
      role: Workspace.fields.role,
      active: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  invitations: Schema.Array(
    Schema.Struct({ id: WorkspaceId, email: Schema.NullOr(Schema.String) }),
  ),
});
