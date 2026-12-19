import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  separator: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    "::before": {
      content: '""',
      flex: "1 1 0%",
      blockSize: "1px",
      backgroundColor: controls.border,
    },
    "::after": {
      content: '""',
      flex: "1 1 0%",
      blockSize: "1px",
      backgroundColor: controls.border,
    },
  },
  trigger: {
    minBlockSize: "2rem",
    minInlineSize: 0,
    borderStyle: "none",
    borderRadius: controls.pillRadius,
    padding: 0,
    backgroundColor: "transparent",
    color: {
      default: controls.mutedForeground,
      "@media (hover: hover)": { ":hover": controls.foreground },
    },
    fontFamily: "inherit",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    cursor: "pointer",
    outline: { ":focus-visible": `2px solid ${controls.focus}` },
    outlineOffset: { ":focus-visible": 2 },
  },
});

export const marker = <Message>(
  props: Readonly<{ label: string; onClick: Message }>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div
    .attr("data-slot", "marker")
    .attr("data-variant", "separator")
    .class(stylex.props(styles.separator).className ?? "")
    .children([
      h.button
        .attr("type", "button")
        .attr("data-slot", "button")
        .class(stylex.props(styles.trigger).className ?? "")
        .on("click", props.onClick)
        .children([props.label]),
    ]);
