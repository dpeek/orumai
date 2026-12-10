import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema, Stream } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import {
  Positioning,
  Tooltip as EffectTooltip,
  TooltipProvider,
} from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { kbdGroupClassName, tooltipKbdClassName } from "./kbd.ts";
import { unreadBadgeClassName, unreadBadgeText } from "./navigation.ts";
import { spinnerIconClassName, spinnerIconPath } from "./spinner.ts";
import { controls } from "./tokens.stylex.ts";

const fadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const styles = stylex.create({
  root: { display: "inline-flex", position: "relative" },
  group: { display: "inline-flex", gap: "0.5rem" },
  panel: {
    display: "flex",
    alignItems: "center",
    gap: "0.375rem",
    borderRadius: controls.radius,
    position: "relative",
    paddingBlock: "0.25rem",
    paddingInline: "0.5625rem",
    backgroundColor: controls.foreground,
    color: controls.surface,
    fontSize: "0.8125rem",
    lineHeight: "1.25rem",
    inlineSize: "max-content",
    maxInlineSize: "min(20rem, calc(100vw - 4rem))",
    overflowWrap: "anywhere",
    textAlign: "start",
    boxShadow: "0 2px 6px rgb(0 0 0 / 18%)",
    animationName: {
      "@media (prefers-reduced-motion: no-preference)": {
        ":is([data-open]):not([data-instant])": fadeIn,
      },
    },
    animationDuration: "100ms",
    animationTimingFunction: "ease-out",
  },
  shortcutPanel: { paddingInlineEnd: "0.3125rem" },
  arrow: {
    width: 8,
    height: 8,
    backgroundColor: controls.foreground,
    borderBottomRightRadius: 2,
    transform: {
      default: "rotate(45deg)",
      ':is([data-side="bottom"])': "rotate(-135deg)",
      ':is([data-side="left"], [data-side="inline-start"]:dir(ltr), [data-side="inline-end"]:dir(rtl))':
        "rotate(-45deg)",
      ':is([data-side="right"], [data-side="inline-end"]:dir(ltr), [data-side="inline-start"]:dir(rtl))':
        "rotate(135deg)",
    },
    pointerEvents: "none",
    bottom: { ':is([data-side="top"])': -4 },
    top: { ':is([data-side="bottom"])': -4 },
    right: { ':is([data-side="left"])': -4 },
    left: { ':is([data-side="right"])': -4 },
    insetInlineEnd: { ':is([data-side="inline-start"])': -4 },
    insetInlineStart: { ':is([data-side="inline-end"])': -4 },
  },
  positioner: {
    borderStyle: "none",
    padding: 0,
    backgroundColor: "transparent",
    overflow: "visible",
  },
});

const Trigger = Schema.TaggedUnion({
  Link: {
    href: Schema.String,
    className: Schema.optionalKey(Schema.String),
    current: Schema.optionalKey(Schema.Boolean),
    unreadCount: Schema.optionalKey(Schema.Number),
  },
  Button: {
    className: Schema.optionalKey(Schema.String),
    type: Schema.optionalKey(Schema.Literals(["button", "submit"])),
    disabled: Schema.optionalKey(Schema.Boolean),
    dialogId: Schema.optionalKey(Schema.String),
    dataAttributes: Schema.optionalKey(
      Schema.Record(
        Schema.TemplateLiteral(["data-", Schema.String]),
        Schema.String,
      ),
    ),
    activates: Schema.optionalKey(Schema.Boolean),
  },
});

const Events = UiSchema.TaggedEnum({ Activated: {} });
const TooltipMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Activated: {},
});

// The kit handles click dismissal and the native button click also activates the caller.
const WatchButtonActivation = Mount.makeStream(
  "WatchTooltipButtonActivation",
  {},
  (button: HTMLButtonElement) =>
    Stream.fromEventListener<MouseEvent>(button, "click").pipe(
      Stream.as(TooltipMessage.Activated()),
    ),
);

const TooltipProps = Schema.Struct({
  label: Schema.String,
  ariaLabel: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  iconPaths: Schema.Array(Schema.String),
  iconSize: Schema.optionalKey(Schema.Number),
  spinning: Schema.optionalKey(Schema.Boolean),
  side: Schema.optionalKey(Positioning.Side),
  align: Schema.optionalKey(Positioning.Align),
  disabled: Schema.optionalKey(Schema.Boolean),
  shortcut: Schema.optionalKey(
    Schema.Struct({
      keys: Schema.String,
      keycaps: Schema.NonEmptyArray(Schema.String),
    }),
  ),
  trigger: Trigger,
});
type TooltipProps = typeof TooltipProps.Type;

const tooltipElement = CustomElement.define({
  tag: "orumai-tooltip",
  properties: { tooltip: TooltipProps },
  events: { activated: Events.cases.Activated },
});

