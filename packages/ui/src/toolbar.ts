import { Html as BrowserHtml } from "effect/ui/html";
import { TooltipProvider } from "effect/ui/kit";
import { applyAttributes, attribute } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import { buttonClassName } from "./button.ts";
import { IconTooltip } from "./tooltip.ts";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const compactSurfacePadding = "0.25rem";
const compactSurfaceBorderWidth = "1px";

const styles = stylex.create({
  layout: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.25rem",
    minBlockSize: "1.75rem",
  },
  compactSurface: {
    boxSizing: "border-box",
    padding: compactSurfacePadding,
    borderColor: controls.border,
    borderStyle: "solid",
    borderWidth: compactSurfaceBorderWidth,
    borderRadius: `calc(${controls.radius} + ${compactSurfacePadding} + ${compactSurfaceBorderWidth})`,
    backgroundColor: controls.popover,
    color: controls.foreground,
    boxShadow: "0 4px 16px rgb(0 0 0 / 18%)",
  },
  slot: {
    display: "flex",
    alignItems: "center",
    minInlineSize: 0,
    gap: "0.25rem",
  },
  controls: { flexShrink: 0, flexWrap: "wrap" },
  end: { flexShrink: 0, marginInlineStart: "auto", justifyContent: "flex-end" },
  detail: {
    boxSizing: "border-box",
    inlineSize: "100%",
    containerType: "inline-size",
    containerName: "detail-toolbar",
    flexShrink: 0,
    paddingBlock: "0.25rem",
    paddingInline: "0.5rem",
    borderBlockEndWidth: 1,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: controls.border,
    backgroundColor: controls.surface,
  },
  action: {
    gap: "0.375rem",
    paddingInline: "0.75rem",
    minInlineSize: "2.75rem",
    fontSize: "0.875rem",
    textDecoration: "none",
    whiteSpace: "nowrap",
  },
  iconOnly: { inlineSize: "2.75rem", paddingInline: 0 },
  responsiveAction: {
    inlineSize: { "@container detail-toolbar (width <= 28rem)": "2.75rem" },
    paddingInline: { "@container detail-toolbar (width <= 28rem)": 0 },
  },
  actionLabel: {
    display: { "@container detail-toolbar (width <= 28rem)": "none" },
  },
});

export const toolbarClassName = (variant: "transparent" | "compact-surface") =>
  stylex.props(
    styles.layout,
    variant === "compact-surface" && styles.compactSurface,
  ).className ?? "";

const startClassName = stylex.props(styles.slot).className ?? "";
const endClassName = stylex.props(styles.slot, styles.end).className ?? "";

// Crease UI Toolbar layout. Omit the label for layout-only use.
export const toolbar = <Message>(
  props: {
    label?: string;
    start: readonly Html[];
    controls?: readonly Html[];
    end: View.Input<NoInfer<Message>>;
    controlsAfterEnd?: boolean;
  },
  h: HtmlBuilder<Message>,
) => {
  const controls = props.controls
    ? [
        h.div
          .key("toolbar-controls")
          .attr("data-slot", "toolbar-controls")
          .class(stylex.props(styles.slot, styles.controls).className ?? "")
          .children([...props.controls]),
      ]
    : [];
  const end = h.div
    .key("toolbar-end")
    .attr("data-slot", "toolbar-end")
    .class(endClassName)
    .children(props.end);
  return applyAttributes(h.div, [
    ...(props.label === undefined
      ? []
      : [attribute("role", "toolbar"), attribute("aria-label", props.label)]),
    attribute("data-slot", "toolbar"),
    attribute("class", toolbarClassName("transparent")),
  ]).children([
    h.div
      .attr("data-slot", "toolbar-start")
      .class(startClassName)
      .children([...props.start]),
    ...(props.controlsAfterEnd ? [end, ...controls] : [...controls, end]),
  ]);
};

export const DetailToolbar = <Message>(
  props: {
    label: string;
    navigation: Html;
    secondary?: readonly Html[];
    primary?: Html;
    more?: Html;
  },
  h: HtmlBuilder<Message>,
) =>
  h.header
    .attr("data-slot", "detail-toolbar")
    .attr("role", "group")
    .attr("aria-label", props.label)
    .class(stylex.props(styles.detail).className ?? "")
    .children(
      TooltipProvider(h, {
        props: {},
        view: () =>
          toolbar(
            {
              start: [props.navigation],
              end: [...(props.secondary ?? []), props.primary, props.more],
            },
            h,
          ),
      }),
    );

export const ToolbarAction = <Message>(
  props: {
    key: string;
    label: string;
    iconPaths: readonly string[];
    variant?: "ghost" | "quiet" | "outline" | "primary" | "destructive";
    iconOnly?: boolean;
    keepLabel?: boolean;
    pending?: boolean;
    dialogId?: string;
    disabled?: boolean;
  } & (
    | { href: string; newTab?: boolean; download?: string; onPress?: never }
    | { href?: never; onPress: NoInfer<Message> }
  ),
  h: HtmlBuilder<Message>,
) => {
  const { label, iconPaths, iconOnly, pending, href, onPress } = props;
  const disabled = Boolean(props.disabled || pending);
  const className = [
    buttonClassName({ variant: props.variant ?? "ghost" }),
    stylex.props(
      styles.action,
      iconOnly && styles.iconOnly,
      !iconOnly && !props.keepLabel && styles.responsiveAction,
    ).className,
  ].join(" ");
  return IconTooltip(h, {
    key: props.key,
    props: {
      tooltip: {
        label,
        iconPaths,
        side: "bottom",
        spinning: Boolean(pending),
        busy: Boolean(pending),
        ...(!iconOnly
          ? {
              textClassName: props.keepLabel
                ? ""
                : (stylex.props(styles.actionLabel).className ?? ""),
            }
          : {}),
        trigger:
          href === undefined
            ? {
                _tag: "Button",
                className,
                disabled,
                dialogId: props.dialogId,
                activates: true,
              }
            : {
                _tag: "Link",
                className,
                href,
                disabled,
                newTab: props.newTab,
                download: props.download,
              },
      },
    },
    onEmit: { Activated: () => onPress },
  });
};
