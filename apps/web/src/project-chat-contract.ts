import { Schema } from "effect";
import { FileName } from "./files-contract.ts";
import { ItemId } from "./items-contract.ts";
import { ProjectSummary } from "./task-projects-contract.ts";

export const ProjectChatId = ItemId;
export const projectChatActionApi = (id: string) =>
  `/api/chat/projects/${id}/action` as const;
export const projectChatStageImageApi = (
  projectId: string,
  requestId: string,
  imageId: string,
) =>
  `/api/chat/projects/${projectId}/drafts/${requestId}/images/${imageId}` as const;
export const projectChatImageApi = (
  projectId: string,
  sequence: number | string,
  imageId: string,
) =>
  `/api/chat/projects/${projectId}/messages/${sequence}/images/${imageId}` as const;
export const projectChatRunnerImageApi = (projectId: string, imageId: string) =>
  `/api/chat/runner/projects/${projectId}/images/${imageId}` as const;
export const projectChatRunnerUploadApi = (
  projectId: string,
  sequence: number | string,
  leaseId: string,
  imageId: string,
) =>
  `/api/chat/runner/projects/${projectId}/turns/${sequence}/${leaseId}/images/${imageId}` as const;
export const projectChatClaimApi = "/api/chat/runner/claim";
export const projectChatEventsApi = "/api/chat/runner/events";
export const projectChatQueued = "project-chat-queued";
export const projectChatAssistantId = "oru";
export const projectChatLeaseMs = 25_000;
export const projectChatReplyLimit = 32_000;
export const projectChatImageLimit = 4;
export const ProjectChatImage = Schema.Struct({ id: ItemId, name: FileName });
export const ProjectChatImageLease = Schema.Struct({
  sequence: Schema.Int,
  leaseId: ItemId,
});

export const runnerRepositoryName = (url: string) =>
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/iu
    .exec(url)?.[1]
    ?.toLowerCase();

export const ProjectChatRevision = Schema.Struct({
  branch: Schema.String,
  commit: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
});
export const ProjectChatStatus = Schema.Literals([
  "queued",
  "active",
  "stopping",
  "interrupted",
  "cancelled",
  "stopped",
  "completed",
]);
export const ProjectChatActivity = Schema.Literals([
  "Preparing repository",
  "Thinking",
  "Reading repository",
  "Writing reply",
]);
export const ProjectChatState = Schema.Struct({
  revision: Schema.NullOr(ProjectChatRevision),
  turn: Schema.NullOr(
    Schema.Struct({
      sequence: Schema.Int,
      sentAt: Schema.Int,
      status: ProjectChatStatus,
      activity: Schema.NullOr(ProjectChatActivity),
      reply: Schema.String,
    }),
  ),
});
export const ProjectChatAction = Schema.Struct({
  action: Schema.Literals(["cancel", "stop", "retry", "refresh"]),
  sequence: Schema.NullOr(Schema.Int),
});
export const ProjectChatClaimInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectChatId),
  supportsImages: Schema.optionalKey(Schema.Boolean),
  skip: Schema.optionalKey(
    Schema.Array(ProjectChatId).check(Schema.isMaxLength(8)),
  ),
});
export const ProjectChatClaim = Schema.Struct({
  project: ProjectSummary,
  sessionId: ItemId,
  leaseId: ItemId,
  sequence: Schema.Int,
  body: Schema.String,
  imageIds: Schema.optionalKey(
    Schema.Array(ItemId).check(Schema.isMaxLength(projectChatImageLimit)),
  ),
  previousSequence: Schema.NullOr(Schema.Int),
  revision: Schema.NullOr(ProjectChatRevision),
});
export const ProjectChatBatch = Schema.Struct({
  projectId: ProjectChatId,
  leaseId: ItemId,
  sequence: Schema.Int,
  reply: Schema.String.check(Schema.isMaxLength(projectChatReplyLimit)),
  imageIds: Schema.optionalKey(Schema.Array(ItemId)),
  activity: ProjectChatActivity,
  revision: Schema.NullOr(ProjectChatRevision),
  outcome: Schema.Literals(["running", "completed", "interrupted", "stopped"]),
});
export const ProjectChatBatchResult = Schema.Literals([
  "continue",
  "stop",
  "closed",
]);
