import { Html as BrowserHtml } from "effect/ui/html";
import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  badge: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    minInlineSize: "1.125rem",
    blockSize: "1.125rem",
    boxSizing: "border-box",
    paddingInline: "0.3rem",
    borderRadius: "9999px",
    backgroundColor: controls.primary,
    color: controls.onPrimary,
    fontSize: "0.6875rem",
    fontWeight: 700,
    fontVariantNumeric: "tabular-nums",
  },
});

export const badgeClassName = stylex.props(styles.badge).className ?? "";

export const badge = <Message>(label: string, h: HtmlBuilder<Message>) =>
  h.span.attr("data-slot", "badge").class(badgeClassName).children([label]);
