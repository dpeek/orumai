import { Html as BrowserHtml } from "effect/ui/html";
import {
  key,
  booleanAttribute,
  property,
  listen,
  applyAttributes,
} from "@orumai/ui/view-attributes";
import { Effect, Exit, Scope } from "effect";
import { BrowserHost } from "effect/ui/html";
import { Events, Props, WorkspaceSettings } from "./workspace-settings.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const slotId = "workspace-settings-slot";
const element = BrowserHtml.customElement({
  tag: "orumai-workspace-settings",
  properties: { config: Props },
  events: { changed: Events },
});

type Event = typeof Events.Type;

const mount = (
  container: HTMLElement,
  props: Props,
  onEmit: (event: Event) => void,
) => {
  const scope = Scope.makeUnsafe();
  const root = BrowserHost.mountEffect(WorkspaceSettings, props, container, {
    head: false,
    onEmit,
  }).pipe(Scope.provide(scope), Effect.runSync);
  return {
    root,
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};

class WorkspaceSettingsElement extends HTMLElement {
  #config: Props | undefined;
  #content = this.ownerDocument.createElement("div");
  #mount: ReturnType<typeof mount> | undefined;

  set config(config: Props) {
    this.#config = config;
    queueMicrotask(() => this.#sync());
  }

  connectedCallback() {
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
    const slot = config.workspaceId
      ? this.ownerDocument.getElementById(slotId)
      : null;
    if (!slot) this.#content.remove();
    else if (this.#content.parentElement !== slot) slot.append(this.#content);
    if (this.#mount) {
      this.#mount.root.setProps(config);
      return;
    }
    if (!slot) return;

    // The account owns the root so name saves can finish after navigation.
    this.#mount = mount(this.#content, config, (event) => {
      if (this.isConnected)
        this.dispatchEvent(new CustomEvent("changed", { detail: event }));
    });
  }
}

export const register = () => {
  if (!customElements.get(element.tag))
    customElements.define(element.tag, WorkspaceSettingsElement);
};

export const host = <Message>(
  config: Props,
  generation: number,
  onChanged: (event: Event) => Message,
  h: HtmlBuilder<Message>,
) => {
  const view = element(h);
  return applyAttributes(view, [
    key(`workspace-settings-${generation}`),
    booleanAttribute("hidden", true),
    property("config", config),
    listen("changed", onChanged),
  ]);
};
