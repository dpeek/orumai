import { alert, button, field, input } from "@orumai/ui";
import * as Client from "@yielded/auth/Client";
import { Effect, Schema } from "effect";
import type { HtmlBuilder } from "foldkit/html";
import { Account, AuthApi } from "./auth-contract.ts";
import { markBrowserSessionChanged } from "./browser-session-change.ts";
import { clearCachedDocuments } from "./file-document-cache.ts";
import { clearCachedImagePreviews } from "./file-image-preview-cache.ts";
import { clearCachedLinks } from "./links-cache.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";
import { clearPushAfterSignOut } from "./push-browser.ts";

const publishSessionChange = Effect.sync(markBrowserSessionChanged);

const AuthClient = Client.make(AuthApi, { baseUrl: window.location.origin });

export const readAccount = Effect.tryPromise(async () => {
  const response = await fetch("/api/me", { cache: "no-store" });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Account request failed");
  return Schema.decodeUnknownSync(Account)(await response.json());
});

export const signIn = Effect.gen(function* () {
  const form = document.getElementById("sign-in");
  if (!(form instanceof HTMLFormElement))
    return yield* Effect.fail("Could not read the sign-in form.");

  // Keep the password out of Foldkit messages, state, and command arguments.
  const values = new FormData(form);
  form.reset();
  const email = values.get("email");
  const password = values.get("password");
  if (typeof email !== "string" || typeof password !== "string")
    return yield* Effect.fail("Enter your email and password.");

  const client = yield* AuthClient;
  yield* client.auth
    .signIn({ email, password })
    .pipe(
      Effect.mapError((error) =>
        error._tag === "PasswordRejected"
          ? "Email or password is incorrect."
          : "Could not sign in. Try again.",
      ),
    );
  const account = yield* readAccount.pipe(
    Effect.mapError(() => "Could not sign in. Try again."),
  );
  if (!account)
    return yield* Effect.fail("Could not start a session. Try again.");
  yield* publishSessionChange;
  return account;
}).pipe(
  Effect.provide(AuthClient.layerFetch),
  Effect.mapError((error) =>
    typeof error === "string" ? error : "Could not sign in. Try again.",
  ),
);

export const signOut = Effect.gen(function* () {
  const client = yield* AuthClient;
  yield* client.auth.signOut();
  yield* publishSessionChange;
  yield* Effect.all(
    [
      Effect.tryPromise(clearPushAfterSignOut).pipe(Effect.ignore),
      Effect.tryPromise(() => clearCachedLinks()).pipe(Effect.ignore),
      Effect.tryPromise(() => clearCachedDocuments()).pipe(Effect.ignore),
      Effect.tryPromise(() => clearCachedImagePreviews()).pipe(Effect.ignore),
    ],
    { concurrency: "unbounded" },
  );
}).pipe(
  Effect.provide(AuthClient.layerFetch),
  Effect.mapError(() => "Could not sign out. Try again."),
);

export const signInView = <Message>(
  model: { pending: boolean; error: string | null },
  onSubmit: Message,
  h: HtmlBuilder<Message>,
) =>
  h.form(
    [h.Id("sign-in"), h.Method("post"), h.OnSubmit(onSubmit)],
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
