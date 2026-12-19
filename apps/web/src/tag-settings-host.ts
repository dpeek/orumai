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
import { Events, hasDraft, Props, TagSettings } from "./tag-settings.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const slotId = "tag-settings-slot";
const element = BrowserHtml.customElement({
  tag: "orumai-tag-settings",
  properties: { config: Props },
  events: { sessionexpired: Events.cases.SessionExpired },
});

const mount = (
  container: HTMLElement,
  props: Props,
  onSessionExpired: (event: typeof Events.Type) => void,
) => {
  const scope = Scope.makeUnsafe();
  const root = BrowserHost.mountEffect(TagSettings, props, container, {
    head: false,
    onEmit: onSessionExpired,
  }).pipe(Scope.provide(scope), Effect.runSync);
  return {
    root,
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};

class TagSettingsElement extends HTMLElement {
  #config: Props | undefined;
  #content = this.ownerDocument.createElement("div");
  #mount: ReturnType<typeof mount> | undefined;

  set config(config: Props) {
    this.#config = config;
    queueMicrotask(() => this.#sync());
  }

  get hasDraft() {
    return hasDraft(this.#mount?.root.model());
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
    if (!config.visible) {
      this.#mount?.root.setProps(config);
      this.#content.remove();
      return;
    }
    const slot = this.ownerDocument.getElementById(slotId);
    if (!slot) return;
    if (this.#content.parentElement !== slot) slot.append(this.#content);
    if (this.#mount) {
      this.#mount.root.setProps(config);
      return;
    }

    // Keep the root with the account so a write can finish after navigation.
    this.#mount = mount(this.#content, config, (event) => {
      if (this.isConnected)
        this.dispatchEvent(
          new CustomEvent("sessionexpired", { detail: event }),
        );
    });
  }
}

export const register = () => {
  if (!customElements.get(element.tag))
    customElements.define(element.tag, TagSettingsElement);
};

export const hasUnsavedChanges = () =>
  document.querySelector<TagSettingsElement>(element.tag)?.hasDraft ?? false;

export const host = <Message>(
  config: Props,
  generation: number,
  onSessionExpired: () => Message,
  h: HtmlBuilder<Message>,
) => {
  const view = element(h);
  return applyAttributes(view, [
    key(`tag-settings-${generation}`),
    booleanAttribute("hidden", true),
    property("config", config),
    listen("sessionexpired", () => onSessionExpired()),
  ]);
};
