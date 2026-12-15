import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { ComponentGallery } from "./component-gallery.ts";

const element = CustomElement.define({
  tag: "orumai-component-gallery",
  properties: {},
  events: {},
});

export const registerComponentGallery = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, ComponentGallery, {
    props: {},
  }).pipe(Layer.launch, Effect.runFork);
};

export const componentGallery = <Message>(h: HtmlBuilder<Message>) =>
  element.withMessage(h)([]);
