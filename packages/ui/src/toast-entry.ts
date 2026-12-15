import { Schema } from "effect";

export const defaultToastLimit = 3;

export const ToastVariant = Schema.Literals([
  "Default",
  "Success",
  "Error",
  "Warning",
  "Info",
]);

export const ToastStackEntry = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  title: Schema.String,
  variant: ToastVariant,
  description: Schema.optionalKey(Schema.String),
  actionLabel: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Schema.Number),
});
export type ToastStackEntry = typeof ToastStackEntry.Type;

export const toastTimeout = ({
  variant,
  actionLabel,
  durationMs,
}: Pick<ToastStackEntry, "variant" | "actionLabel" | "durationMs">) =>
  durationMs ??
  (variant === "Error" || variant === "Warning" || actionLabel ? 0 : 4000);
