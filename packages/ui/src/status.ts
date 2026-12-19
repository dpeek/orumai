import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
type Html = View.Content<any> | string | false | null | undefined;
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

export const effectVisuallyHiddenStatus = <Message>(
  message: string,
  h: EffectHtml.H<Message>,
) => h.span.attr("role", "status").class(hiddenClassName).children(message);

export const visuallyHiddenStatus = <Message>(
  message: string | null,
  h: HtmlBuilder<Message>,
): Html =>
  h.span
    .attr("role", "status")
    .class(hiddenClassName)
    .children(message ? [message] : []);
