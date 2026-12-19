import { Effect, Schema } from "effect";
import type { Task } from "@orumai/ui/update-result";

export type Command<Message> = Task<Message>;

export function define<Fields extends Schema.Struct.Fields, Message>(
  name: string,
  config: {
    args: Fields;
    messages: readonly unknown[];
    execute: (args: Schema.Struct<Fields>["Type"]) => Effect.Effect<Message>;
  },
): (args: Schema.Struct<Fields>["Type"]) => Command<Message>;
export function define<Message>(
  name: string,
  config: { messages: readonly unknown[]; execute: Effect.Effect<Message> },
): () => Command<Message>;
export function define<Message>(
  name: string,
  config: {
    execute: Effect.Effect<Message> | ((args: any) => Effect.Effect<Message>);
  },
) {
  const { execute } = config;
  return (args?: Readonly<Record<string, unknown>>) => ({
    name,
    ...(args === undefined ? {} : { args }),
    effect:
      typeof execute === "function"
        ? Effect.suspend(() => execute(args))
        : execute,
  });
}

export const mapMessage = <From, To>(
  task: Command<From>,
  f: (message: From) => To,
): Command<To> => ({ ...task, effect: Effect.map(task.effect, f) });

export const mapMessages = <From, To>(
  tasks: readonly Command<From>[],
  f: (message: From) => To,
) => tasks.map((task) => mapMessage(task, f));
