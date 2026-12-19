import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import * as stylex from "@stylexjs/stylex";
import { controls, dialogDimensions } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const motionAllowed = "@media (prefers-reduced-motion: no-preference)";

export const modalStyles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgb(0 0 0 / 65%)",
  },
  viewport: {
    position: "fixed",
    inset: 0,
    display: "grid",
    placeItems: "center",
  },
  panel: { display: "grid", gap: "1rem" },
  fade: {
    opacity: {
      default: 1,
      [motionAllowed]: { ":is([data-starting-style], [data-ending-style])": 0 },
    },
    transitionProperty: "opacity",
    transitionDuration: { [motionAllowed]: "120ms" },
    transitionTimingFunction: "ease-out",
  },
});

export const dialogStyles = stylex.create({
  surface: {
    boxSizing: "border-box",
    inlineSize: "min(32rem, calc(100% - 2rem))",
    maxBlockSize: "calc(100dvh - 2rem)",
    overflow: "auto",
    overscrollBehavior: "contain",
    borderStyle: "solid",
    borderWidth: dialogDimensions.borderWidth,
    borderColor: controls.border,
    borderRadius: dialogDimensions.radius,
    backgroundColor: controls.card,
    color: controls.foreground,
    boxShadow: "0 10px 24px rgb(0 0 0 / 20%)",
  },
  padding: { padding: "clamp(1rem, 4vw, 1.5rem)" },
  alertHeader: {
    display: "grid",
    gap: "0.375rem",
    textAlign: { default: "center", "@media (min-width: 40rem)": "start" },
  },
  description: {
    margin: 0,
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    lineHeight: 1.5,
    overflowWrap: "anywhere",
  },
  title: {
    minInlineSize: 0,
    margin: 0,
    overflowWrap: "anywhere",
    fontSize: "1.125rem",
    fontWeight: 600,
    lineHeight: 1.25,
  },
  footer: {
    display: "flex",
    flexDirection: {
      default: "column-reverse",
      "@media (min-width: 40rem)": "row",
    },
    justifyContent: "flex-end",
    gap: "0.5rem",
  },
});

export const dialogFooterClassName =
  stylex.props(dialogStyles.footer).className ?? "";

export const dialogFooter = <Message>(
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div
    .attr("data-slot", "dialog-footer")
    .class(dialogFooterClassName)
    .children([...children]);
