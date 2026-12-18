import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
import type { Html, HtmlBuilder } from "foldkit/html";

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

export const effectVisuallyHiddenStatus = <Message>(
  message: string,
  h: EffectHtml.H<Message>,
) => h.span.attr("role", "status").class(hiddenClassName).children(message);

export const visuallyHiddenStatus = <Message>(
  message: string | null,
  h: HtmlBuilder<Message>,
): Html =>
  h.span(
    [h.Role("status"), h.Class(hiddenClassName)],
    message ? [message] : [],
  );
