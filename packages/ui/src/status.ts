import { Html as BrowserHtml } from "effect/ui/html";
import * as stylex from "@stylexjs/stylex";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  hidden: {
    position: "absolute",
    inlineSize: 1,
    blockSize: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
});

const hiddenClassName = stylex.props(styles.hidden).className ?? "";

export const visuallyHiddenStatus = <Message>(
  message: string | null,
  h: HtmlBuilder<Message>,
) =>
  h.span
    .attr("role", "status")
    .class(hiddenClassName)
    .children(message ? [message] : []);
