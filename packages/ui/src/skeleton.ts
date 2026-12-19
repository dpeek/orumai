import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.5 },
});
const styles = stylex.create({
  root: {
    maxInlineSize: "100%",
    blockSize: "0.875rem",
    backgroundColor: controls.mutedSurface,
    borderRadius: controls.radius,
    animationName: {
      default: pulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "2s",
    animationIterationCount: "infinite",
  },
  sm: { inlineSize: "4rem" },
  md: { inlineSize: "6rem" },
  lg: { inlineSize: "12rem" },
});

type Size = "sm" | "md" | "lg";
const skeletonClassName = (size: Size) =>
  stylex.props(styles.root, styles[size]).className ?? "";

export const effectSkeleton = <Message>(size: Size, h: EffectHtml.H<Message>) =>
  h.div
    .attrs({ "data-slot": "skeleton", "aria-hidden": "true" })
    .class(skeletonClassName(size));

export const skeleton = <Message>(size: Size, h: HtmlBuilder<Message>): Html =>
  h.div
    .attr("data-slot", "skeleton")
    .attr("aria-hidden", `${true}`)
    .class(skeletonClassName(size))
    .children([]);
