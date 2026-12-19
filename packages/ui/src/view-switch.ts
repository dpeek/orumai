import { Html as BrowserHtml } from "effect/ui/html";
import { attribute } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import { button } from "./button.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  group: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.25rem",
    maxInlineSize: "100%",
  },
});

export const viewSwitchGroupClassName =
  stylex.props(styles.group).className ?? "";
export const viewSwitchButton = {
  variant: "quiet",
  size: "sm",
} as const;

export const viewToggleGroup = <Value extends string, Message>(
  props: {
    label: string;
    value: Value;
    items: readonly { value: Value; label: string }[];
    disabled?: boolean;
    onToggle: (value: Value) => Message;
  },
  h: HtmlBuilder<Message>,
) =>
  h.div
    .attr("role", "group")
    .attr("aria-label", props.label)
    .attr("data-slot", "toggle-group")
    .class(viewSwitchGroupClassName)
    .children(
      props.items.map((item) =>
        button(
          {
            ...viewSwitchButton,
            disabled: props.disabled,
            attributes: [
              attribute("aria-pressed", String(item.value === props.value)),
            ],
            onClick: props.onToggle(item.value),
            children: [item.label],
          },
          h,
        ),
      ),
    );
