import { workspacePath } from "@orumai/core";
import { alert, button, spinner } from "@orumai/ui";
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
import { Effect, Schema } from "effect";
import { Command, Submodel, type Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";

export const Model = Schema.Struct({
  id: CliLoginId,
  approval: Schema.NullOr(CliLoginApproval),
  decision: Schema.NullOr(Schema.Boolean),
  pending: Schema.Boolean,
  expired: Schema.Boolean,
  error: Schema.String,
});
type Model = typeof Model.Type;

export function initial(url: URL): Model | null {
  const id = url.searchParams.get(cliLoginQuery);
  return Schema.is(CliLoginId)(id)
    ? {
        id,
        approval: null,
        decision: null,
        pending: false,
        expired: false,
        error: "",
      }
    : null;
}

export const Message = defineMessageUnion({
  Requested: {},
  Decided: { approve: Schema.Boolean },
  Loaded: { approval: CliLoginApproval },
  Finished: { approved: Schema.Boolean },
  Expired: {},
  Failed: { error: Schema.String },
});
type Message = typeof Message.Type;

const failure = (error: string) => Effect.succeed(Message.Failed({ error }));
const unavailable =
  "This CLI login request is no longer available. Run oru auth login again.";

const Load = Command.define("LoadCliLogin", {
  args: { id: CliLoginId },
  messages: [Message.Loaded, Message.Expired, Message.Failed],
  execute: ({ id }) =>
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
});

const Decide = Command.define("DecideCliLogin", {
  args: { id: CliLoginId, approve: Schema.Boolean, scopes: CliRequestedScopes },
  messages: [Message.Finished, Message.Expired, Message.Failed],
  execute: ({ id, approve, scopes }) =>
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
});

export const update = (model: Model, message: Message) => {
  const pending = { ...model, pending: true, error: "" };
  return Message.match<Update.Return<Model, Message>>(message, {
    Requested: () =>
      model.pending
        ? { model }
        : { model: pending, commands: [Load({ id: model.id })] },
    Decided: ({ approve }) =>
      model.pending || !model.approval || model.decision !== null
        ? { model }
        : {
            model: pending,
            commands: [
              Decide({
                id: model.id,
                approve,
                scopes: model.approval.scopes ?? cliLinkScopes,
              }),
            ],
          },
    Loaded: ({ approval }) => ({
      model: { ...model, approval, pending: false },
    }),
    Finished: ({ approved }) => ({
      model: { ...model, decision: approved, pending: false },
    }),
    Expired: () => ({ model: { ...model, expired: true, pending: false } }),
    Failed: ({ error }) => ({ model: { ...model, pending: false, error } }),
  });
};

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const back = h.a([h.Href(workspacePath)], ["Back to Orumai"]);
  if (model.decision !== null)
    return h.div(
      [],
      [
        h.p(
          [h.Role("status")],
          [
            model.decision
              ? "Approved. Return to your terminal to finish."
              : "CLI login declined.",
          ],
        ),
        back,
      ],
    );
  if (model.expired)
    return h.div(
      [],
      [
        alert(
          { message: unavailable, severity: "error", announcement: "alert" },
          h,
        ),
        back,
      ],
    );
  if (!model.approval)
    return model.pending
      ? spinner("Loading approval request…", h)
      : h.div(
          [],
          [
            alert(
              {
                message: model.error,
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
            button({ onClick: Message.Requested(), children: ["Retry"] }, h),
          ],
        );

  const { label, code, scopes = cliLinkScopes } = model.approval;
  const permissions = [
    ...(scopes.some((scope) => scope === linksReadScope)
      ? ["Read, save, and delete links until access is revoked."]
      : []),
    ...(scopes.some((scope) => scope === taskRunnerScope)
      ? [
          "Run tasks, read projects and screenshots, manage tasks, and create tags until access is revoked.",
        ]
      : []),
    ...(scopes.some((scope) => scope === mailImportScope)
      ? [
          "Import mail, read import receipts, and mark eligible imported conversations complete for 24 hours.",
        ]
      : []),
  ];

  return h.div(
    [],
    [
      h.p([], ["Device ", h.strong([], [label])]),
      h.section(
        [h.AriaLabelledBy("connection-permissions")],
        [
          h.h2([h.Id("connection-permissions")], ["Requested access"]),
          h.ul(
            [h.Class("connection-permissions")],
            permissions.map((permission) => h.li([], [permission])),
          ),
        ],
      ),
      h.p(
        [],
        [
          "Connect only if you started this login and this code matches your terminal.",
        ],
      ),
      h.code([h.Class("connection-code")], [code]),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      h.div(
        [h.Class("connection-actions")],
        [
          button(
            {
              variant: "outline",
              disabled: model.pending,
              onClick: Message.Decided({ approve: false }),
              children: ["Decline"],
            },
            h,
          ),
          button(
            {
              disabled: model.pending,
              focusableWhenDisabled: true,
              onClick: Message.Decided({ approve: true }),
              children: [model.pending ? "Responding…" : "Connect CLI"],
            },
            h,
          ),
        ],
      ),
    ],
  );
});
