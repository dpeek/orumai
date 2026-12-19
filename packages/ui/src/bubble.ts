import { Html as BrowserHtml } from "effect/ui/html";
import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  bubble: {
    alignSelf: "flex-start",
    inlineSize: "fit-content",
    maxInlineSize: { default: "100%", "@media (min-width: 40rem)": "80%" },
    minInlineSize: 0,
  },
  content: {
    margin: 0,
    paddingBlock: "0.5rem",
    paddingInline: "0.75rem",
    borderRadius: controls.radius,
    backgroundColor: controls.mutedSurface,
    color: controls.foreground,
    fontSize: "0.875rem",
    lineHeight: 1.625,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
});

export const bubble = <Message>(text: string, h: HtmlBuilder<Message>) =>
  h.div
    .attr("data-slot", "bubble")
    .class(stylex.props(styles.bubble).className ?? "")
    .children([
      h.p
        .attr("data-slot", "bubble-content")
        .class(stylex.props(styles.content).className ?? "")
        .children([text]),
    ]);
