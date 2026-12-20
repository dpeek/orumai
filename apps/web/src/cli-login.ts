import { workspacePath } from "@orumai/core";
import {
  CliRequestedScopes,
  CliLoginApproval,
  CliLoginId,
  cliLinkScopes,
  cliLoginQuery,
  cliLoginPath,
  taskRunnerScope,
} from "@orumai/core/cli-auth";
import { linksReadScope } from "@orumai/core/links";
import { mailImportScope } from "@orumai/core/mail-import";
import { alert, buttonElement as button, spinner } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

export const requestId = (url: URL) => {
  const id = url.searchParams.get(cliLoginQuery);
  return Schema.is(CliLoginId)(id) ? id : null;
};

const Model = Schema.Struct({
  approval: Schema.NullOr(CliLoginApproval),
  decision: Schema.NullOr(Schema.Boolean),
  pending: Schema.Boolean,
  expired: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const Message = UiSchema.TaggedEnum({
  Requested: {},
  Decided: { approve: Schema.Boolean },
  Loaded: { approval: CliLoginApproval },
  Finished: { approved: Schema.Boolean },
  Expired: {},
  Failed: { error: Schema.String },
});

const failure = (error: string) => Effect.succeed(Message.Failed({ error }));
const unavailable =
  "This CLI login request is no longer available. Run oru auth login again.";

const Load = Command.make(
  "LoadCliLogin",
  { args: { id: CliLoginId } },
  ({ id }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${cliLoginPath}/${id}`, {
        cache: "no-store",
        signal,
      });
      if (response.status === 410) return Message.Expired();
      if (!response.ok) throw new Error("Could not load CLI login");
      return Message.Loaded({
        approval: Schema.decodeUnknownSync(CliLoginApproval)(
          await response.json(),
        ),
      });
    }).pipe(
      Effect.catch(() =>
        failure("Could not load the CLI login request. Try again."),
      ),
    ),
);

const Decide = Command.make(
  "DecideCliLogin",
  {
    args: {
      id: CliLoginId,
      approve: Schema.Boolean,
      scopes: CliRequestedScopes,
    },
  },
  ({ id, approve, scopes }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${cliLoginPath}/${id}`, {
        method: "POST",
        headers: {
          "x-effect-auth-csrf": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify(approve ? { approve, scopes } : { approve }),
        signal,
      });
      if (response.status === 410) return Message.Expired();
      if (response.status === 401)
        return Message.Failed({
          error: "Your session expired. Reload the page to sign in.",
        });
      if (response.status !== 204)
        throw new Error("Could not respond to CLI login");
      const url = new URL(window.location.href);
      if (url.searchParams.get(cliLoginQuery) === id) {
        url.searchParams.delete(cliLoginQuery);
        window.history.replaceState(null, "", url);
      }
      return Message.Finished({ approved: approve });
    }).pipe(
      Effect.catch(() =>
        failure(
          "Could not confirm your response. Check your terminal before retrying.",
        ),
      ),
    ),
);

export const CliLogin = Html.component({
  name: "CliLogin",
  props: Schema.Struct({ id: CliLoginId }),
  model: Model,
  message: Message,
}).make({
  init: ($) =>
    $.set({
      approval: null,
      decision: null,
      pending: true,
      expired: false,
      error: null,
    }).run(Load.make({ id: $.props.id })),
  update: {
    Requested: ($) =>
      $.model.pending
        ? $.model
        : $.evolve({ pending: true, error: null }).run(
            Load.make({ id: $.props.id }),
          ),
    Decided: ($, { approve }) => {
      const { pending, approval, decision } = $.model;
      if (pending || !approval || decision !== null) return $.model;
      return $.evolve({ pending: true, error: null }).run(
        Decide.make({
          id: $.props.id,
          approve,
          scopes: approval.scopes ?? cliLinkScopes,
        }),
      );
    },
    Loaded: ($, { approval }) => $.evolve({ approval, pending: false }),
    Finished: ($, { approved }) =>
      $.evolve({ decision: approved, pending: false }),
    Expired: ($) => $.evolve({ expired: true, pending: false }),
    Failed: ($, { error }) => $.evolve({ pending: false, error }),
  },
  view: (h, model) => {
    const back = h.a.attr("href", workspacePath).children("Back to Orumai");
    if (model.decision !== null)
      return h.div(
        h.p
          .attr("role", "status")
          .children(
            model.decision
              ? "Approved. Return to your terminal to finish."
              : "CLI login declined.",
          ),
        back,
      );
    if (model.expired)
      return h.div(
        alert(
          { message: unavailable, severity: "error", announcement: "alert" },
          h,
        ),
        back,
      );
    const error = alert(
      { message: model.error, severity: "error", announcement: "alert" },
      h,
    );
    if (!model.approval)
      return model.pending
        ? spinner("Loading approval request…", h)
        : h.div(
            error,
            button(h, { onPress: Message.Requested() }).children("Retry"),
          );

    const { label, code, scopes = cliLinkScopes } = model.approval;
    return h.div(
      h.p("Device ", h.strong(label)),
      h.section
        .attr("aria-labelledby", "connection-permissions")
        .children(
          h.h2.id("connection-permissions").children("Requested access"),
          h.ul
            .class("connection-permissions")
            .children(
              scopes.some((scope) => scope === linksReadScope) &&
                h.li("Read, save, and delete links until access is revoked."),
              scopes.some((scope) => scope === taskRunnerScope) &&
                h.li(
                  "Run tasks, read projects and screenshots, manage tasks, and create tags until access is revoked.",
                ),
              scopes.some((scope) => scope === mailImportScope) &&
                h.li(
                  "Import mail, read import receipts, and mark eligible imported conversations complete for 24 hours.",
                ),
            ),
        ),
      h.p(
        "Connect only if you started this login and this code matches your terminal.",
      ),
      h.code.class("connection-code").children(code),
      error,
      h.div.class("connection-actions").children(
        button(h, {
          variant: "outline",
          props: { disabled: model.pending },
          onPress: Message.Decided({ approve: false }),
        }).children("Decline"),
        button(h, {
          props: { disabled: model.pending, focusableWhenDisabled: true },
          onPress: Message.Decided({ approve: true }),
        }).children(model.pending ? "Responding…" : "Connect CLI"),
      ),
    );
  },
});
