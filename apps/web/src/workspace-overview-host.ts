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
import { Events, Props, WorkspaceOverview } from "./workspace-overview.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const slotId = "workspace-overview-slot";
const element = BrowserHtml.customElement({
  tag: "orumai-workspace-overview",
  properties: { config: Props },
  events: {
    invitationcountchanged: Events.cases.InvitationCountChanged,
    sessionexpired: Events.cases.SessionExpired,
  },
});

const mount = (
  container: HTMLElement,
  props: Props,
  onEmit: (event: typeof Events.Type) => void,
) => {
  const scope = Scope.makeUnsafe();
  const root = BrowserHost.mountEffect(WorkspaceOverview, props, container, {
    head: false,
    onEmit,
  }).pipe(Scope.provide(scope), Effect.runSync);
  return {
    root,
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};

class WorkspaceOverviewElement extends HTMLElement {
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
    const slot = config.visible
      ? this.ownerDocument.getElementById(slotId)
      : null;
    if (!slot) this.#content.remove();
    else if (this.#content.parentElement !== slot) slot.append(this.#content);
    if (this.#mount) {
      this.#mount.root.setProps(config);
      return;
    }

    // Keep the list and its pending writes with the account across Settings routes.
    this.#mount = mount(this.#content, config, (event) => {
      if (!this.isConnected) return;
      const name =
        event._tag === "SessionExpired"
          ? "sessionexpired"
          : "invitationcountchanged";
      this.dispatchEvent(new CustomEvent(name, { detail: event }));
    });
  }
}

export const register = () => {
  if (!customElements.get(element.tag))
    customElements.define(element.tag, WorkspaceOverviewElement);
};

export const host = <Message>(
  config: Props,
  generation: number,
  onInvitationCountChanged: (count: number) => Message,
  onSessionExpired: () => Message,
  h: HtmlBuilder<Message>,
) => {
  const view = element(h);
  return applyAttributes(view, [
    key(`workspace-overview-${generation}`),
    booleanAttribute("hidden", true),
    property("config", config),
    listen("invitationcountchanged", ({ count }) =>
      onInvitationCountChanged(count),
    ),
    listen("sessionexpired", () => onSessionExpired()),
  ]);
};
