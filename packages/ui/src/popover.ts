import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Popover as EffectPopover } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Attribute, Html, HtmlBuilder } from "foldkit/html";
import { layerContentAttribute } from "./layer-content.ts";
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

export {
  buttonId,
  init,
  Message,
  Model,
  panelId,
  update,
} from "./popover-state.ts";

const contentId = (id: string) => `${id}-content`;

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

const panelElement = CustomElement.define({
  tag: "orumai-popover-panel",
  properties: {
    panelId: Schema.String,
    contentId: Schema.String,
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
  },
  events: { closerequested: PanelEvents.cases.CloseRequested },
});

const PanelProps = Schema.Struct(panelElement.properties);

const PlaceContent = Mount.makeStream(
  "PlacePopoverContent",
  {
    beforeCommit: true,
    args: { contentId: Schema.String, focusSelector: Schema.String },
  },
  (panel: HTMLDivElement, { contentId }, changes) =>
    Stream.callback<typeof PanelEvents.cases.CloseRequested.Type>((queue) =>
      Effect.gen(function* () {
        const content = panel.ownerDocument.getElementById(contentId);
        if (!content?.parentElement) return;
        const parking = content.parentElement;
        // Foldkit patches the children of this stable container. Moving it
        // keeps the controls' elements, handlers, and mount scopes intact.
        yield* Effect.acquireRelease(
          Effect.sync(() => panel.append(content)),
          () => Effect.sync(() => parking.append(content)),
        );
        const escape = (event: KeyboardEvent) => {
          if (
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.isComposing ||
            !panel.matches("[data-open]") ||
            !panel.closest("dialog[open]")
          )
            return;
          // Foldkit dialogs listen on the document. Give a popup inside one
          // the first Escape, after any control inside it has handled the key.
          event.preventDefault();
          Queue.offerUnsafe(
            queue,
            PanelEvents.CloseRequested({ focusLeft: false }),
          );
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => panel.addEventListener("keydown", escape)),
          () => Effect.sync(() => panel.removeEventListener("keydown", escape)),
        );
        let marked: HTMLElement | null = null;
        yield* Effect.forkScoped(
          Stream.runForEach(changes, ({ focusSelector }) =>
            Effect.sync(() => {
              marked?.removeAttribute("autofocus");
              marked = focusSelector
                ? panel.querySelector<HTMLElement>(focusSelector)
                : null;
              if (marked?.hasAttribute("autofocus")) marked = null;
              marked?.setAttribute("autofocus", "");
            }),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => marked?.removeAttribute("autofocus")),
            ),
          ),
        );
      }),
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
                    .forward((popup) =>
                      props.contentId
                        ? popup.onMount(
                            PlaceContent({
                              contentId: props.contentId,
                              focusSelector: props.open
                                ? props.focusSelector
                                : "",
                            }),
                          )
                        : popup,
                    ),
                )
                .children(!props.contentId && h.slots.content),
            ),
        ) ?? h.div,
    });
  },
});

export const registerPopover = () => {
  if (customElements.get(panelElement.tag)) return;
  BrowserHost.defineElement(panelElement.tag, Panel, {
    props: {
      panelId: "",
      contentId: "",
      anchorId: "",
      label: "",
      labelledBy: "",
      open: false,
      placement: "bottom-end",
      topLayer: true,
      backdrop: true,
      panelClassName: "",
      compact: false,
      focusSelector: "",
      focusPanel: false,
      sideOffset: 4,
    },
  }).pipe(Layer.launch, Effect.runFork);
};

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
  const element = panelElement.withMessage(h);
  return [
    h.div(
      [h.Hidden(true)],
      [
        h.div(
          [
            layerContentAttribute(h),
            h.Id(contentId(props.id)),
            h.Class(stylex.props(styles.content).className ?? ""),
          ],
          props.open ? [props.content] : [],
        ),
      ],
    ),
    element([
      element.PanelId(panelId(props.id)),
      element.ContentId(contentId(props.id)),
      element.AnchorId(props.anchorId),
      element.Label(props.label ?? ""),
      element.LabelledBy(props.labelledBy ?? ""),
      element.Open(props.open),
      element.Placement(props.placement ?? "bottom-end"),
      element.TopLayer(props.portal ?? true),
      element.Backdrop(props.backdrop ?? true),
      element.PanelClassName(props.panelClassName ?? ""),
      element.Compact(props.compact ?? false),
      element.FocusSelector(props.focusSelector ?? ""),
      element.FocusPanel(props.focusPanel ?? false),
      element.SideOffset(props.sideOffset ?? 4),
      element.OnCloserequested(({ focusLeft }) => props.onClose(focusLeft)),
    ]),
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
  return h.div(
    [h.Key(id), h.Class(popoverClassNames.root)],
    [
      h.button(
        [
          h.Id(anchorId),
          h.Type("button"),
          h.Title(props.label),
          h.DataAttribute("slot", "button"),
          h.AriaLabel(props.triggerLabel ?? props.label),
          h.AriaHasPopup("dialog"),
          h.AriaControls(panelId(id)),
          h.AriaExpanded(isOpen),
          ...(isOpen ? [h.DataAttribute("popup-open", "")] : []),
          ...(props.triggerAttributes ?? []),
          h.Disabled(props.disabled ?? false),
          h.Class(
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
          h.OnClick(
            props.toParentMessage(
              isOpen ? Message.RequestedClose() : Message.RequestedOpen(),
            ),
          ),
        ],
        [props.trigger],
      ),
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
    ],
  );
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
  h.div(
    [],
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
        contentId: "",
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
      triggerAttributes: [h.DataAttribute("navigation-popover-trigger", "")],
      trigger: h.span(
        [h.Class(navigationTriggerClassName)],
        [
          props.triggerText,
          h.svg(
            [
              h.ViewBox("0 0 24 24"),
              h.Width("12"),
              h.Height("12"),
              h.Fill("none"),
              h.Stroke("currentColor"),
              h.StrokeWidth("2"),
              h.StrokeLinecap("round"),
              h.StrokeLinejoin("round"),
              h.AriaHidden(true),
            ],
            [h.path([h.D(navigationChevron[0])], [])],
          ),
        ],
      ),
      placement: "bottom-start",
      compact: true,
      focusSelector: '[data-slot="navigation-link"]',
      content: h.ul(
        [h.Class(sidebarClassNames.list), h.Role("list")],
        props.links.map(({ href, label, iconPaths }) =>
          h.li(
            [h.Key(href)],
            [
              h.a(
                [
                  h.Href(href),
                  h.Class(sidebarItemClassName(false)),
                  h.DataAttribute("slot", "navigation-link"),
                ],
                [
                  h.span(
                    [h.Class(sidebarClassNames.label)],
                    [
                      h.span(
                        [h.Class(sidebarClassNames.icon), h.AriaHidden(true)],
                        [outlineIcon(h, iconPaths)],
                      ),
                      h.span([h.Class(sidebarClassNames.text)], [label]),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      toParentMessage: (message) =>
        props.onOpenChange(message._tag === "RequestedOpen"),
    },
    h,
  );