const IconTooltip = EffectHtml.component({
  name: "OrumaiIconTooltip",
  props: Schema.Struct({
    ...tooltipElement.properties,
    closeDelay: Schema.optionalKey(Schema.Number),
    rootClassName: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Boolean,
  message: TooltipMessage,
  events: Events,
}).make({
  init: () => false,
  onPropsChange: (props, previous) =>
    props.tooltip.disabled && !previous.tooltip.disabled
      ? TooltipMessage.Closed()
      : undefined,
  update: {
    Opened: ({ props }) => !props.tooltip.disabled,
    Closed: () => false,
    Activated: ($) => $.emit(Events.Activated()),
  },
  view: (h, open) => {
    const { tooltip, closeDelay, rootClassName } = h.props;
    const {
      label,
      ariaLabel,
      description,
      iconPaths,
      shortcut,
      side,
      align,
      trigger,
    } = tooltip;
    const iconSize = String(tooltip.iconSize ?? 16);
    const icon = h.svg
      .class(tooltip.spinning ? spinnerIconClassName : "")
      .attrs({
        viewBox: "0 0 24 24",
        width: iconSize,
        height: iconSize,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": trigger._tag === "Link" ? "1.75" : "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      })
      .children(
        ...(tooltip.spinning ? [spinnerIconPath] : iconPaths).map((path) =>
          h.path.attr("d", path),
        ),
      );
    const triggerClassName =
      trigger.className ??
      buttonClassName({
        variant: "ghost",
        size: "icon-sm",
      });
    const root = h.div.class(
      rootClassName ?? stylex.props(styles.root).className ?? "",
    );
    const describesTrigger =
      description !== undefined || shortcut !== undefined;
    return EffectTooltip(h, {
      props: {
        open,
        disabled: tooltip.disabled,
        side: side ?? "right",
        align,
        sideOffset: 8,
        delay: 500,
        closeDelay,
        describesTrigger,
      },
      onEmit: {
        RequestedOpen: () => TooltipMessage.Opened(),
        RequestedClose: () => TooltipMessage.Closed(),
      },
      view: (parts) =>
        root.children(
          trigger._tag === "Link"
            ? parts
                .trigger(
                  h.a
                    .class(triggerClassName)
                    .attr("href", trigger.href)
                    .attr("aria-label", ariaLabel ?? label)
                    .attr("aria-current", trigger.current ? "page" : undefined),
                )
                .children(
                  icon,
                  trigger.unreadCount
                    ? h.span
                        .class(unreadBadgeClassName)
                        .attrs({
                          "data-slot": "navigation-badge",
                          "aria-hidden": "true",
                        })
                        .children(unreadBadgeText(trigger.unreadCount))
                    : null,
                )
            : parts
                .trigger(
                  (trigger.activates && !trigger.disabled
                    ? h.button.onMount(WatchButtonActivation())
                    : h.button
                  )
                    .class(triggerClassName)
                    .attrs({
                      ...trigger.dataAttributes,
                      type: trigger.disabled
                        ? "button"
                        : (trigger.type ?? "button"),
                      "data-slot": "button",
                      "aria-label": ariaLabel ?? label,
                      "aria-disabled": trigger.disabled ? "true" : undefined,
                      "aria-controls": trigger.dialogId,
                      "aria-haspopup": trigger.dialogId ? "dialog" : undefined,
                      "aria-keyshortcuts": shortcut?.keys,
                    }),
                )
                .children(icon),
          parts
            .positioner(
              h.div
                .class(stylex.props(styles.positioner).className ?? "")
                .attr("data-slot", "tooltip-positioner"),
            )
            .children(
              parts
                .popup(
                  h.div
                    .class(
                      stylex.props(
                        styles.panel,
                        shortcut !== undefined && styles.shortcutPanel,
                      ).className ?? "",
                    )
                    .attr("data-slot", "tooltip-content")
                    .attr("aria-hidden", describesTrigger ? undefined : "true"),
                )
                .children(
                  parts.arrow(
                    h.div
                      .class(stylex.props(styles.arrow).className ?? "")
                      .attr("data-slot", "tooltip-arrow"),
                  ),
                  h.span.children(
                    h.span
                      .attr("aria-hidden", "true")
                      .children(label, description ? " · " : ""),
                    description ?? "",
                  ),
                  shortcut
                    ? h.span
                        .class(kbdGroupClassName)
                        .attrs({
                          role: "group",
                          "aria-label": shortcut.keys,
                          "data-slot": "kbd-group",
                        })
                        .children(
                          ...shortcut.keycaps.map((key) =>
                            h.kbd
                              .class(tooltipKbdClassName(key))
                              .attr("data-slot", "kbd")
                              .children(key),
                          ),
                        )
                    : null,
                ),
            ),
        ),
    });
  },
});

const GroupItem = Schema.Struct({
  id: Schema.String,
  rootClassName: Schema.optionalKey(Schema.String),
  ...TooltipProps.fields,
});
export type GroupItem = typeof GroupItem.Type;
const GroupEvents = UiSchema.TaggedEnum({ Activated: { id: Schema.String } });
const groupElement = CustomElement.define({
  tag: "orumai-tooltip-group",
  properties: { items: Schema.Array(GroupItem) },
  events: { activated: GroupEvents.cases.Activated },
});

const AnimateTooltipHandoff = Mount.make(
  "AnimateTooltipHandoff",
  {},
  (group: HTMLDivElement) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
        const positionerSelector = '[data-slot="tooltip-positioner"]';
        const popupSelector = '[data-slot="tooltip-content"]';
        let animation: Animation | undefined;
        let pending: HTMLElement | null = null;
        let observer: MutationObserver | undefined;
        let lastClosed: DOMRectReadOnly | undefined;
        let forgetClosed = 0;
        const clearPending = () => {
          observer?.disconnect();
          pending = null;
        };

        group.addEventListener(
          "beforetoggle",
          ({ target, newState }) => {
            if (
              !(target instanceof HTMLElement) ||
              !target.matches(positionerSelector)
            )
              return;
            if (newState !== "open") {
              if (pending === target) clearPending();
              lastClosed = target
                .querySelector(popupSelector)
                ?.getBoundingClientRect();
              cancelAnimationFrame(forgetClosed);
              forgetClosed = requestAnimationFrame(() => {
                lastClosed = undefined;
              });
              return;
            }
            clearPending();
            const previous = group.querySelector(
              `${positionerSelector}:popover-open ${popupSelector}`,
            );
            // The provider can close the old popover before opening the next in the same frame.
            const from = previous?.getBoundingClientRect() ?? lastClosed;
            lastClosed = undefined;
            animation?.cancel();
            const popup = target.querySelector<HTMLElement>(popupSelector);
            if (!from?.width || !popup || reducedMotion.matches) return;

            // Capture the visible popup before the provider closes it, then wait for the next anchor coordinates.
            pending = target;
            const move = () => {
              if (
                pending !== target ||
                !target.style.left ||
                !target.matches(":popover-open")
              )
                return;
              clearPending();
              const to = popup.getBoundingClientRect();
              const x = from.x + from.width / 2 - to.x - to.width / 2;
              const y = from.y - to.y;
              if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
              animation = popup.animate(
                [
                  { transform: `translate(${x}px, ${y}px)` },
                  { transform: "none" },
                ],
                { duration: 150, easing: "ease-out" },
              );
            };
            observer = new MutationObserver(move);
            observer.observe(target, {
              attributes: true,
              attributeFilter: ["style"],
            });
            queueMicrotask(move);
          },
          { capture: true, signal: controller.signal },
        );
        return () => {
          controller.abort();
          cancelAnimationFrame(forgetClosed);
          clearPending();
          animation?.cancel();
        };
      }),
      (cleanup) => Effect.sync(cleanup),
    ).pipe(Effect.as(Component.noop)),
);

