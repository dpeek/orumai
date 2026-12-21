import { inArray } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import {
  defaultTaskStatus,
  taskStatuses,
  taskAuthorKinds,
  workspaceActorKinds,
  type Task,
} from "../tasks-contract.ts";
import type { TaskAttachment } from "../task-attachment-contract.ts";
import { taskRunPhases, type TaskRun } from "../task-run-contract.ts";
import { items, workspaceItems } from "./item-tables.ts";
import { accounts } from "./database.ts";
import { workspaces } from "./team-tables.ts";

const projectFields = () => ({
  name: text().notNull(),
  repositoryUrl: text("repository_url").notNull(),
  baseBranch: text("base_branch").notNull(),
  createdAt: integer("created_at").notNull(),
  description: text().notNull().default(""),
});

const taskFields = () => ({
  description: text().notNull().default(""),
  status: text({ enum: taskStatuses }).notNull().default(defaultTaskStatus),
  priority: text().$type<Task["priority"]>(),
  dueOn: text("due_on"),
});

const runFields = () => ({
  id: text().notNull(),
  claimRevision: text("claim_revision").notNull(),
  assignmentRequestRevision: text("assignment_request_revision"),
  phase: text({ enum: taskRunPhases }).notNull(),
  startedAt: integer("started_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  expiresAt: integer("expires_at"),
  finishedAt: integer("finished_at"),
  outcome: text().$type<TaskRun["outcome"]>(),
  summary: text(),
  reason: text(),
  deploymentUrl: text("deployment_url"),
});

const attachmentFields = () => ({
  name: text().notNull(),
  mediaType: text("media_type").$type<TaskAttachment["mediaType"]>().notNull(),
  size: integer().notNull(),
  createdAt: integer("created_at").notNull(),
});

export const taskChanges = sqliteTable("task_changes", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  version: integer().notNull(),
  projectedVersion: integer("projected_version").notNull().default(0),
});

export const taskProjects = sqliteTable(
  "task_projects",
  {
    id: text().primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ...projectFields(),
  },
  (table) => [
    index("task_projects_account").on(
      table.accountId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    accountId: text("account_id").notNull(),
    itemId: text("item_id").notNull(),
    ...taskFields(),
    author: text({ enum: workspaceActorKinds }),
    assignee: text({ enum: workspaceActorKinds }),
    projectId: text("project_id").references(() => taskProjects.id),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.itemId] }),
    check("tasks_status", inArray(table.status, taskStatuses).inlineParams()),
    foreignKey({
      columns: [table.accountId, table.itemId],
      foreignColumns: [items.accountId, items.id],
    }).onDelete("cascade"),
  ],
);

// A failed claim has no run or lease. Keep its diagnostic private and scoped
// to one revision so an old failure never blocks edited or recreated work.
export const taskClaimFailures = sqliteTable(
  "task_claim_failures",
  {
    accountId: text("account_id").notNull(),
    taskId: text("task_id").notNull(),
    revision: text().notNull(),
    reference: text().notNull(),
    kind: text().notNull(),
    attempts: integer().notNull(),
    at: integer().notNull(),
    retryAt: integer("retry_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.taskId] }),
    foreignKey({
      columns: [table.accountId, table.taskId],
      foreignColumns: [tasks.accountId, tasks.itemId],
    }).onDelete("cascade"),
  ],
);

export const taskRuns = sqliteTable(
  "task_runs",
  {
    accountId: text("account_id").notNull(),
    taskId: text("task_id").notNull(),
    ...runFields(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.taskId] }),
    foreignKey({
      columns: [table.accountId, table.taskId],
      foreignColumns: [tasks.accountId, tasks.itemId],
    }).onDelete("cascade"),
  ],
);

export const taskAttachments = sqliteTable(
  "task_attachments",
  {
    accountId: text("account_id").notNull(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    ...attachmentFields(),
    state: text({ enum: ["pending", "staged", "ready", "removed"] }).notNull(),
    inlineDeleteAfter: integer("inline_delete_after"),
    objectId: text("object_id"),
    sha256: text(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.taskId, table.id] }),
    foreignKey({
      columns: [table.accountId, table.taskId],
      foreignColumns: [tasks.accountId, tasks.itemId],
    }).onDelete("cascade"),
    index("task_attachments_cleanup").on(table.state, table.createdAt),
  ],
);

