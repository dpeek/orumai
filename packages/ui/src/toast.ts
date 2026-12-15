import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { ToastProvider, type ToastRequest } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { circleCheckIconPaths, circleXIconPaths } from "./icons.ts";
import { popupSurfaceClassName } from "./popup-surface.ts";
import { controls } from "./tokens.stylex.ts";
import {
  defaultToastLimit,
  ToastStackEntry,
  toastTimeout,
} from "./toast-entry.ts";

const gap = "0.75rem";
const swipe = "var(--toast-swipe-movement-x, 0px)";
const offset = `calc(-1 * (${gap} * var(--toast-index, 0) + var(--toast-offset-y, 0px)))`;
const motion = "@media (prefers-reduced-motion: no-preference)";
const contentGap = "0.625rem";
const titleLineHeight = "1.25rem";
const styles = stylex.create({
  viewport: {
    position: "fixed",
    inset: "auto",
    insetInlineEnd: "1rem",
    insetBlockEnd:
      "calc(1rem + env(safe-area-inset-bottom, 0px) + var(--bottom-nav-size, 0px))",
    inlineSize: "min(24rem, calc(100% - 2rem))",
    blockSize: "var(--toast-frontmost-height, 0px)",
    padding: 0,
    borderStyle: "none",
    borderRadius: controls.radius,
    margin: 0,
    backgroundColor: "transparent",
    color: controls.foreground,
    overflow: "visible",
    pointerEvents: "none",
  },
  card: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    boxSizing: "border-box",
    transformOrigin: "bottom center",
    zIndex: "calc(10 - var(--toast-index, 0))",
    pointerEvents: { default: "auto", ":is([data-ending-style])": "none" },
    height: {
      default: "var(--toast-frontmost-height, auto)",
      ":is([data-expanded], [data-ending-style])": "var(--toast-height, auto)",
    },
    transform: {
      default: `translate(${swipe}, calc(-1 * ${gap} * var(--toast-index, 0))) scale(calc(1 - 0.05 * var(--toast-index, 0)))`,
      ":is([data-expanded])": `translate(${swipe}, ${offset})`,
      ":is([data-starting-style], [data-ending-style])": `translate(${swipe}, 1rem)`,
      ':is([data-ending-style][data-swipe-direction="right"])':
        "translateX(calc(100% + 1rem))",
    },
    opacity: {
      default: 1,
      ":is([data-starting-style], [data-ending-style])": 0,
    },
    transitionProperty: "transform, opacity, height",
    transitionDuration: { [motion]: "180ms" },
    transitionTimingFunction: "ease-out",
    "::after": {
      content: "''",
      position: "absolute",
      insetBlockStart: "100%",
      insetInline: 0,
      blockSize: gap,
    },
  },
  content: {
    display: "flex",
    alignItems: "flex-start",
    gap: contentGap,
    padding: "0.875rem 1rem",
    userSelect: "none",
    visibility: { ":is([data-behind]):not([data-expanded])": "hidden" },
  },
  body: { flex: "1", minInlineSize: 0, overflowWrap: "anywhere" },
  title: { fontSize: "0.875rem", fontWeight: 600, lineHeight: titleLineHeight },
  description: {
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
  },
  titleAccessories: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    blockSize: titleLineHeight,
    gap: contentGap,
  },
  leadingAccessory: { marginInlineEnd: "0.125rem" },
  errorIcon: { color: controls.destructive },
  icon: { display: "block", flexShrink: 0 },
});

const Entries = Schema.Array(ToastStackEntry);
const equalEntries = Schema.toEquivalence(Entries);
const equalEntry = Schema.toEquivalence(ToastStackEntry);
const Sync = UiSchema.TaggedEnum({ Reconcile: {} });
const reconcile = Subscription.make(
  "ReconcileToastStack",
  Stream.make(Sync.Reconcile()),
);

// Only admitted entries reach the provider. Its timer does not exclude limited toasts.
const StackSource = EffectHtml.component({
  name: "OrumaiToastStackSource",
  props: Schema.Struct({ entries: Entries }),
  model: Entries,
  message: Sync,
}).make({
  init: () => [],
  subscriptions: ({ model, props }) =>
    equalEntries(model, props.entries) ? [] : [reconcile],
  update: {
    Reconcile: ($) => {
      const entries = $.props.entries;
      const ids = new Set(entries.map(({ id }) => id));
      const previous = new Map($.model.map((entry) => [entry.id, entry]));
      const requests: ToastRequest[] = [];
      for (const { id } of $.model) {
        if (!ids.has(id)) requests.push({ _tag: "RequestedClose", id });
      }
      for (const entry of entries) {
        const old = previous.get(entry.id);
        if (old && equalEntry(old, entry)) continue;
        const { id, title, description, variant } = entry;
        const important = variant === "Error" || variant === "Warning";
        requests.push({
          _tag: "RequestedAdd",
          toast: {
            id,
            title,
            description,
            type: variant,
            priority: important ? "high" : "low",
            timeout: toastTimeout(entry),
          },
        });
      }
      const [first, ...rest] = requests;
      const next = $.set(entries);
      return first === undefined
        ? next
        : rest.reduce(
            (step, request) => step.send(ToastProvider, request),
            next.send(ToastProvider, first),
          );
    },
  },
  view: (h) => h.span.attr("hidden", ""),
});

