import { Schema } from "effect";
import { ItemId, Tag } from "./items-contract.ts";
import { TaskAttachment } from "./task-attachment-contract.ts";
import { ProjectSummary } from "./task-projects-contract.ts";
import { Task, TaskAuthorKind, WorkspaceActorKind } from "./tasks-contract.ts";

export const McpProjectPage = Schema.Struct({
  projects: Schema.Array(ProjectSummary),
  nextOffset: Schema.NullOr(Schema.Int),
});

export const TaskActor = Schema.NullOr(
  Schema.Struct({
    kind: WorkspaceActorKind,
    label: Schema.NonEmptyString,
  }),
);

const { description, author, assignee, projectId, tagIds, ...summaryFields } =
  Task.fields;
export const McpTaskSummary = Schema.Struct({
  ...summaryFields,
  project: Schema.NullOr(ProjectSummary),
  tags: Schema.Array(Tag),
  author: Schema.NullOr(
    Schema.Struct({ kind: TaskAuthorKind, label: Schema.NonEmptyString }),
  ),
  assignee: TaskActor,
  attachments: Schema.Array(TaskAttachment),
  url: Schema.String,
});
const dependencies = Schema.Array(
  Schema.Struct({
    id: Task.fields.id,
    title: Task.fields.title,
    status: Task.fields.status,
    url: Schema.String,
  }),
);
export const McpTask = Schema.Struct({
  ...McpTaskSummary.fields,
  description,
  dependsOn: dependencies,
  blocks: dependencies,
});
export const McpTaskPage = Schema.Struct({
  tasks: Schema.Array(McpTaskSummary),
  nextOffset: Schema.NullOr(Schema.Int),
});
export const McpTaskResult = Schema.Struct({ task: McpTask });
export const McpTaskReceipt = Schema.Struct({
  id: ItemId,
  revision: ItemId,
  assignee: TaskActor,
  url: Schema.String,
});
