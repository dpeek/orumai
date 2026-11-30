import * as stylex from "@stylexjs/stylex";
import type { HtmlBuilder } from "foldkit/html";
import { controls } from "./tokens.stylex.ts";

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
  h.div(
    [
      h.DataAttribute("slot", "bubble"),
      h.Class(stylex.props(styles.bubble).className ?? ""),
    ],
    [
      h.p(
        [
          h.DataAttribute("slot", "bubble-content"),
          h.Class(stylex.props(styles.content).className ?? ""),
        ],
        [text],
      ),
    ],
  );
