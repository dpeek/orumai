import { alert, button, field, input } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { signInFormId } from "./browser-session.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";

export const signInView = <Message>(
  model: { pending: boolean; error: string | null },
  onSubmit: Message,
  h: HtmlBuilder<Message>,
) =>
  h.form(
    [h.Id(signInFormId), h.Method("post"), h.OnSubmit(onSubmit)],
    [
      field(
        "Email",
        input(
          [
            h.Id("email"),
            h.Name("email"),
            h.Type("email"),
            h.Autocomplete("username"),
            h.Required(true),
          ],
          h,
        ),
        h,
      ),
      field(
        "Password",
        input(
          [
            h.Id("password"),
            h.Name("password"),
            h.Type("password"),
            h.Autocomplete("current-password"),
            h.Required(true),
          ],
          h,
        ),
        h,
      ),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      button(
        {
          type: "submit",
          disabled: model.pending,
          focusableWhenDisabled: true,
          children: [model.pending ? "Signing in…" : "Sign in"],
        },
        h,
      ),
      h.a([h.Href(forgotPasswordPage)], ["Forgot password?"]),
    ],
  );