export const taskAttachmentDrafts = sqliteTable(
  "task_attachment_drafts",
  {
    accountId: text("account_id").notNull(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    ...attachmentFields(),
    state: text({ enum: ["pending", "staged", "removed"] }).notNull(),
    objectId: text("object_id").notNull(),
    sha256: text().notNull(),
    author: text({ enum: workspaceActorKinds }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.taskId, table.id] }),
    index("task_attachment_drafts_cleanup").on(table.createdAt),
  ],
);

export const deletedTaskAttachments = sqliteTable(
  "deleted_task_attachments",
  {
    accountId: text("account_id").notNull(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    deleteAfter: integer("delete_after").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.taskId, table.id] }),
    index("deleted_task_attachments_due").on(table.deleteAfter),
  ],
);

// Kept while the previous Worker can still edit task views during rollout.
export const taskViews = sqliteTable(
  "task_views",
  {
    accountId: text("account_id").notNull(),
    id: text().notNull(),
    name: text().notNull(),
    createdAt: integer("created_at").notNull(),
    filters: text().notNull(),
    sort: text().notNull(),
    deletedReceipt: text("deleted_receipt"),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.id] })],
);

// Initial workspace writes still enter through the legacy tables. The migration
// mirrors them transactionally, including writes from an overlapping Worker.
const workspaceId = () =>
  text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const workspaceTaskProjects = sqliteTable(
  "workspace_task_projects",
  {
    workspaceId: workspaceId(),
    id: text().notNull(),
    ...projectFields(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    index("workspace_task_projects_order").on(
      table.workspaceId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const workspaceTasks = sqliteTable(
  "workspace_tasks",
  {
    workspaceId: text("workspace_id").notNull(),
    itemId: text("item_id").notNull(),
    ...taskFields(),
    author: text({ enum: taskAuthorKinds }),
    // Historical identity survives account deletion and ownership changes.
    authorAccountId: text("author_account_id"),
    assignee: text({ enum: workspaceActorKinds }),
    projectId: text("project_id"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.itemId] }),
    check(
      "workspace_tasks_status",
      inArray(table.status, taskStatuses).inlineParams(),
    ),
    foreignKey({
      columns: [table.workspaceId, table.itemId],
      foreignColumns: [workspaceItems.workspaceId, workspaceItems.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [
        workspaceTaskProjects.workspaceId,
        workspaceTaskProjects.id,
      ],
    }),
  ],
);

export const workspaceTaskRuns = sqliteTable(
  "workspace_task_runs",
  {
    workspaceId: text("workspace_id").notNull(),
    taskId: text("task_id").notNull(),
    ...runFields(),
    runnerAccountId: text("runner_account_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.taskId] }),
    foreignKey({
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [workspaceTasks.workspaceId, workspaceTasks.itemId],
    }).onDelete("cascade"),
  ],
);

export const workspaceTaskAttachments = sqliteTable(
  "workspace_task_attachments",
  {
    workspaceId: text("workspace_id").notNull(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    ...attachmentFields(),
    state: text({ enum: ["pending", "staged", "ready", "removed"] }).notNull(),
    inlineDeleteAfter: integer("inline_delete_after"),
    objectId: text("object_id"),
    objectKey: text("object_key").notNull().unique(),
    sha256: text(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.taskId, table.id] }),
    foreignKey({
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [workspaceTasks.workspaceId, workspaceTasks.itemId],
    }).onDelete("cascade"),
  ],
);

export const workspaceTaskAttachmentDrafts = sqliteTable(
  "workspace_task_attachment_drafts",
  {
    workspaceId: workspaceId(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    ...attachmentFields(),
    state: text({ enum: ["pending", "staged", "removed"] }).notNull(),
    objectId: text("object_id").notNull(),
    objectKey: text("object_key").notNull().unique(),
    sha256: text().notNull(),
    author: text({ enum: taskAuthorKinds }).notNull(),
    authorAccountId: text("author_account_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.taskId, table.id] }),
  ],
);

export const workspaceDeletedTaskAttachments = sqliteTable(
  "workspace_deleted_task_attachments",
  {
    workspaceId: workspaceId(),
    taskId: text("task_id").notNull(),
    id: text().notNull(),
    objectKey: text("object_key").notNull().unique(),
    deleteAfter: integer("delete_after").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.taskId, table.id] }),
  ],
);
