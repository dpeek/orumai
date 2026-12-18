import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { signInForm } from "./sign-in-form.ts";

const State = Schema.Struct({
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
const initial = { pending: false, error: null };
const Message = UiSchema.TaggedEnum({ Submitted: {} });

const SignIn = Html.component({
  name: "BrowserSignIn",
  props: Schema.Struct({ state: State }),
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: { Submitted: ($, message) => $.emit(message) },
  view: (h) => signInForm(h, h.props.state, Message.Submitted()),
});

const element = CustomElement.define({
  tag: "orumai-sign-in",
  properties: { state: State },
  events: { submitted: Message },
});

export const registerBrowserSignIn = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, SignIn, {
    props: { state: initial },
  }).pipe(Layer.launch, Effect.runFork);
};

export const browserSignIn = <Message>(
  { pending, error }: typeof State.Type,
  onSubmit: Message,
  h: HtmlBuilder<Message>,
) => {
  const view = element.withMessage(h);
  return view([
    view.State({ pending, error }),
    view.OnSubmitted(() => onSubmit),
  ]);
};
