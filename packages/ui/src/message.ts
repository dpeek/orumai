import * as stylex from "@stylexjs/stylex";
import type { Html, HtmlBuilder } from "foldkit/html";
import { avatarSizes, controls } from "./tokens.stylex.ts";

const avatarGap = "0.625rem";

const styles = stylex.create({
  message: {
    display: "flex",
    flexDirection: "column",
    gap: "0.25rem",
    minInlineSize: 0,
  },
  withAvatar: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "start",
    gap: `0.25rem ${avatarGap}`,
  },
  continuation: {
    paddingInlineStart: `calc(${avatarSizes.standard} + ${avatarGap})`,
  },
  avatar: { gridRow: "span 2" },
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
  headerWithAvatar: {
    paddingInline: 0,
    fontSize: "0.8125rem",
    lineHeight: "1.25rem",
  },
  continuationHeader: {
    position: "absolute",
    inlineSize: 1,
    blockSize: 1,
    padding: 0,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  author: { color: controls.foreground },
  authorWithAvatar: { fontSize: "0.9375rem", fontWeight: 600 },
});

export const message = <Message>(
  props: {
    author: string;
    timestamp: Html;
    status?: Html;
    content: Html;
    avatar?: Html;
    continuation?: boolean;
  },
  h: HtmlBuilder<Message>,
) =>
  h.div(
    [
      h.DataAttribute("slot", "message"),
      h.Class(
        stylex.props(
          styles.message,
          Boolean(props.avatar) && styles.withAvatar,
          props.continuation && styles.continuation,
        ).className ?? "",
      ),
    ],
    [
      props.avatar
        ? h.div(
            [h.Class(stylex.props(styles.avatar).className ?? "")],
            [props.avatar],
          )
        : h.empty,
      h.div(
        [
          h.DataAttribute("slot", "message-header"),
          h.Class(
            stylex.props(
              styles.header,
              Boolean(props.avatar) && styles.headerWithAvatar,
              props.continuation && styles.continuationHeader,
            ).className ?? "",
          ),
        ],
        [
          h.strong(
            [
              h.DataAttribute("slot", "message-author"),
              h.Class(
                stylex.props(
                  styles.author,
                  Boolean(props.avatar) && styles.authorWithAvatar,
                ).className ?? "",
              ),
            ],
            [props.author],
          ),
          props.timestamp,
          props.status ?? h.empty,
        ],
      ),
      props.content,
    ],
  );
