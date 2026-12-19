import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { EditorBody } from "./mail-format.ts";

export const mailEditorTag = "orumai-mail-editor";
export const mailEditor = Html.customElement({
  tag: mailEditorTag,
  properties: {
    value: EditorBody,
    readOnly: Schema.Boolean,
    label: Schema.String,
    compact: Schema.Boolean,
  },
  events: { "body-edited": EditorBody },
});