const Config = Schema.Struct({
  id: Schema.String,
  entries: Entries,
  limit: Schema.Number,
});
const Events = UiSchema.TaggedEnum({
  Dismissed: { id: Schema.String },
  Activated: { id: Schema.String },
});
const element = CustomElement.define({
  tag: "orumai-toast-stack",
  properties: { config: Config },
  events: {
    dismissed: Events.cases.Dismissed,
    activated: Events.cases.Activated,
  },
});

export const Stack = EffectHtml.component({
  name: "OrumaiToastStack",
  props: Schema.Struct(element.properties),
  model: Schema.Null,
  message: Events,
  events: Events,
}).make({
  init: () => null,
  update: {
    Dismissed: ($, event) => $.emit(event),
    Activated: ($, event) => $.emit(event),
  },
  view: (h) => {
    const { id, entries, limit } = h.props.config;
    const actions = new Map(
      entries.map(({ id, actionLabel }) => [id, actionLabel]),
    );
    const icon = (paths: readonly string[]) =>
      h.svg
        .class(stylex.props(styles.icon).className ?? "")
        .attrs({
          "aria-hidden": "true",
          width: "16",
          height: "16",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
        .children(...paths.map((path) => h.path.attr("d", path)));
    return ToastProvider(h, {
      key: id,
      props: { limit, swipeDirections: ["right"] },
      onEmit: { Dismissed: ({ id }) => Events.Dismissed({ id }) },
      view: (parts) =>
        h.div.children(
          StackSource(h, {
            props: { entries: limit > 0 ? entries.slice(-limit) : [] },
          }),
          parts
            .viewport(
              h.div
                .class(
                  stylex.props(styles.viewport, focusRingStyles.control)
                    .className ?? "",
                )
                .attrs({ id, "data-slot": "toast-stack" }),
            )
            .children(
              ...parts.toasts.map((toast) => {
                const actionLabel = actions.get(toast.id);
                const paths = {
                  Success: circleCheckIconPaths,
                  Error: circleXIconPaths,
                  Warning: ["m12 3 10 18H2Z", "M12 9v4m0 4h.01"],
                  Info: [
                    "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
                    "M12 11v6m0-10h.01",
                  ],
                }[toast.type ?? ""];
                return parts
                  .root({
                    toast,
                    element: h.div
                      .class(
                        `${popupSurfaceClassName} ${stylex.props(styles.card, focusRingStyles.inset).className ?? ""}`,
                      )
                      .attr("data-slot", "toast-card"),
                  })
                  .children(
                    parts
                      .content({
                        toast,
                        element: h.div.class(
                          stylex.props(styles.content).className ?? "",
                        ),
                      })
                      .children(
                        paths &&
                          h.span
                            .class(
                              stylex.props(
                                styles.titleAccessories,
                                styles.leadingAccessory,
                                toast.type === "Error" && styles.errorIcon,
                              ).className ?? "",
                            )
                            .children(icon(paths)),
                        h.div
                          .class(stylex.props(styles.body).className ?? "")
                          .children(
                            parts
                              .title({
                                toast,
                                element: h.div.class(
                                  stylex.props(styles.title).className ?? "",
                                ),
                              })
                              .children(toast.title),
                            toast.description &&
                              parts
                                .description({
                                  toast,
                                  element: h.div.class(
                                    stylex.props(styles.description)
                                      .className ?? "",
                                  ),
                                })
                                .children(toast.description),
                          ),
                        h.span
                          .class(
                            stylex.props(styles.titleAccessories).className ??
                              "",
                          )
                          .children(
                            actionLabel &&
                              parts
                                .action({
                                  toast,
                                  element: h.button
                                    .class(
                                      buttonClassName({
                                        variant: "ghost",
                                        size: "sm",
                                      }),
                                    )
                                    .attr("data-slot", "button")
                                    .on(
                                      "click",
                                      Events.Activated({ id: toast.id }),
                                    ),
                                })
                                .children(actionLabel),
                            parts
                              .close({
                                toast,
                                element: h.button
                                  .class(
                                    buttonClassName({
                                      variant: "ghost",
                                      size: "icon-xs",
                                    }),
                                  )
                                  .attrs({
                                    "aria-label": "Dismiss notification",
                                    "data-slot": "button",
                                  }),
                              })
                              .children(icon(["M6 6l12 12M6 18 18 6"])),
                          ),
                      ),
                  );
              }),
            ),
        ),
    });
  },
});

export const registerToastStack = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, Stack, {
    props: { config: { id: "", entries: [], limit: defaultToastLimit } },
  }).pipe(Layer.launch, Effect.runFork);
};

export const toastStack = <Message>(
  {
    id,
    entries,
    limit = defaultToastLimit,
    onDismiss,
    onAction,
  }: Readonly<{
    id: string;
    entries: readonly ToastStackEntry[];
    limit?: number;
    onDismiss: (id: string) => Message;
    onAction: (id: string) => Message;
  }>,
  h: HtmlBuilder<Message>,
) => {
  const view = element.withMessage(h);
  return view([
    h.Key(id),
    view.Config({ id, entries, limit }),
    view.OnDismissed(({ id }) => onDismiss(id)),
    view.OnActivated(({ id }) => onAction(id)),
  ]);
};
