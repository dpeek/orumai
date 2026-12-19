import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { applyAttributes, attribute } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  group: {
    display: "flex",
    alignItems: "stretch",
  },
});

const groupClassName = stylex.props(styles.group).className ?? "";

export const createButtonGroup = (children: readonly HTMLElement[]) => {
  const element = document.createElement("div");
  element.dataset.slot = "button-group";
  element.setAttribute("role", "group");
  element.className = groupClassName;
  element.append(...children);
  return element;
};

export const buttonGroup = <Message>(
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
  label?: string,
): Html =>
  applyAttributes(h.div, [
    attribute("role", "group"),
    ...(label ? [attribute("aria-label", label)] : []),
    attribute("data-slot", "button-group"),
    attribute("class", groupClassName),
  ]).children([...children]);
