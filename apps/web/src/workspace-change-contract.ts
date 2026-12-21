import { Schema } from "effect";
import {
  chatChannelChanged,
  chatHistoryInvalidated,
  chatMembershipsChanged,
} from "./chat-contract.ts";
import type { filesChanged } from "./files-contract.ts";
import type { inboxChanged } from "./inbox-contract.ts";
import { tagsChanged } from "./items-contract.ts";
import { ItemSource } from "./item-sync-contract.ts";
import {
  type itemRelationsChanged,
  type privateMailRelationsChanged,
  taskDependenciesChanged,
} from "./item-relations-contract.ts";
import { projectChatQueued } from "./project-chat-contract.ts";
import { type decisionsChanged, planningQueued } from "./decisions-contract.ts";
import type {
  personalViewsChanged,
  viewsChanged,
} from "./saved-views-contract.ts";
import type { projectsChanged } from "./task-projects-contract.ts";
import type { TaskRunLeaseChanged } from "./task-run-contract.ts";
import { tasksChanged } from "./tasks-contract.ts";

export const workspaceEventsPath = "/api/workspace/events";
export const taskRunnerEventsPath = `${workspaceEventsPath}/tasks`;
export const scopedItemChangesParameter = "scopedItemChanges";

export const mailboxAccessChanged = "mailbox-access-changed";
export const linksChanged = "links.changed";
export const itemSourcesChanged = "items.sources-changed";
export const ScopedItemsChanged = Schema.Struct({
  type: Schema.Literal("items.workspace-changed"),
  workspaceId: ItemSource.fields.workspaceId,
  accessRevision: ItemSource.fields.accessRevision,
});
export type ScopedItemsChanged = typeof ScopedItemsChanged.Type;
export type ItemAccessChanged = {
  type: "items.access-changed";
  workspaceId: string;
};

export const isTaskQueueChange = (change: unknown) =>
  change === tasksChanged ||
  change === tagsChanged ||
  change === taskDependenciesChanged;

export const isRunnerWake = (change: unknown) =>
  isTaskQueueChange(change) ||
  change === projectChatQueued ||
  change === planningQueued;

export type ItemChange =
  | typeof itemSourcesChanged
  | ScopedItemsChanged
  | ItemAccessChanged
  | typeof projectsChanged
  | typeof viewsChanged
  | typeof personalViewsChanged
  | typeof itemRelationsChanged
  | typeof privateMailRelationsChanged
  | typeof taskDependenciesChanged
  | typeof filesChanged
  | typeof linksChanged
  | typeof tagsChanged
  | typeof tasksChanged
  | typeof TaskRunLeaseChanged.Type;
export type WorkspaceChange =
  | ItemChange
  | typeof projectChatQueued
  | typeof planningQueued
  | typeof decisionsChanged
  | typeof inboxChanged
  | typeof mailboxAccessChanged
  | typeof chatHistoryInvalidated
  | typeof chatMembershipsChanged
  | ReturnType<typeof chatChannelChanged>;
export type NotifyItemChange = (account: string, change: ItemChange) => void;
