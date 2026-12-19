import type { Effect } from "effect";

export type Task<Message> = {
  readonly name: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly effect: Effect.Effect<Message>;
};

export type ReturnWithOutMessage<Model, Message, OutMessage> = {
  readonly model: Model;
  readonly commands?: readonly Task<Message>[];
  readonly outMessage?: OutMessage | undefined;
};

export type Return<Model, Message> = ReturnWithOutMessage<
  Model,
  Message,
  never
>;

export type Step<Model, Message> = (model: Model) => Return<Model, Message>;
export type StepWithOutMessage<Model, Message, OutMessage> = (
  model: Model,
) => ReturnWithOutMessage<Model, Message, OutMessage>;
