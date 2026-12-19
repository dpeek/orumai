import { Component } from "effect/ui";
import type { View } from "effect/ui";
import {
  type Attribute,
  applyAttributes,
  attribute,
  booleanAttribute,
  listen,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import { Effect, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html as EffectHtml } from "effect/ui/html";
import { Popover as EffectPopover } from "effect/ui/kit";
import { buttonClassName, effectButton } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { effectOutlineIcon, outlineIcon } from "./icons.ts";
import { sidebarClassNames, sidebarItemClassName } from "./navigation.ts";
import { buttonId, Message, Model, panelId } from "./popover-state.ts";
import {
  popupEntranceClassName,
  popupSurfaceClassName,
} from "./popup-surface.ts";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = EffectHtml.H<Message>;

export {
  buttonId,
  init,
  Message,
  Model,
  panelId,
  update,
} from "./popover-state.ts";

const styles = stylex.create({
  root: { display: "inline-flex" },
  button: {
    backgroundColor: { ":is([data-open], [data-popup-open])": controls.hover },
  },
  backdrop: { position: "fixed", inset: 0 },
  inlineBackdrop: { zIndex: 49 },
  inlinePositioner: { zIndex: 50 },
  content: { display: "contents" },
  panel: {
    maxInlineSize: "calc(100vw - 1rem)",
    maxBlockSize: "min(30rem, calc(100dvh - 2rem))",
    overflowY: "auto",
    padding: "0.75rem",
  },
  compactPanel: {
    minInlineSize: "10rem",
    maxBlockSize: "min(30rem, var(--available-height, calc(100dvh - 2rem)))",
    padding: "0.25rem",
  },
  navigationTriggerLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.25rem",
    color: controls.foreground,
    fontSize: "1rem",
  },
});

export const popoverClassNames = {
  root: stylex.props(styles.root).className ?? "",
  trigger: stylex.props(styles.button).className ?? "",
};

const Placement = Schema.Literals(["bottom-start", "bottom-end", "top-end"]);

const PanelEvents = UiSchema.TaggedEnum({
  CloseRequested: { focusLeft: Schema.Boolean },
});

const PanelProps = Schema.Struct({
  panelId: Schema.String,
  anchorId: Schema.String,
  label: Schema.String,
  labelledBy: Schema.String,
  open: Schema.Boolean,
  placement: Placement,
  topLayer: Schema.Boolean,
  backdrop: Schema.Boolean,
  panelClassName: Schema.String,
  compact: Schema.Boolean,
  focusSelector: Schema.String,
  focusPanel: Schema.Boolean,
  sideOffset: Schema.Number,
});

const FocusContent = Mount.makeStream(
  "FocusPopoverContent",
  { beforeCommit: true, args: { selector: Schema.String } },
  (panel: HTMLDivElement, _, changes) =>
    changes.pipe(
      Stream.mapEffect(({ selector }) =>
        Effect.sync(() => {
          if (selector)
            panel
              .querySelector<HTMLElement>(selector)
              ?.focus({ preventScroll: true });
          return Component.noop;
        }),
      ),
    ),
);

export const Panel = EffectHtml.component({
  name: "OrumaiPopoverPanel",
  props: PanelProps,
  slots: ["content"],
  model: Schema.Void,
  message: PanelEvents,
  events: PanelEvents,
}).make({
  init: () => undefined,
  update: { CloseRequested: ($, event) => $.emit(event) },
  view: (h) => {
    const props = h.props;
    return EffectPopover(h, {
      props: {
        id: props.panelId,
        triggerId: props.anchorId,
        open: props.open,
        keepMounted: true,
        side: props.placement === "top-end" ? "top" : "bottom",
        align: props.placement === "bottom-start" ? "start" : "end",
        sideOffset: props.sideOffset,
        topLayer: props.topLayer,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) =>
          PanelEvents.CloseRequested({ focusLeft: reason === "focus-out" }),
        Settled: () => undefined,
      },
      view: (parts) =>
        parts.portal(h.div)?.children(
          props.backdrop
            ? parts.backdrop(
                h.div.class(
                  stylex.props(
                    styles.backdrop,
                    !props.topLayer && styles.inlineBackdrop,
                  ).className ?? "",
                ),
              )
            : undefined,
          parts
            .positioner(
              h.div.class(
                stylex.props(!props.topLayer && styles.inlinePositioner)
                  .className ?? "",
              ),
            )
            .children(
              parts
                .popup(
                  h.div
                    .class(
                      [
                        popupSurfaceClassName,
                        popupEntranceClassName,
                        stylex.props(
                          styles.panel,
                          props.compact && styles.compactPanel,
                          focusRingStyles.inset,
                        ).className,
                        props.panelClassName,
                      ]
                        .filter(Boolean)
                        .join(" "),
                    )
                    .attrs({
                      "aria-label": props.label || undefined,
                      "aria-labelledby": props.labelledBy || undefined,
                      "data-slot": "popover-content",
                      autofocus:
                        props.focusPanel && props.open ? "" : undefined,
                    })
                    .onMount(
                      FocusContent({
                        selector: props.open ? props.focusSelector : "",
                      }),
                    ),
                )
                .children(h.slots.content),
            ),
        ) ?? h.div,
    });
  },
});