const IconTooltipGroup = EffectHtml.component({
  name: "OrumaiIconTooltipGroup",
  props: Schema.Struct(groupElement.properties),
  model: Schema.Void,
  message: GroupEvents,
  events: GroupEvents,
}).make({
  init: () => undefined,
  update: { Activated: ($, event) => $.emit(event) },
  view: (h) =>
    TooltipProvider(h, {
      props: {},
      view: () =>
        h.div
          .class(stylex.props(styles.group).className ?? "")
          .attr("data-slot", "tooltip-group")
          .onMount(AnimateTooltipHandoff())
          .children(
            ...h.props.items.map(({ id, rootClassName, ...tooltip }) =>
              IconTooltip(h, {
                key: id,
                props: { tooltip, rootClassName, closeDelay: 150 },
                onEmit: { Activated: () => GroupEvents.Activated({ id }) },
              }),
            ),
          ),
    }),
});

export const register = () => {
  if (!customElements.get(tooltipElement.tag)) {
    BrowserHost.defineElement(tooltipElement.tag, IconTooltip, {
      props: {
        tooltip: { label: "", iconPaths: [], trigger: { _tag: "Button" } },
      },
    }).pipe(Layer.launch, Effect.runFork);
  }
  if (!customElements.get(groupElement.tag)) {
    BrowserHost.defineElement(groupElement.tag, IconTooltipGroup, {
      props: { items: [] },
    }).pipe(Layer.launch, Effect.runFork);
  }
};

export const iconTooltip = <Message>(
  props: TooltipProps,
  h: HtmlBuilder<Message>,
): Html => {
  const element = tooltipElement.withMessage(h);
  return element([element.Tooltip(props)]);
};

export const iconTooltipGroup = <Message>(
  props: {
    items: readonly GroupItem[];
    onActivate: (id: string) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const element = groupElement.withMessage(h);
  return element([
    element.Items(props.items),
    element.OnActivated(({ id }) => props.onActivate(id)),
  ]);
};
