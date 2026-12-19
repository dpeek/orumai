import { Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import * as Files from "./files.ts";
import { filesFromItems } from "./item-files.ts";
import { tasksFromItems } from "./item-tasks.ts";
import {
  ItemSource,
  type ItemIndex,
  sameItemSource,
} from "./item-sync-contract.ts";
import * as Projects from "./task-projects.ts";
import * as Tasks from "./tasks.ts";

// Each additional workspace has its own drafts, write receipts and revision
// counters. Keep background saves routed to the editor that started them.
export const Model = Schema.Struct({
  source: ItemSource,
  version: Schema.NullOr(Schema.Natural),
  tasks: Tasks.Model,
  files: Files.Model,
});
export type Model = typeof Model.Type;

export const init = (
  session: typeof Files.Session.Type,
  source: ItemSource,
): Model => ({
  source,
  version: null,
  tasks: { ...Tasks.initial, accountId: session.accountId, source },
  files: { ...Files.initial, session: { ...session, source } },
});

export const Message = MessageSchema.TaggedEnum({
  Task: { message: Tasks.Message },
  File: { message: Files.Message },
});
export type Message = typeof Message.Type;
export const task = (message: Tasks.Message) => Message.Task({ message });
export const file = (message: Files.Message) => Message.File({ message });

type Outcome =
  { _tag: "OpenList"; mode: "push" | "replace" } | { _tag: "SessionExpired" };

export const update = (
  model: Model,
  message: Message,
  index: ItemIndex | null,
): Update.ReturnWithOutMessage<Model, Message, Outcome> => {
  if (!sameItemSource(index?.source, model.source)) return { model };
  if (message._tag === "Task") {
    const result = Tasks.update(model.tasks, message.message);
    const out = "outMessage" in result ? result.outMessage : undefined;
    return {
      model: { ...model, tasks: result.model },
      commands: Command.mapMessages(result.commands ?? [], task),
      ...(out?._tag === "OpenList" || out?._tag === "SessionExpired"
        ? { outMessage: out }
        : {}),
    };
  }
  const result = Files.update(
    model.files,
    message.message,
    filesFromItems(index),
  );
  const out = "outMessage" in result ? result.outMessage : undefined;
  return {
    model: { ...model, files: result.model },
    commands: Command.mapMessages(result.commands ?? [], file),
    ...(out?._tag === "OpenList" || out?._tag === "SessionExpired"
      ? { outMessage: out }
      : {}),
  };
};

export const receive = (
  model: Model,
  index: ItemIndex,
): Update.Return<Model, Message> => {
  if (!sameItemSource(index.source, model.source) || !model.files.session)
    return { model };
  if (model.version !== null && model.version > index.version) return { model };
  if (
    model.version === index.version &&
    (model.tasks.index || !tasksFromItems(index)) &&
    (model.files.index || !filesFromItems(index))
  )
    return { model };
  const tasks = tasksFromItems(index);
  const files = filesFromItems(index);
  const projects = Projects.projectSource(index, false, null);
  const accountId = model.files.session.accountId;
  const changes = [
    ...(tasks ? [task(Tasks.Message.IndexChanged({ index: tasks }))] : []),
    ...(projects ? [task(Tasks.toProjectMessage(projects))] : []),
    ...(files
      ? [file(Files.Message.IndexChanged({ accountId, index: files }))]
      : []),
  ];
  return Update.combine<Model, Message>(
    { ...model, version: index.version },
    changes.map((message) => (current) => {
      const { model: next, commands } = update(current, message, index);
      return { model: next, commands };
    }),
  );
};
