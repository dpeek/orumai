import { Schema } from "effect";
import type { StoredFile } from "./files-contract.ts";
import { InboxMessageId } from "./inbox-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  activeTaskStatuses,
  type Task,
  TaskDate,
  TaskStatus,
} from "./tasks-contract.ts";

export const homeApi = "/api/home";
export const homeItemLimit = 5;
export const homeDocumentWindowMs = 14 * 24 * 60 * 60 * 1000;
export const HomeSource = Schema.Literals(["tasks", "documents", "mail"]);
export type HomeSource = typeof HomeSource.Type;
export const HomeRequestSource = Schema.Union([
  HomeSource,
  Schema.Literals(["tasks-and-mail", "documents-and-mail"]),
]);
export type HomeRequestSource = typeof HomeRequestSource.Type;

export const homeRequestSources = (
  source: HomeRequestSource | null,
): readonly HomeSource[] => {
  switch (source) {
    case null:
      return HomeSource.literals;
    case "tasks-and-mail":
      return ["tasks", "mail"];
    case "documents-and-mail":
      return ["documents", "mail"];
    default:
      return [source];
  }
};

export const HomeSelection = Schema.Struct({
  source: HomeSource,
  id: Schema.String,
});
export type HomeSelection = typeof HomeSelection.Type;

export const homeSelectionFor = (fragment?: string): HomeSelection | null => {
  const [source, id, extra] = (fragment ?? "").split("/");
  return extra === undefined &&
    Schema.is(HomeSource)(source) &&
    Schema.is(source === "mail" ? InboxMessageId : ItemId)(id)
    ? { source, id }
    : null;
};

const summary = { title: Schema.String, updatedAt: Schema.Number };
const HomeTask = Schema.Struct({
  ...summary,
  id: ItemId,
  status: TaskStatus,
  dueOn: Schema.NullOr(TaskDate),
});
const HomeDocument = Schema.Struct({ ...summary, id: ItemId });
const HomeMail = Schema.Struct({ ...summary, id: InboxMessageId });

export const homeTaskSummary = ({
  id,
  title,
  updatedAt,
  status,
  dueOn,
}: typeof HomeTask.Type): typeof HomeTask.Type => ({
  id,
  title,
  updatedAt,
  status,
  dueOn,
});

export const projectActiveTasks = (
  tasks: readonly Task[],
): readonly (typeof HomeTask.Type)[] =>
  tasks
    .filter(
      ({ assignee, status }) =>
        assignee === "owner" &&
        activeTaskStatuses.some((active) => active === status),
    )
    .sort(
      (a, b) =>
        b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .slice(0, homeItemLimit)
    .map(homeTaskSummary);

export const projectRecentDocuments = (
  files: readonly StoredFile[],
  now: number,
): readonly (typeof HomeDocument.Type)[] => {
  const since = now - homeDocumentWindowMs;
  return files
    .filter(
      ({ authored, updatedAt }) =>
        authored && updatedAt >= since && updatedAt <= now,
    )
    .sort(
      (a, b) =>
        b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .slice(0, homeItemLimit)
    .map(({ id, name, updatedAt }) => ({ id, title: name, updatedAt }));
};

// Missing keys were not requested. A null value marks an unavailable source.
export const HomeFeed = Schema.Struct({
  tasks: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeTask))),
  documents: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeDocument))),
  mail: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeMail))),
});
export type HomeFeed = typeof HomeFeed.Type;
