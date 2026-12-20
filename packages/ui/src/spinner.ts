import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
import { controls } from "./tokens.stylex.ts";

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const styles = stylex.create({
  icon: {
    display: "block",
    color: controls.mutedForeground,
  },
  rotation: {
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "0.75s",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
  label: {
    position: "absolute",
    inlineSize: 1,
    blockSize: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
});

export const spinnerIconClassName =
  stylex.props(styles.icon, styles.rotation).className ?? "";
export const spinnerRotationClassName =
  stylex.props(styles.rotation).className ?? "";
export const spinnerIconPath = "M21 12a9 9 0 1 1-9-9";
const labelClassName = stylex.props(styles.label).className ?? "";

export const spinnerIcon = <Message>(h: EffectHtml.H<Message>, size = 24) =>
  h.svg
    .class(spinnerIconClassName)
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "aria-hidden": "true",
    })
    .children(h.path.attr("d", spinnerIconPath));

export const spinner = <Message>(label: string, h: EffectHtml.H<Message>) =>
  h.span
    .attrs({ role: "status", "data-slot": "spinner" })
    .children(spinnerIcon(h), h.span.class(labelClassName).children(label));
