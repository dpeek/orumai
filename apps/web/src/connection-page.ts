import { appName, workspacePath } from "@orumai/core";
import { cliConnectionPage } from "@orumai/core/cli-auth";
import { extensionConnectionPage } from "@orumai/core/extension-auth";
import {
  alert,
  button,
  buttonClassName,
  fieldClassNames,
  inputClassName,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlHead } from "effect/ui/html";
import { Account, instanceOwnerId } from "./auth-contract.ts";
import {
  authorizationFromFragment,
  bitwardenSignInPath,
} from "./bitwarden-connection.ts";
import {
  checkBrowserSession,
  signIn,
  signInFormId,
  signOut,
} from "./browser-session.ts";
import { CliLogin, requestId } from "./cli-login.ts";
import {
  ExtensionAccess,
  request as extensionRequest,
} from "./extension-access.ts";
import {
  mcpAuthorizePath,
  mcpLoginPath,
  mcpSwitchAccountQuery,
} from "./mcp-access-contract.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";

const url = new URL(window.location.href);
const cli = url.pathname === cliConnectionPage ? requestId(url) : null;
const extension =
  url.pathname === extensionConnectionPage ? extensionRequest(url) : null;
const bitwarden =
  url.pathname === bitwardenSignInPath ? authorizationFromFragment(url) : null;
const mcp = url.pathname === mcpLoginPath;
const switchingMcpAccount =
  mcp && url.searchParams.get(mcpSwitchAccountQuery) === "1";
const client = cli
  ? "the Orumai CLI"
  : extension
    ? "the Orumai extension"
    : bitwarden
      ? "Bitwarden"
      : "Codex";
const missingRequest = !cli && !extension && !bitwarden && !mcp;

const Model = Schema.Struct({
  account: Schema.NullOr(Account),
  phase: Schema.Literals(["checking", "unavailable", "ready"]),
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  RetriedSessionCheck: {},
  SessionCheckFailed: {},
  SubmittedSignIn: {},
  RequestedSignOut: {},
  LoadedAccount: { account: Schema.NullOr(Account) },
  RequestFailed: { error: Schema.String },
});
type Message = typeof Message.Type;

const LoadAccount = Command.make("LoadConnectionAccount", {}, () =>
  checkBrowserSession.pipe(
    Effect.map((account) => Message.LoadedAccount({ account })),
    Effect.catch(() => Effect.succeed(Message.SessionCheckFailed())),
  ),
);

const SignIn = Command.make("SignInToConnect", {}, () =>
  signIn.pipe(
    Effect.map((account) => {
      if (mcp) window.location.replace(mcpAuthorizePath);
      return Message.LoadedAccount({ account });
    }),
    Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
  ),
);

const SignOut = Command.make("SignOutToSwitchConnectionAccount", {}, () =>
  signOut.pipe(
    Effect.as(Message.LoadedAccount({ account: null })),
    Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
  ),
);

const ResumeBitwarden = Command.make("ResumeBitwardenApproval", {}, () =>
  Effect.sync(() => {
    if (bitwarden) window.location.replace(bitwarden);
  }),
);

const title = (model: Model) => {
  if (missingRequest) return "Start a new connection";
  if (model.phase === "ready") {
    if (!model.account) return `Sign in to connect ${client}`;
    if (switchingMcpAccount) return "Switch accounts for Codex";
    if (
      extension?.scope === "vault-read" &&
      model.account.id === instanceOwnerId
    )
      return "Connect the Orumai extension to your vault";
  }
  return `Connect ${client}`;
};

