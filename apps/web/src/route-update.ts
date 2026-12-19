import { Function, Option } from "effect";
import type {
  Return,
  ReturnWithOutMessage,
  Step,
} from "@orumai/ui/update-result";
import { mapMessage, mapMessages, type Command } from "./route-command.ts";
export type {
  Return,
  ReturnWithOutMessage,
  Step,
  StepWithOutMessage,
} from "@orumai/ui/update-result";

export const combine: {
  <Model, Message>(
    steps: readonly Step<Model, Message>[],
  ): Step<Model, Message>;
  <Model, Message>(
    model: Model,
    steps: readonly Step<Model, Message>[],
  ): Return<Model, Message>;
} = Function.dual(
  2,
  <Model, Message>(model: Model, steps: readonly Step<Model, Message>[]) => {
    if (!steps.length) return { model };
    const commands: Command<Message>[] = [];
    for (const step of steps) {
      const next = step(model);
      model = next.model;
      commands.push(...(next.commands ?? []));
    }
    return { model, commands };
  },
);

type CommandMapping<ChildMessage, ParentMessage> = {
  liftCommand: (task: Command<ChildMessage>) => Command<ParentMessage>;
  liftCommands: (
    tasks: readonly Command<ChildMessage>[],
  ) => Command<ParentMessage>[];
};

type ChildUpdate<
  Parent,
  ParentMessage,
  Child,
  Input,
  ChildMessage,
  Outcome,
  ParentOutcome,
> = {
  update: (
    model: Child,
    input: Input,
  ) => ReturnWithOutMessage<Child, ChildMessage, Outcome>;
  read: (model: Parent) => Option.Option<Child>;
  write: (model: Parent, child: Child) => Parent;
  toParentMessage: (message: ChildMessage) => ParentMessage;
  foldOutMessage?: (
    outcome: Outcome,
    commands: CommandMapping<ChildMessage, ParentMessage>,
  ) => (
    model: Parent,
  ) => ReturnWithOutMessage<Parent, ParentMessage, ParentOutcome>;
};

export const foldChild = <
  Parent,
  ParentMessage,
  Child,
  Input,
  ChildMessage,
  Outcome,
  ParentOutcome = never,
>(
  config: ChildUpdate<
    Parent,
    ParentMessage,
    Child,
    Input,
    ChildMessage,
    Outcome,
    ParentOutcome
  >,
): {
  (
    model: Parent,
    input: Input,
  ): ReturnWithOutMessage<Parent, ParentMessage, ParentOutcome>;
  (
    input: Input,
  ): (
    model: Parent,
  ) => ReturnWithOutMessage<Parent, ParentMessage, ParentOutcome>;
} => {
  const liftCommand = (task: Command<ChildMessage>) =>
    mapMessage(task, config.toParentMessage);
  const liftCommands = (tasks: readonly Command<ChildMessage>[]) =>
    mapMessages(tasks, config.toParentMessage);
  return Function.dual(2, (model: Parent, input: Input) => {
    const child = config.read(model);
    if (Option.isNone(child)) return { model };
    const next = config.update(child.value, input);
    const parent = config.write(model, next.model);
    const commands = liftCommands(next.commands ?? []);
    if (next.outMessage === undefined || !config.foldOutMessage)
      return { model: parent, commands };
    const result = config.foldOutMessage(next.outMessage, {
      liftCommand,
      liftCommands,
    })(parent);
    return { ...result, commands: [...commands, ...(result.commands ?? [])] };
  });
};

export const foldChildAt = <
  Parent,
  ParentMessage,
  Key,
  Child,
  Input,
  ChildMessage,
  Outcome,
>(config: {
  update: (
    model: Child,
    input: Input,
  ) => ReturnWithOutMessage<Child, ChildMessage, Outcome>;
  readAt: (model: Parent, key: Key) => Option.Option<Child>;
  writeAt: (model: Parent, key: Key, child: Child) => Parent;
  toParentMessage: (key: Key, message: ChildMessage) => ParentMessage;
  foldOutMessage: (
    key: Key,
  ) => (outcome: Outcome) => Step<Parent, ParentMessage>;
}): {
  (model: Parent, key: Key, input: Input): Return<Parent, ParentMessage>;
  (key: Key, input: Input): Step<Parent, ParentMessage>;
} =>
  Function.dual(3, (model: Parent, key: Key, input: Input) =>
    foldChild({
      update: config.update,
      read: (model: Parent) => config.readAt(model, key),
      write: (model, child) => config.writeAt(model, key, child),
      toParentMessage: (message) => config.toParentMessage(key, message),
      foldOutMessage: config.foldOutMessage(key),
    })(model, input),
  );
