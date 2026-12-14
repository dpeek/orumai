import { Action, Source } from "@yielded/sync";
import { Schema } from "effect";
import { TaskSnapshot, tasksApi } from "./tasks-contract.ts";

export {
  tasksPageApi,
  TaskPageRequest,
  TaskPage,
  taskPageByteLimit,
} from "./task-page-contract.ts";
const version = TaskSnapshot.fields.version;
export const TaskVersion = Schema.Struct({ version });

export const TaskVersionSource = Source.make({
  kind: "tasks",
  path: `${tasksApi}/sync`,
  schemaVersion: 2,
  snapshot: TaskVersion,
  event: TaskVersion,
  actions: [
    Action.make("project", {
      payload: version,
      success: version,
      error: Schema.Never,
    }),
  ],
});
