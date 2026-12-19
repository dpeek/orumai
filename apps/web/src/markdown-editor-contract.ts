import { Html as BrowserHtml } from "effect/ui/html";
import { Schema } from "effect";

import { ItemId } from "./items-contract.ts";
import { ItemSource } from "./item-sync-contract.ts";
export const InlineImagePaste = Schema.Struct({
  id: ItemId,
  file: Schema.instanceOf(File),
});
export const InlineImageUploads = Schema.Record(
  Schema.String,
  Schema.Union([Schema.Literal(true), Schema.String, Schema.instanceOf(File)]),
);

export const markdownEditor = BrowserHtml.customElement({
  tag: "orumai-markdown-editor",
  properties: {
    value: Schema.String,
    readOnly: Schema.Boolean,
    imageCollection: Schema.NullOr(Schema.String),
    imageSource: Schema.NullOr(ItemSource),
    label: Schema.String,
    placeholder: Schema.String,
    limit: Schema.Number,
    revision: Schema.NullOr(ItemId),
    inlineImageUploads: InlineImageUploads,
  },
  events: {
    "description-edited": Schema.String,
    "description-blurred": Schema.String,
    "description-image-pasted": InlineImagePaste,
  },
});
