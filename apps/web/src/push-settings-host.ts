import { Effect, Layer, Schema } from "effect";
import { BrowserHost } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { PushSettings } from "./push-settings.ts";

const element = CustomElement.define({
  tag: "orumai-push-settings",
  properties: { isOwner: Schema.Boolean },
  events: {},
});

export const registerPushSettings = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, PushSettings, {
    props: { isOwner: false },
  }).pipe(Layer.launch, Effect.runFork);
};

export const pushSettings = <Message>(
  isOwner: boolean,
  h: HtmlBuilder<Message>,
) => {
  const view = element.withMessage(h);
  return view([view.IsOwner(isOwner)]);
};
