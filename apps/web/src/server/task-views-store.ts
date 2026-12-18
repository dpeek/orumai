import type { D1Database } from "@cloudflare/workers-types";
import { asTaskView, taskViewDefinition } from "../saved-views-contract.ts";
import {
  defaultTaskSort,
  type RevisionedTaskViewWrite,
  type TaskViewWrite,
} from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { listSavedViews, writeSavedView } from "./saved-views-store.ts";

export const listTaskViews = async (
  db: D1Database,
  account: string,
  format?: string,
) =>
  (await listSavedViews(db, account, "tasks", format)).flatMap(
    (view) => asTaskView(view) ?? [],
  );

const taskWrite = (input: TaskViewWrite | RevisionedTaskViewWrite) => {
  switch (input._tag) {
    case "Create":
      return {
        ...input,
        name: "Untitled View",
        definition: taskViewDefinition({
          filters: emptyFilters,
          sort: defaultTaskSort,
        }),
      };
    case "Save":
      return {
        _tag: input._tag,
        id: input.id,
        ...("revision" in input ? { revision: input.revision } : {}),
        definition: taskViewDefinition(input),
      };
    case "Delete":
      return { ...input, _tag: "Hide" as const };
    default:
      return input;
  }
};

export const writeRevisionedTaskView = (
  db: D1Database,
  account: string,
  input: RevisionedTaskViewWrite,
  now: number,
) => writeSavedView(db, account, taskWrite(input), now);

export const writeTaskView = async (
  db: D1Database,
  account: string,
  input: TaskViewWrite,
  now: number,
) => {
  const view = await writeSavedView(db, account, taskWrite(input), now);
  return view && typeof view !== "string" ? asTaskView(view) : null;
};
