import { Schema } from "effect";
import { InboxMessageId } from "./inbox-contract.ts";
import { ItemId } from "./items-contract.ts";
import { TaskDate, TaskStatus } from "./tasks-contract.ts";

export const homeApi = "/api/home";
export const homeItemLimit = 5;
export const HomeSource = Schema.Literals(["tasks", "documents", "mail"]);
export type HomeSource = typeof HomeSource.Type;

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

// Missing keys were not requested. A null value marks an unavailable source.
export const HomeFeed = Schema.Struct({
  tasks: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeTask))),
  documents: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeDocument))),
  mail: Schema.optionalKey(Schema.NullOr(Schema.Array(HomeMail))),
});
export type HomeFeed = typeof HomeFeed.Type;
