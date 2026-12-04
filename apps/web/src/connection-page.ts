import { appName, workspacePath } from "@orumai/core";
import { cliConnectionPage } from "@orumai/core/cli-auth";
import { extensionConnectionPage } from "@orumai/core/extension-auth";
import { alert, button, spinner } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Runtime, Update } from "foldkit";
import type { Document, Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { Account, instanceOwnerId } from "./auth-contract.ts";
import {
  authorizationFromFragment,
  bitwardenSignInPath,
} from "./bitwarden-connection.ts";
import {
  checkBrowserSession,
  signIn,
  signInView,
  signOut,
} from "./browser-session.ts";
import * as CliLogin from "./cli-login.ts";
import * as ExtensionAccess from "./extension-access.ts";
import {
  mcpAuthorizePath,
  mcpLoginPath,
  mcpSwitchAccountQuery,
} from "./mcp-access-contract.ts";

const url = new URL(window.location.href);
const cli = url.pathname === cliConnectionPage ? CliLogin.initial(url) : null;
const extension =
  url.pathname === extensionConnectionPage
    ? ExtensionAccess.initial(url)
    : null;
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
const missingRequest = !cli && !extension?.approvalId && !bitwarden && !mcp;

const Model = Schema.Struct({
  account: Schema.NullOr(Account),
  phase: Schema.Literals(["checking", "unavailable", "ready"]),
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  cli: Schema.NullOr(CliLogin.Model),
  extension: Schema.NullOr(ExtensionAccess.Model),
});
type Model = typeof Model.Type;

const Message = defineMessageUnion({
  FinishedNavigation: {},
  RetriedSessionCheck: {},
  SessionCheckFailed: {},
  SubmittedSignIn: {},
  RequestedSignOut: {},
  LoadedAccount: { account: Schema.NullOr(Account) },
  RequestFailed: { error: Schema.String },
  Cli: { message: CliLogin.Message },
  Extension: { message: ExtensionAccess.Message },
});
type Message = typeof Message.Type;

const LoadAccount = Command.define("LoadConnectionAccount", {
  args: {},
  messages: [Message.LoadedAccount, Message.SessionCheckFailed],
  execute: () =>
    checkBrowserSession.pipe(
      Effect.map((account) => Message.LoadedAccount({ account })),
      Effect.catch(() => Effect.succeed(Message.SessionCheckFailed())),
    ),
});

const SignIn = Command.define("SignInToConnect", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    signIn.pipe(
      Effect.map((account) => {
        if (mcp) window.location.replace(mcpAuthorizePath);
        return Message.LoadedAccount({ account });
      }),
      Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
    ),
});

const SignOut = Command.define("SignOutToSwitchConnectionAccount", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    signOut.pipe(
      Effect.as(Message.LoadedAccount({ account: null })),
      Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
    ),
});

const ResumeBitwarden = Command.define("ResumeBitwardenApproval", {
  args: {},
  messages: [Message.FinishedNavigation],
  execute: () =>
    Effect.sync(() => {
      if (bitwarden) window.location.replace(bitwarden);
      return Message.FinishedNavigation();
    }),
});

const cliMessage = (message: typeof CliLogin.Message.Type) =>
  Message.Cli({ message });
const extensionMessage = (message: typeof ExtensionAccess.Message.Type) =>
  Message.Extension({ message });

const foldCli = Update.foldChild({
  update: CliLogin.update,
  read: (model: Model) => Option.fromNullishOr(model.cli),
  write: (model, cli) => ({ ...model, cli }),
  toParentMessage: cliMessage,
});
const foldExtension = Update.foldChild({
  update: ExtensionAccess.update,
  read: (model: Model) => Option.fromNullishOr(model.extension),
  write: (model, extension) => ({ ...model, extension }),
  toParentMessage: extensionMessage,
});

const init = (): Update.Return<Model, Message> => ({
  model: {
    account: null,
    phase: "checking",
    pending: false,
    error: null,
    cli,
    extension,
  },
  commands: missingRequest ? [] : [LoadAccount({})],
});

const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    FinishedNavigation: () => ({ model }),
    RetriedSessionCheck: () => ({
      model: { ...model, phase: "checking" },
      commands: [LoadAccount({})],
    }),
    SessionCheckFailed: () => ({ model: { ...model, phase: "unavailable" } }),
    SubmittedSignIn: () =>
      model.pending
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignIn({})],
          },
    RequestedSignOut: () =>
      model.pending
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignOut({})],
          },
    LoadedAccount: ({ account }) => {
      const theme = account?.theme ?? "system";
      if (theme === "system") delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = theme;
      const next: Model = {
        ...model,
        account,
        phase: "ready",
        pending: false,
        error: null,
      };
      if (account && next.cli)
        return foldCli(next, CliLogin.Message.Requested());
      if (bitwarden && account?.id === instanceOwnerId)
        return { model: next, commands: [ResumeBitwarden({})] };
      return { model: next };
    },
    RequestFailed: ({ error }) => ({
      model: { ...model, pending: false, error },
    }),
    Cli: ({ message }) => foldCli(model, message),
    Extension: ({ message }) => foldExtension(model, message),
  });

