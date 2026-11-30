import * as stylex from "@stylexjs/stylex";
import type { Html, HtmlBuilder } from "foldkit/html";
import { controls } from "./tokens.stylex.ts";

const styles = stylex.create({
  message: {
    display: "flex",
    flexDirection: "column",
    gap: "0.25rem",
    minInlineSize: 0,
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "0.25rem 0.625rem",
    paddingInline: "0.75rem",
    color: controls.mutedForeground,
    fontSize: "0.75rem",
    lineHeight: "1rem",
    overflowWrap: "anywhere",
  },
  author: { color: controls.foreground },
});

export const message = <Message>(
  props: { author: string; timestamp: Html; content: Html },
  h: HtmlBuilder<Message>,
) =>
  h.div(
    [
      h.DataAttribute("slot", "message"),
      h.Class(stylex.props(styles.message).className ?? ""),
    ],
    [
      h.div(
        [
          h.DataAttribute("slot", "message-header"),
          h.Class(stylex.props(styles.header).className ?? ""),
        ],
        [
          h.strong(
            [
              h.DataAttribute("slot", "message-author"),
              h.Class(stylex.props(styles.author).className ?? ""),
            ],
            [props.author],
          ),
          props.timestamp,
        ],
      ),
      props.content,
    ],
  );
