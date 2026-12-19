import { Html as BrowserHtml } from "effect/ui/html";
import { applyAttributes, attribute } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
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
});

export const toolbarClassName = (variant: "transparent" | "compact-surface") =>
  stylex.props(
    styles.layout,
    variant === "compact-surface" && styles.compactSurface,
  ).className ?? "";

const startClassName = stylex.props(styles.slot).className ?? "";
const endClassName = stylex.props(styles.slot, styles.end).className ?? "";

export const effectToolbar = <Message>(
  h: EffectHtml.H<Message>,
  start: View.Children<Message, never>,
  end: View.Input<Message>,
) =>
  h.div
    .attr("data-slot", "toolbar")
    .class(toolbarClassName("transparent"))
    .children(
      h.div
        .attr("data-slot", "toolbar-start")
        .class(startClassName)
        .children(start),
      h.div.attr("data-slot", "toolbar-end").class(endClassName).children(end),
    );

// Crease UI Toolbar layout. Omit the label for layout-only use.
export const toolbar = <Message>(
  props: {
    label?: string;
    start: readonly Html[];
    controls?: readonly Html[];
    end: readonly Html[];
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
    .children([...props.end]);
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
