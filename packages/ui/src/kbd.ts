import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  group: { display: "inline-flex", alignItems: "center", gap: "0.1875rem" },
  key: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    blockSize: "1.25rem",
    minInlineSize: "1.25rem",
    paddingInline: "0.25rem",
    borderRadius: "0.25rem",
    backgroundColor: controls.mutedSurface,
    color: controls.mutedForeground,
    fontFamily: "inherit",
    fontSize: "0.75rem",
    fontWeight: 500,
    lineHeight: "1rem",
    pointerEvents: "none",
    userSelect: "none",
  },
  tooltipKey: {
    blockSize: "1.125rem",
    minInlineSize: "1.125rem",
    paddingInline: "0.1875rem",
    borderRadius: "0.1875rem",
    backgroundColor: controls.tooltipKeySurface,
    color: controls.surface,
  },
  squareKey: { inlineSize: "1.125rem", paddingInline: 0 },
});

const kbdClassName = stylex.props(styles.key).className ?? "";
export const kbdGroupClassName = stylex.props(styles.group).className ?? "";
export const tooltipKbdClassName = (key: string) =>
  stylex.props(
    styles.key,
    styles.tooltipKey,
    [...key].length === 1 && styles.squareKey,
  ).className ?? "";

export const kbd = <Message>(key: string, h: HtmlBuilder<Message>): Html =>
  h.kbd.attr("data-slot", "kbd").class(kbdClassName).children([key]);