const card = (
  title: string,
  content: Html[],
  h: HtmlBuilder<Message>,
  account?: string,
): Document => ({
  title: `${title} · ${appName}`,
  body: h.main(
    [h.Class("connection-page")],
    [
      h.article(
        [h.Class("connection-card"), h.AriaLabelledBy("connection-title")],
        [
          h.header(
            [],
            [
              h.p([h.Class("connection-brand")], [appName]),
              h.h1([h.Id("connection-title")], [title]),
            ],
          ),
          ...(account
            ? [
                h.p(
                  [h.Class("connection-account")],
                  ["Signed in as ", h.strong([], [account])],
                ),
              ]
            : []),
          ...content,
        ],
      ),
    ],
  ),
});

const backToOrumai = (h: HtmlBuilder<Message>) =>
  h.a([h.Href(workspacePath)], ["Back to Orumai"]);

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  if (missingRequest)
    return card(
      "Start a new connection",
      [
        h.p([], ["Open a new request from the client you want to connect."]),
        backToOrumai(h),
      ],
      h,
    );
  const title = `Connect ${client}`;
  if (model.phase === "checking")
    return card(title, [spinner("Checking your session…", h)], h);
  if (model.phase === "unavailable")
    return card(
      title,
      [
        h.p([h.Role("alert")], ["Could not check your session."]),
        button(
          { onClick: Message.RetriedSessionCheck(), children: ["Retry"] },
          h,
        ),
      ],
      h,
    );
  const { account } = model;
  if (!account)
    return card(
      `Sign in to connect ${client}`,
      [signInView(model, Message.SubmittedSignIn(), h)],
      h,
    );

  if (model.cli)
    return card(
      "Connect the Orumai CLI",
      [
        h.submodel({
          slotId: "cli",
          view: CliLogin.view,
          model: model.cli,
          toParentMessage: cliMessage,
        }),
      ],
      h,
      account.email,
    );
  if (model.extension) {
    const vault = model.extension.scope === "vault-read";
    if (vault && account.id !== instanceOwnerId)
      return card(
        "Connect the Orumai extension",
        [
          h.p([], ["Vault access is unavailable for this account."]),
          backToOrumai(h),
        ],
        h,
        account.email,
      );
    return card(
      vault ? "Connect the Orumai extension to your vault" : title,
      [
        h.submodel({
          slotId: "extension",
          view: ExtensionAccess.view,
          model: model.extension,
          viewInputs: {
            scope:
              model.extension.scope ??
              (account.id === instanceOwnerId ? "links-and-vault" : "links"),
          },
          toParentMessage: extensionMessage,
        }),
      ],
      h,
      account.email,
    );
  }
  if (bitwarden)
    return card(
      title,
      account.id === instanceOwnerId
        ? [spinner("Opening Bitwarden approval…", h)]
        : [
            h.p([], ["Bitwarden access is unavailable for this account."]),
            backToOrumai(h),
          ],
      h,
      account.email,
    );
  if (switchingMcpAccount)
    return card(
      "Switch accounts for Codex",
      [
        h.p(
          [],
          [
            "Sign out of Orumai, then sign in with the account you want to connect.",
          ],
        ),
        alert(
          { message: model.error, severity: "error", announcement: "alert" },
          h,
        ),
        h.div(
          [h.Class("connection-actions")],
          [
            button(
              {
                disabled: model.pending,
                focusableWhenDisabled: true,
                onClick: Message.RequestedSignOut(),
                children: [
                  model.pending
                    ? "Signing out…"
                    : "Sign out to switch accounts",
                ],
              },
              h,
            ),
            h.a([h.Href(mcpAuthorizePath)], ["Continue with this account"]),
          ],
        ),
      ],
      h,
      account.email,
    );
  return card(
    title,
    [
      h.a(
        [
          h.Href(mcpAuthorizePath),
          h.Class("connection-button connection-primary"),
        ],
        ["Continue to approval"],
      ),
    ],
    h,
    account.email,
  );
};

Runtime.run(
  Runtime.makeApplication({
    Model,
    init,
    update,
    view,
    container: document.getElementById("root"),
  }),
);
