import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Drawer } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { Message as DialogMessage, type Model } from "./dialog-state.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { layerContentAttribute, PlaceLayerContent } from "./layer-content.ts";
import { controls } from "./tokens.stylex.ts";

const motion = "@media (prefers-reduced-motion: no-preference)";
const styles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgb(0 0 0 / 60%)",
    opacity: {
      default: "calc(1 - var(--drawer-swipe-progress, 0))",
      [motion]: { ":is([data-starting-style], [data-ending-style])": 0 },
    },
    transitionProperty: "opacity",
    transitionDuration: { [motion]: "180ms" },
    transitionTimingFunction: "ease-out",
  },
  viewport: {
    position: "fixed",
    inset: 0,
    display: "grid",
    justifyItems: "left",
  },
  panel: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    gap: "1rem",
    inlineSize: "min(19rem, calc(100% - 3rem))",
    blockSize: "100%",
    overflow: "auto",
    overscrollBehavior: "contain",
    paddingBlockStart: "max(1rem, env(safe-area-inset-top))",
    paddingBlockEnd: "max(1rem, env(safe-area-inset-bottom))",
    paddingInline: "1rem",
    borderInlineEnd: `1px solid ${controls.border}`,
    backgroundColor: controls.surface,
    color: controls.foreground,
    boxShadow: "0 10px 24px rgb(0 0 0 / 20%)",
    transform: {
      default: "translateX(var(--drawer-swipe-movement-x, 0px))",
      [motion]: {
        ":is([data-starting-style], [data-ending-style])": "translateX(-100%)",
      },
    },
    transitionProperty: "transform",
    transitionDuration: { [motion]: "180ms" },
    transitionTimingFunction: "ease-out",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  title: {
    minInlineSize: 0,
    margin: 0,
    marginInlineEnd: "auto",
    overflowWrap: "anywhere",
    fontSize: "1.125rem",
    fontWeight: 600,
  },
  closeIcon: { inlineSize: "1.125rem", blockSize: "1.125rem" },
});

const Config = Schema.Struct({
  contentInSlots: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  title: Schema.String,
  triggerId: Schema.String,
  open: Schema.Boolean,
  hasHeaderActions: Schema.Boolean,
});
const Events = UiSchema.TaggedEnum({ Dismissed: {}, Closed: {} });
const element = CustomElement.define({
  tag: "orumai-navigation-drawer",
  properties: { config: Config },
  events: {
    dismissed: Events.cases.Dismissed,
    closed: Events.cases.Closed,
  },
});

const bodyId = (id: string) => `${id}-drawer-body`;
const actionsId = (id: string) => `${id}-drawer-actions`;

export const NavigationDrawer = EffectHtml.component({
  name: "OrumaiNavigationDrawer",
  props: Schema.Struct(element.properties),
  slots: ["content", "headerActions"],
  model: Schema.Void,
  message: Events,
  events: Events,
}).make({
  init: () => undefined,
  update: {
    Dismissed: ($, event) => $.emit(event),
    Closed: ($, event) => $.emit(event),
  },
  view: (h) => {
    const { id, title, triggerId, open, hasHeaderActions, contentInSlots } =
      h.props.config;
    return Drawer(h, {
      key: id,
      props: { id, open, triggerId, swipeDirection: "left" },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Events.Dismissed(),
        Settled: ({ open }) => (open ? undefined : Events.Closed()),
        Snapped: () => undefined,
      },
      view: (parts) =>
        parts.portal(h.div)?.children(
          parts.backdrop(
            h.div.class(stylex.props(styles.backdrop).className ?? ""),
          ),
          parts
            .viewport(
              h.div.class(stylex.props(styles.viewport).className ?? ""),
            )
            .children(
              parts
                .popup(
                  h.div
                    .class(
                      stylex.props(styles.panel, focusRingStyles.inset)
                        .className ?? "",
                    )
                    .attr("data-slot", "navigation-drawer"),
                )
                .children(
                  h.header
                    .class(stylex.props(styles.header).className ?? "")
                    .children(
                      parts
                        .title(
                          h.h2.class(
                            stylex.props(styles.title).className ?? "",
                          ),
                        )
                        .children(title),
                      contentInSlots
                        ? h.slots.headerActions
                        : hasHeaderActions
                          ? h.div.onMount(
                              PlaceLayerContent({ id: actionsId(id) }),
                            )
                          : undefined,
                      parts
                        .close(
                          parts.initialFocus(
                            h.button
                              .class(
                                buttonClassName({
                                  variant: "ghost",
                                  size: "icon-sm",
                                }),
                              )
                              .attrs({
                                "aria-label": "Close menu",
                                "data-slot": "drawer-close",
                              }),
                          ),
                        )
                        .children(
                          h.svg
                            .class(
                              stylex.props(styles.closeIcon).className ?? "",
                            )
                            .attrs({
                              "aria-hidden": "true",
                              viewBox: "0 0 24 24",
                              fill: "none",
                              stroke: "currentColor",
                              "stroke-width": "2",
                              "stroke-linecap": "round",
                            })
                            .children(h.path.attr("d", "M6 6l12 12M6 18L18 6")),
                        ),
                    ),
                  parts
                    .content(h.div)
                    .children(
                      contentInSlots
                        ? h.slots.content
                        : h.div.onMount(PlaceLayerContent({ id: bodyId(id) })),
                    ),
                ),
            ),
        ) ?? h.div,
    });
  },
});

export const registerNavigationDrawer = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, NavigationDrawer, {
    props: {
      config: {
        id: "",
        title: "",
        triggerId: "",
        open: false,
        hasHeaderActions: false,
      },
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const navigationDrawer = <ParentMessage>(
  {
    model: { id, isOpen },
    triggerId,
    title,
    content,
    headerActions,
    toParentMessage,
  }: {
    model: typeof Model.Type;
    triggerId: string;
    title: string;
    content: Html;
    headerActions?: ReadonlyArray<Html>;
    toParentMessage: (message: typeof DialogMessage.Type) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const view = element.withMessage(h);
  return h.div(
    [
      h.Key(id),
      ...(isOpen
        ? [h.OnUnmount(toParentMessage(DialogMessage.Unmounted()))]
        : []),
    ],
    [
      h.div(
        [h.Hidden(true)],
        [
          h.div([layerContentAttribute(h), h.Id(bodyId(id))], [content]),
          ...(headerActions?.length
            ? [
                h.div(
                  [layerContentAttribute(h), h.Id(actionsId(id))],
                  [...headerActions],
                ),
              ]
            : []),
        ],
      ),
      view([
        view.Config({
          id,
          triggerId,
          title,
          open: isOpen,
          hasHeaderActions: (headerActions?.length ?? 0) > 0,
        }),
        view.OnDismissed(() => toParentMessage(DialogMessage.RequestedClose())),
        view.OnClosed(() =>
          toParentMessage(DialogMessage.CompletedCloseDialog()),
        ),
      ]),
    ],
  );
};