const signInField = (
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

const signInView = (h: Html.H<Message>, model: Model) =>
  h.form
    .attrs({ id: signInFormId, method: "post" })
    .on("submit", Message.SubmittedSignIn(), { preventDefault: "always" })
    .children(
      signInField(h, "email", "Email"),
      signInField(h, "password", "Password"),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      button(h, {
        props: {
          type: model.pending ? "button" : "submit",
          disabled: model.pending,
          focusableWhenDisabled: true,
        },
      }).children(model.pending ? "Signing in…" : "Sign in"),
      h.a.attr("href", forgotPasswordPage).children("Forgot password?"),
    );

const pageBody = (h: Html.H<Message>, model: Model) => {
  const back = h.a.attr("href", workspacePath).children("Back to Orumai");
  if (missingRequest)
    return [
      h.p("Open a new request from the client you want to connect."),
      back,
    ];
  if (model.phase === "checking") return spinner("Checking your session…", h);
  if (model.phase === "unavailable")
    return [
      h.p.attr("role", "alert").children("Could not check your session."),
      button(h, { onPress: Message.RetriedSessionCheck() }).children("Retry"),
    ];

  const { account } = model;
  if (!account) return signInView(h, model);
  const owner = account.id === instanceOwnerId;
  if (cli) return CliLogin(h, { key: cli, props: { id: cli } });
  if (extension) {
    if (extension.scope === "vault-read" && !owner)
      return [h.p("Vault access is unavailable for this account."), back];
    return ExtensionAccess(h, {
      key: extension.id,
      props: {
        id: extension.id,
        scope: extension.scope ?? (owner ? "links-and-vault" : "links"),
      },
    });
  }
  if (bitwarden)
    return owner
      ? spinner("Opening Bitwarden approval…", h)
      : [h.p("Bitwarden access is unavailable for this account."), back];
  if (switchingMcpAccount)
    return [
      h.p(
        "Sign out of Orumai, then sign in with the account you want to connect.",
      ),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      h.div.class("connection-actions").children(
        button(h, {
          props: { disabled: model.pending, focusableWhenDisabled: true },
          onPress: Message.RequestedSignOut(),
        }).children(
          model.pending ? "Signing out…" : "Sign out to switch accounts",
        ),
        h.a
          .attr("href", mcpAuthorizePath)
          .children("Continue with this account"),
      ),
    ];
  return h.a
    .class(buttonClassName({}))
    .attrs({ href: mcpAuthorizePath, "data-slot": "button" })
    .children("Continue to approval");
};

const ConnectionPage = Html.component({
  name: "ConnectionPage",
  model: Model,
  message: Message,
}).make({
  init: ($) => {
    const model: Model = {
      account: null,
      phase: "checking",
      pending: false,
      error: null,
    };
    return missingRequest ? model : $.set(model).run(LoadAccount.make());
  },
  update: {
    RetriedSessionCheck: ($) =>
      $.evolve({ phase: "checking" }).run(LoadAccount.make()),
    SessionCheckFailed: ($) => $.evolve({ phase: "unavailable" }),
    SubmittedSignIn: ($) =>
      $.model.pending
        ? $.model
        : $.evolve({ pending: true, error: null }).run(SignIn.make()),
    RequestedSignOut: ($) =>
      $.model.pending
        ? $.model
        : $.evolve({ pending: true, error: null }).run(SignOut.make()),
    LoadedAccount: ($, { account }) => {
      const next = $.evolve({
        account,
        phase: "ready",
        pending: false,
        error: null,
      });
      return bitwarden && account?.id === instanceOwnerId
        ? next.run(ResumeBitwarden.make().pipe(Command.asNoop))
        : next;
    },
    RequestFailed: ($, { error }) => $.evolve({ pending: false, error }),
  },
  head: ({ model }) => [
    Head.title(`${title(model)} · ${appName}`),
    ...(model.account && model.account.theme !== "system"
      ? [HtmlHead.htmlData("data-theme", model.account.theme)]
      : []),
  ],
  view: (h, model) =>
    h.main.class("connection-page").children(
      h.article
        .class("connection-card")
        .attr("aria-labelledby", "connection-title")
        .children(
          h.header(
            h.p.class("connection-brand").children(appName),
            h.h1.id("connection-title").children(title(model)),
          ),
          model.account?.email &&
            h.p
              .class("connection-account")
              .children("Signed in as ", h.strong(model.account.email)),
          pageBody(h, model),
        ),
    ),
});

const container = document.getElementById("root");
if (container)
  BrowserHost.mount(ConnectionPage, {}, container).pipe(
    Layer.launch,
    Effect.runFork,
  );
