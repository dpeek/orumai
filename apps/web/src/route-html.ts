import { layerContentMarker } from "@orumai/ui";
import { Effect, Schema, Stream } from "effect";
import { Component, Mount, View } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import type { Html } from "foldkit/html";

type RouteNode = NonNullable<Html>;
const noFields = Object.freeze({});

const RouteNode = Schema.declare(
  (value): value is RouteNode =>
    typeof value === "object" && value !== null && "sel" in value,
);

const RouteBindings = Mount.make(
  "BindRouteElement",
  { args: { vnode: RouteNode } },
  (element: Element, { vnode }, changes) =>
    Effect.scoped(
      Effect.gen(function* () {
        let current = vnode;
        const listeners = new Set<string>();
        const handleEvent = (event: Event) => {
          const handlers = current.data?.on?.[event.type];
          if (typeof handlers === "function")
            handlers.call(current, event, current);
          else
            handlers?.forEach((handler) =>
              handler.call(current, event, current),
            );
        };
        const bind = (node: RouteNode) => {
          node.elm = element;
          const next = node.data?.on;
          for (const name of listeners) {
            if (next?.[name]) continue;
            element.removeEventListener(name, handleEvent);
            listeners.delete(name);
          }
          for (const name of Object.keys(next ?? {})) {
            if (listeners.has(name)) continue;
            element.addEventListener(name, handleEvent);
            listeners.add(name);
          }
        };

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            current.data?.hook?.destroy?.(current);
            const onUnmount:
              { dispatches: readonly (() => void)[] } | undefined =
              current.data?.foldkitOnUnmount;
            onUnmount?.dispatches.forEach((dispatch) => dispatch());
            for (const name of listeners)
              element.removeEventListener(name, handleEvent);
            current.data?.hook?.postdestroy?.(current);
          }),
        );
        bind(vnode);
        vnode.data?.hook?.insert?.(vnode);
        yield* Stream.runForEach(changes, ({ vnode: next }) =>
          Effect.sync(() => {
            if (next === current) return;
            const previous = current;
            current = next;
            bind(next);
            next.data?.hook?.postpatch?.(previous, next);
          }),
        );
        return Component.noop;
      }),
    ),
);

const attributes = (data: RouteNode["data"]) => {
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(data?.attrs ?? {})) {
    if (value !== false) attrs[name] = value === true ? "" : String(value);
  }
  const classes = Object.keys(data?.class ?? {}).filter(
    (name) => data?.class?.[name],
  );
  if (classes.length)
    attrs.class = [attrs.class, ...classes].filter(Boolean).join(" ");
  for (const [name, value] of Object.entries(data?.dataset ?? {})) {
    attrs[
      `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
    ] = value;
  }
  if (data?.style) {
    attrs.style = Object.entries(data.style)
      .filter(([, value]) => typeof value === "string")
      .map(
        ([name, value]) =>
          `${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`,
      )
      .join(";");
  }
  return attrs;
};

// The layer moves this container. Its contents keep their own Effect UI
// render target while the app tree retains a stationary parking element.
const layerContentId = (vnode: RouteNode) => {
  const id = vnode.data?.props?.id ?? vnode.data?.attrs?.id;
  return typeof id === "string" ? id : undefined;
};

const LayerContent = EffectHtml.component({
  name: "RouteLayerContent",
  props: Schema.Struct({ vnode: RouteNode }),
  model: Schema.Void,
  message: Schema.Never,
}).make({
  init: () => undefined,
  update: ($) => $.model,
  view: (h) =>
    h.div
      .attr("style", "display:contents")
      .children(routeChildren(h.props.vnode)),
});

const MountLayerContent = Mount.make(
  "MountRouteLayerContent",
  { beforeCommit: true, args: { vnode: RouteNode } },
  (parking: Element, { vnode }, changes) =>
    Effect.scoped(
      Effect.gen(function* () {
        const content = yield* Effect.acquireRelease(
          Effect.sync(() =>
            parking.appendChild(
              parking.ownerDocument.createElement(vnode.sel ?? "div"),
            ),
          ),
          (element) => Effect.sync(() => element.remove()),
        );
        let previous: Record<string, string> = {};
        const setAttributes = (next: RouteNode) => {
          const attrs = attributes(next.data);
          delete attrs[layerContentMarker];
          const id = layerContentId(next);
          if (id !== undefined) attrs.id = id;
          for (const name of Object.keys(previous)) {
            if (!Object.hasOwn(attrs, name)) content.removeAttribute(name);
          }
          for (const [name, value] of Object.entries(attrs)) {
            if (previous[name] !== value) content.setAttribute(name, value);
          }
          previous = attrs;
        };
        setAttributes(vnode);
        const root = yield* BrowserHost.mountEffect(
          LayerContent,
          { vnode },
          content,
          { head: false, key: content.id },
        );
        yield* Stream.runForEach(changes, ({ vnode }) =>
          Effect.sync(() => {
            setAttributes(vnode);
            root.setProps({ vnode });
          }),
        );
        return Component.noop;
      }),
    ),
);

const routeChildren = (vnode: RouteNode): readonly View.Node<never>[] => {
  const children = (vnode.children ?? []).flatMap((child) => {
    const node =
      typeof child === "string" ? View.text(child) : routeHtml(child);
    return node ? [node] : [];
  });
  if (vnode.text !== undefined) children.push(View.text(vnode.text));
  return children;
};

// Adapt existing route layouts to Effect UI nodes. Effect UI owns the DOM
// and element lifetimes, including the hosted Effect UI controls in these views.
export const routeHtml = (vnode: Html): View.Node<never> | null => {
  if (!vnode) return null;
  if (!vnode.sel) return View.text(vnode.text ?? "");
  const data = vnode.data;
  const attrs = attributes(data);
  if (Object.hasOwn(attrs, layerContentMarker))
    return {
      _tag: "Element",
      tag: "div",
      elementKey: layerContentId(vnode),
      attrs: { style: "display:contents" },
      props: noFields,
      handlers: noFields,
      eventOptions: noFields,
      refKey: undefined,
      mount: MountLayerContent({ vnode }),
      children: [],
    };

  return {
    _tag: "Element",
    tag: vnode.sel,
    elementKey: vnode.key === undefined ? undefined : String(vnode.key),
    attrs,
    props: data?.props ?? noFields,
    handlers: noFields,
    eventOptions: noFields,
    refKey: undefined,
    mount:
      data?.hook || data?.on || data?.foldkitOnUnmount
        ? RouteBindings({ vnode })
        : undefined,
    children: routeChildren(vnode),
  };
};
