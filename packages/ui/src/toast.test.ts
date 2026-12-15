import { expect, it } from "@effect/vitest";
import { toastTimeout, ToastVariant } from "./toast-entry.ts";

it.each(ToastVariant.literals)(
  "applies the default toast lifetime for %s",
  (variant) => {
    expect(toastTimeout({ variant })).toBe(
      variant === "Error" || variant === "Warning" ? 0 : 4000,
    );
    expect(toastTimeout({ variant, actionLabel: "Undo" })).toBe(0);
    expect(
      toastTimeout({ variant, actionLabel: "Undo", durationMs: 8000 }),
    ).toBe(8000);
  },
);
