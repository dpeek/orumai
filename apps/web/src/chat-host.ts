import { Effect, Exit, Scope } from "effect";
import { BrowserHost } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { Chat, Events, Props } from "./chat.ts";

export const slotId = "chat-route-slot";

const element = CustomElement.define({
  tag: "orumai-chat",
  properties: { config: Props },
  events: { outcome: Events },
});

const mount = (
  container: HTMLElement,
  props: Props,
  onEmit: (event: typeof Events.Type) => void,
) => {
  const scope = Scope.makeUnsafe();
  const root = BrowserHost.mountEffect(Chat, props, container, {
    head: false,
    onEmit,
  }).pipe(Scope.provide(scope), Effect.runSync);
  return {
    root,
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};

class ChatElement extends HTMLElement {
  #config: Props | undefined;
  #content = this.ownerDocument.createElement("div");
  #mount: ReturnType<typeof mount> | undefined;

  set config(config: Props) {
    this.#config = config;
    queueMicrotask(() => this.#sync());
  }

  connectedCallback() {
    this.#content.className = "chat-shell-slot";
    queueMicrotask(() => this.#sync());
  }

  disconnectedCallback() {
    this.#content.remove();
    this.#mount?.dispose();
    this.#mount = undefined;
  }

  #sync() {
    const config = this.#config;
    if (!config || !this.isConnected) return;
    const slot = config.route
      ? this.ownerDocument.getElementById(slotId)
      : null;
    if (!slot) this.#content.remove();
    else if (this.#content.parentElement !== slot) slot.append(this.#content);

    // Keep drafts and pending sends with this signed-in account.
    if (this.#mount) this.#mount.root.setProps(config);
    else if (slot)
      this.#mount = mount(this.#content, config, (event) => {
        if (this.isConnected)
          this.dispatchEvent(new CustomEvent("outcome", { detail: event }));
      });
  }
}

export const register = () => {
  if (!customElements.get(element.tag))
    customElements.define(element.tag, ChatElement);
};

export const host = <Message>(
  config: Props,
  generation: number,
  onOutcome: (event: typeof Events.Type) => Message,
  h: HtmlBuilder<Message>,
) => {
  const view = element.withMessage(h);
  return view([
    h.Key(`chat-${generation}`),
    h.Hidden(true),
    view.Config(config),
    view.OnOutcome(onOutcome),
  ]);
};
