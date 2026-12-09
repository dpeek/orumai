import { alert, button, field, input } from "@orumai/ui";
import * as Client from "@yielded/auth/Client";
import { Effect, Schema } from "effect";
import type { HtmlBuilder } from "foldkit/html";
import { Account, AuthApi } from "./auth-contract.ts";
import { clearReplicaCaches } from "./browser-replica-caches.ts";
import { authorizeCalendar } from "./calendar-cache.ts";
import {
  markBrowserSessionChanged,
  readSessionChange,
} from "./browser-session-change.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";
import { clearPushAfterSignOut } from "./push-browser.ts";

const publishSessionChange = Effect.sync(markBrowserSessionChanged);

const AuthClient = Client.make(AuthApi, { baseUrl: window.location.origin });

export const revalidateBrowserSession = Effect.tryPromise(async (signal) => {
  const epoch = readSessionChange();
  const response = await fetch("/api/me", {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  const account =
    response.status === 401 || response.status === 403
      ? null
      : response.ok
        ? Schema.decodeUnknownSync(Account)(await response.json())
        : undefined;
  if (account === undefined || signal.aborted || epoch !== readSessionChange())
    throw new Error("Account request failed");
  const applied = await authorizeCalendar(
    account?.id ?? null,
    epoch,
    Date.now(),
  ).catch(() => epoch === readSessionChange());
  if (!applied) throw new Error("Account request superseded");
  return account;
});

export const checkBrowserSession = revalidateBrowserSession.pipe(
  Effect.tap((account) => clearReplicaCaches(account?.id)),
);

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
  yield* publishSessionChange;
  const account = yield* checkBrowserSession.pipe(
    Effect.mapError(() => "Could not sign in. Try again."),
  );
  if (!account)
    return yield* Effect.fail("Could not start a session. Try again.");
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
      clearReplicaCaches(),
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
