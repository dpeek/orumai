import * as stylex from "@stylexjs/stylex";
import { Schema } from "effect";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";

const styles = stylex.create({ host: { display: "contents" } });

const Accent = Schema.Struct({
  background: Schema.String,
  foreground: Schema.optional(Schema.String),
});

export const checkboxElement = CustomElement.define({
  tag: "orumai-checkbox",
  properties: {
    controlId: Schema.String,
    label: Schema.String,
    checked: Schema.Boolean,
    disabled: Schema.Boolean,
    accent: Schema.NullOr(Accent),
  },
  events: {
    toggled: Schema.TaggedStruct("Toggled", { checked: Schema.Boolean }),
  },
});

export const checkbox = <Message>(
  {
    id,
    label,
    checked,
    disabled = false,
    accent,
    onToggle,
  }: {
    id: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    accent?: typeof Accent.Type;
    onToggle: (checked: boolean) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const element = checkboxElement.withMessage(h);
  return element([
    h.Class(stylex.props(styles.host).className ?? ""),
    element.ControlId(id),
    element.Label(label),
    element.Checked(checked),
    element.Disabled(disabled),
    element.Accent(accent ?? null),
    element.OnToggled(({ checked }) => onToggle(checked)),
  ]);
};
