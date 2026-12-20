import { alert, buttonElement as button, fieldClassNames, inputClassName } from "@orumai/ui";
import type { Html } from "effect/ui/html";
import { signInFormId } from "./browser-session.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";

const field = <Message>(
  h: Html.H<Message>,
  name: "email" | "password",
  label: string,
) =>
  h.label
    .class(fieldClassNames.root)
    .attr("data-slot", "field")
    .children(
      h.span
        .class(fieldClassNames.label)
        .attr("data-slot", "field-label")
        .children(label),
      h.input.class(inputClassName).attrs({
        id: name,
        name,
        type: name,
        autocomplete: name === "email" ? "username" : "current-password",
        required: "",
        "data-slot": "input",
      }),
    );

export const signInForm = <Message>(
  h: Html.H<Message>,
  { pending, error }: { pending: boolean; error: string | null },
  onSubmit: Message,
) =>
  h.form
    .attrs({ id: signInFormId, method: "post" })
    .on("submit", onSubmit, { preventDefault: "always" })
    .children(
      field(h, "email", "Email"),
      field(h, "password", "Password"),
      alert({ message: error, severity: "error", announcement: "alert" }, h),
      button(h, {
        props: {
          type: pending ? "button" : "submit",
          disabled: pending,
          focusableWhenDisabled: true,
        },
      }).children(pending ? "Signing in…" : "Sign in"),
      h.a.attr("href", forgotPasswordPage).children("Forgot password?"),
    );
