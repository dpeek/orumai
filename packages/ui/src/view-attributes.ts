import { Effect, Schema, Stream } from "effect";
import { Component, Mount, type View } from "effect/ui";
import type { Html } from "effect/ui/html";

export type Attribute<Message = never> = (
  element: View.ElementBuilder<Message, any>,
) => View.ElementBuilder<Message, any>;
export type ChildAttribute = Attribute<any>;
export type Attributes<Message> =
  | readonly Attribute<Message>[]
  | Readonly<Record<string, string | undefined>>;

export const attribute =
  (
    name: string,
    value: string | number | boolean | null | undefined,
  ): Attribute<any> =>
  (element) =>
    element.attr(name, value == null ? undefined : String(value));

export const booleanAttribute =
  (name: string, value: boolean): Attribute<any> =>
  (element) =>
    element.attr(name, value ? "" : undefined);

export const attributeList = <Message>(
  attributes?: Attributes<Message>,
): readonly Attribute<Message>[] =>
  attributes === undefined
    ? []
    : Array.isArray(attributes)
      ? attributes
      : Object.entries(attributes).map(([name, value]) => attribute(name, value));

export const property =
  (name: string, value: unknown): Attribute<any> =>
  (element) =>
    element.prop(name, value);

export const key =
  (value: string): Attribute<any> =>
  (element) =>
    element.key(value);

export const listen =
  <Message>(
    event: string,
    handler: Message | ((payload: any) => Message | undefined),
    options?: View.EventOptions,
  ): Attribute<Message> =>
  (element) =>
    element.on(event, handler as View.Handler<Message, unknown>, options);

export const onMount =
  <Message>(mount: View.Mount<Message>): Attribute<Message> =>
  (element) =>
    element.onMount(mount);

export const applyAttributes = <Builder>(
  element: Builder,
  attributes: readonly Attribute<any>[],
): Builder =>
  attributes.reduce(
    (builder, apply) => apply(builder as View.ElementBuilder<any>) as Builder,
    element,
  );

const dispatchers = new WeakMap<object, (message: any) => void>();

export const withViewDispatch = <Message>(
  h: Html.H<Message>,
  send: (message: Message) => void,
) => {
  dispatchers.set(h, send);
  return h;
};

export const viewDispatch = <Message>(h: Html.H<Message>) => dispatchers.get(h);

const OnRemove = Mount.make(
  "OnViewRemoved",
  {
    args: {
      notify: Schema.declare(
        (value): value is () => void => typeof value === "function",
      ),
    },
  },
  (_, { notify }, changes) =>
    Effect.gen(function* () {
      let latest = notify;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => queueMicrotask(latest)),
      );
      yield* Stream.runForEach(changes, ({ notify }) =>
        Effect.sync(() => {
          latest = notify;
        }),
      );
      return Component.noop;
    }),
);

export const onRemove =
  <Message>(h: Html.H<Message>, message: Message): Attribute<Message> =>
  (element) => {
    const send = viewDispatch(h);
    return send
      ? element.onMount(OnRemove({ notify: () => send(message) }))
      : element;
  };
