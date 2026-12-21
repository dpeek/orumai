export {
  mailboxes,
  mailboxAddresses,
  mailboxGrants,
  mailInboundRoutes,
  mailDomainRoutes,
} from "./mailbox-tables.ts";
import { authTables } from "./database.ts";
export { pushSubscriptions, mailPushOutbox } from "./push-tables.ts";
export {
  mailImports,
  mailImportCompletions,
  mailImportRuns,
} from "./mail-import-tables.ts";
export {
  people,
  personAddresses,
  companyDomains,
  contactDeletions,
} from "./people-tables.ts";
export {
  deletedContactMailRelations,
  mailBodyTerms,
  mailBodyText,
  mailChanges,
  mailConversations,
  mailIndexKeys,
  mailIndexMessages,
  mailIndexScans,
  mailReaderStatus,
  mailSenderRules,
  mailSenderAvatars,
  mailSendRequests,
} from "./mail-tables.ts";

export {
  accountDeletions,
  accountDeletionObjects,
  accountObjectWrites,
  accountEmailChanges,
  accountInvitations,
  accounts,
  accountTaskFields,
  cliLogins,
  cliTokens,
  extensionTokens,
  links,
  linkChanges,
  oauthAssertions,
  oauthGrants,
} from "./database.ts";
export const {
  identifiers,
  credentials,
  sessions,
  pending,
  passwords,
  proofs,
  emailCredentials,
} = authTables;
export {
  bitwardenAuthorizations,
  bitwardenDeviceSessions,
} from "./bitwarden/tables.ts";
export {
  personalVaultAttachmentCleanup,
  personalVaultAttachments,
  personalVaultDeletedItems,
  personalVaultFolders,
  personalVaultImports,
  personalVaultItems,
  personalVaults,
} from "./vault/tables.ts";

export {
  calendars,
  calendarEvents,
  calendarInvitations,
  calendarMovedUids,
  calendarPushOutbox,
  calendarReplicaClocks,
  calendarReplicaChanges,
} from "./calendar-tables.ts";
export {
  itemChanges,
  itemEdges,
  itemRelations,
  items,
  itemTags,
  savedViews,
  personalViews,
  tags,
  workspaceItems,
  workspaceSavedViews,
  workspaceItemChanges,
  workspaceItemEdges,
  workspaceItemRelations,
  workspaceItemTags,
  workspaceTags,
} from "./item-tables.ts";
export {
  deletedTaskAttachments,
  tasks,
  taskAttachmentDrafts,
  taskAttachments,
  taskChanges,
  taskRuns,
  taskClaimFailures,
  taskViews,
  taskProjects,
  workspaceDeletedTaskAttachments,
  workspaceTaskAttachmentDrafts,
  workspaceTaskAttachments,
  workspaceTaskProjects,
  workspaceTaskRuns,
  workspaceTasks,
} from "./task-tables.ts";
export {
  fileChanges,
  fileObjects,
  files,
  workspaceFileObjects,
  workspaceFiles,
} from "./file-tables.ts";
export {
  accountInitialWorkspaces,
  initialWorkspaceSharing,
  workspaceMemberships,
  workspaceItemReaders,
  workspaces,
} from "./team-tables.ts";
export {
  chatChannels,
  chatChannelMemberships,
  chatConversations,
  chatMessages,
  chatChannelMembers,
  chatConversationMembers,
} from "./chat-tables.ts";
export {
  projectChatImages,
  projectChatSessions,
  projectChatTurns,
} from "./project-chat-tables.ts";
export { workspaceLinks } from "./link-tables.ts";
export {
  automaticPlanningSettings,
  automaticPlanningTurns,
  decisionDeliveryAttempts,
  decisions,
  planningGoals,
  planningHistory,
  planningJobs,
  taskApprovals,
} from "./decision-tables.ts";