const panel = <ParentMessage>(
  props: {
    id: string;
    anchorId: string;
    open: boolean;
    label?: string;
    labelledBy?: string;
    content: Html;
    placement?: typeof Placement.Type;
    portal?: boolean;
    backdrop?: boolean;
    panelClassName?: string;
    compact?: boolean;
    focusSelector?: string;
    focusPanel?: boolean;
    sideOffset?: number;
    onClose: (focusLeft: boolean) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): readonly Html[] => {
  return [
    Panel(h, {
      key: props.id,
      props: {
        panelId: panelId(props.id),
        anchorId: props.anchorId,
        label: props.label ?? "",
        labelledBy: props.labelledBy ?? "",
        open: props.open,
        placement: props.placement ?? "bottom-end",
        topLayer: props.portal ?? true,
        backdrop: props.backdrop ?? true,
        panelClassName: props.panelClassName ?? "",
        compact: props.compact ?? false,
        focusSelector: props.focusSelector ?? "",
        focusPanel: props.focusPanel ?? false,
        sideOffset: props.sideOffset ?? 4,
      },
      slots: {
        content: h.div
          .class(stylex.props(styles.content).className ?? "")
          .children(props.open ? props.content : null),
      },
      onEmit: { CloseRequested: ({ focusLeft }) => props.onClose(focusLeft) },
    }),
  ];
};

export const view = <ParentMessage>(
  props: {
    model: typeof Model.Type;
    label: string;
    triggerLabel?: string;
    disabled?: boolean;
    trigger: Html;
    triggerButton?: Parameters<typeof buttonClassName>[0];
    triggerClassName?: string;
    triggerAttributes?: readonly Attribute<ParentMessage>[];
    content: Html;
    placement?: typeof Placement.Type;
    portal?: boolean;
    panelClassName?: string;
    compact?: boolean;
    focusSelector?: string;
    toParentMessage: (message: typeof Message.Type) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const { id, isOpen, hasOpened } = props.model;
  const anchorId = buttonId(id);
  return h.div
    .key(id)
    .class(popoverClassNames.root)
    .children([
      applyAttributes(h.button, [
        attribute("id", anchorId),
        attribute("type", "button"),
        attribute("title", props.label),
        attribute("data-slot", "button"),
        attribute("aria-label", props.triggerLabel ?? props.label),
        attribute("aria-haspopup", "dialog"),
        attribute("aria-controls", panelId(id)),
        attribute("aria-expanded", isOpen),
        ...(isOpen ? [attribute("data-popup-open", "")] : []),
        ...(props.triggerAttributes ?? []),
        booleanAttribute("disabled", props.disabled ?? false),
        attribute(
          "class",
          [
            buttonClassName(
              props.triggerButton ?? { variant: "ghost", size: "icon-sm" },
            ),
            popoverClassNames.trigger,
            props.triggerClassName,
          ]
            .filter(Boolean)
            .join(" "),
        ),
        listen(
          "click",
          props.toParentMessage(
            isOpen ? Message.RequestedClose() : Message.RequestedOpen(),
          ),
        ),
      ]).children([props.trigger]),
      ...(isOpen || hasOpened
        ? panel(
            {
              ...props,
              id,
              anchorId,
              open: isOpen,
              onClose: (focusLeft) =>
                props.toParentMessage(
                  focusLeft ? Message.BlurredPanel() : Message.RequestedClose(),
                ),
            },
            h,
          )
        : []),
    ]);
};

export const anchored = <ParentMessage>(
  props: {
    id: string;
    anchorId: string;
    labelledBy: string;
    open: boolean;
    focusSelector?: string;
    content: Html;
    panelClassName: string;
    onClose: (focusLeft: boolean) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html =>
  h.div.children(
    panel(
      {
        ...props,
        backdrop: false,
        focusPanel: props.focusSelector === undefined,
        placement: "bottom-start",
        sideOffset: 6,
      },
      h,
    ),
  );

type NavigationProps<Message> = {
  id: string;
  open: boolean;
  label: string;
  triggerText: string;
  triggerLabel: string;
  links: readonly {
    href: string;
    label: string;
    iconPaths: readonly string[];
  }[];
  onOpenChange: (open: boolean) => Message;
};
const navigationChevron = ["m6 9 6 6 6-6"] as const;
const navigationTriggerClassName =
  stylex.props(styles.navigationTriggerLabel).className ?? "";

export const effectNavigation = <Message>(
  h: EffectHtml.H<Message>,
  {
    id,
    open,
    label,
    triggerText,
    triggerLabel,
    links,
    onOpenChange,
  }: NavigationProps<NoInfer<Message>>,
) =>
  h.div.class(popoverClassNames.root).children(
    effectButton(h, {
      variant: "ghost",
      size: "sm",
      onPress: onOpenChange(!open),
    })
      .class(popoverClassNames.trigger)
      .attrs({
        id: buttonId(id),
        title: label,
        "aria-label": triggerLabel,
        "aria-haspopup": "dialog",
        "aria-controls": panelId(id),
        "aria-expanded": open ? "true" : "false",
        "data-navigation-popover-trigger": "",
        "data-popup-open": open ? "" : undefined,
      })
      .children(
        h.span
          .class(navigationTriggerClassName)
          .children(triggerText, effectOutlineIcon(h, navigationChevron, 12)),
      ),
    Panel(h, {
      key: id,
      props: {
        panelId: panelId(id),
        anchorId: buttonId(id),
        label,
        labelledBy: "",
        open,
        placement: "bottom-start",
        topLayer: true,
        backdrop: true,
        panelClassName: "",
        compact: true,
        focusSelector: "",
        focusPanel: false,
        sideOffset: 4,
      },
      slots: {
        content: h.ul
          .class(sidebarClassNames.list)
          .attr("role", "list")
          .children(
            links.map(({ href, label, iconPaths }, index) =>
              h.li.key(href).children(
                h.a
                  .class(sidebarItemClassName(false))
                  .attrs({
                    href,
                    "data-slot": "navigation-link",
                    autofocus: index === 0 && open ? "" : undefined,
                  })
                  .children(
                    h.span
                      .class(sidebarClassNames.label)
                      .children(
                        h.span
                          .class(sidebarClassNames.icon)
                          .attr("aria-hidden", "true")
                          .children(effectOutlineIcon(h, iconPaths)),
                        h.span.class(sidebarClassNames.text).children(label),
                      ),
                  ),
              ),
            ),
          ),
      },
      onEmit: { CloseRequested: () => onOpenChange(false) },
    }),
  );

export const navigation = <ParentMessage>(
  props: NavigationProps<ParentMessage>,
  h: HtmlBuilder<ParentMessage>,
): Html =>
  view(
    {
      model: { id: props.id, isOpen: props.open, hasOpened: true },
      label: props.label,
      triggerLabel: props.triggerLabel,
      triggerButton: { variant: "ghost", size: "sm" },
      triggerAttributes: [attribute("data-navigation-popover-trigger", "")],
      trigger: h.span.class(navigationTriggerClassName).children([
        props.triggerText,
        h.svg
          .attr("viewBox", "0 0 24 24")
          .attr("width", "12")
          .attr("height", "12")
          .attr("fill", "none")
          .attr("stroke", "currentColor")
          .attr("stroke-width", "2")
          .attr("stroke-linecap", "round")
          .attr("stroke-linejoin", "round")
          .attr("aria-hidden", `${true}`)
          .children([h.path.attr("d", navigationChevron[0]).children([])]),
      ]),
      placement: "bottom-start",
      compact: true,
      focusSelector: '[data-slot="navigation-link"]',
      content: h.ul
        .class(sidebarClassNames.list)
        .attr("role", "list")
        .children(
          props.links.map(({ href, label, iconPaths }) =>
            h.li.key(href).children([
              h.a
                .attr("href", href)
                .class(sidebarItemClassName(false))
                .attr("data-slot", "navigation-link")
                .children([
                  h.span.class(sidebarClassNames.label).children([
                    h.span
                      .class(sidebarClassNames.icon)
                      .attr("aria-hidden", `${true}`)
                      .children([outlineIcon(h, iconPaths)]),
                    h.span.class(sidebarClassNames.text).children([label]),
                  ]),
                ]),
            ]),
          ),
        ),
      toParentMessage: (message) =>
        props.onOpenChange(message._tag === "RequestedOpen"),
    },
    h,
  );
