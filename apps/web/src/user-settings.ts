import { alert, button, Dialog, item, itemGroup, spinner } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import {
  disablePilotPath,
  PlatformUsers,
  usersPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";
import { instanceOwnerId } from "./auth-contract.ts";
import { profileAvatar } from "./people.ts";

export const Model = Schema.Struct({
  users: Schema.NullOr(PlatformUsers),
  request: Schema.NullOr(Schema.String),
  selectedId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  dialog: Dialog.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  users: null,
  request: null,
  selectedId: null,
  error: null,
  loadError: null,
  status: null,
  dialog: Dialog.init({ id: "disable-platform-account" }),
};

export const Message = defineMessageUnion({
  Requested: {},
  Left: {},
  RequestedDisable: { id: Schema.String },
  ConfirmedDisable: {},
  GotDialogMessage: { message: Dialog.Message },
  Loaded: {
    request: Schema.String,
    users: Schema.NullOr(PlatformUsers),
    error: Schema.NullOr(Schema.String),
  },
  Finished: { request: Schema.String, error: Schema.NullOr(Schema.String) },
  MountedAvatar: {},
  Focused: {},
});
type Message = typeof Message.Type;

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const load = Command.define("LoadPlatformUsers", {
  args: { request: Schema.String },
  messages: [Message.Loaded],
  execute: ({ request }) =>
    adminRequest(
      usersPath,
      "Could not load users. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(PlatformUsers)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (users) => Message.Loaded({ request, users, error: null }),
        onFailure: (error) => Message.Loaded({ request, users: null, error }),
      }),
    ),
});

const disable = Command.define("DisablePilotAccount", {
  args: { request: Schema.String, accountId: Schema.String },
  messages: [Message.Finished],
  execute: ({ request, accountId }) =>
    adminRequest(
      disablePilotPath,
      "Could not disable the account. Try again.",
      async () => null,
      {
        method: "POST",
        body: { accountId },
      },
    ).pipe(
      Effect.match({
        onSuccess: () => Message.Finished({ request, error: null }),
        onFailure: (error) => Message.Finished({ request, error }),
      }),
    ),
});

const focusUsers = Command.define("FocusPlatformUsers", {
  messages: [Message.Focused],
  execute: focus("#platform-users", { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const reload = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, loadError: null },
    commands: [load({ request })],
  };
};

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  if ("request" in message && message.request !== model.request)
    return { model };
  return Message.match<Update.Return<Model, Message>>(message, {
    Requested: () => (model.request ? { model } : reload(model)),
    Left: () => ({
      ...foldDialog(model, Dialog.Message.Unmounted()),
      model: initial,
    }),
    RequestedDisable: ({ id }) =>
      model.request ||
      model.selectedId ||
      !model.users?.some((user) => user.id === id && user.canDisable)
        ? { model }
        : foldDialog(
            { ...model, selectedId: id, error: null, status: null },
            Dialog.Message.RequestedOpen(),
          ),
    ConfirmedDisable: () => {
      if (model.request || !model.dialog.isOpen || !model.selectedId)
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request },
        commands: [disable({ request, accountId: model.selectedId })],
      };
    },
    GotDialogMessage: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request ? { model } : foldDialog(model, message);
        case "CompletedCloseDialog":
          return {
            model: { ...model, selectedId: null },
            ...(model.status || model.error
              ? { commands: [focusUsers()] }
              : {}),
          };
        case "Unmounted":
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, selectedId: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    Loaded: ({ users, error }) => ({
      model: { ...model, users, request: null, loadError: error },
    }),
    Finished: ({ error }) =>
      Update.combine(
        {
          ...model,
          request: null,
          error,
          status: error ? null : "Account disabled.",
        },
        [(next) => foldDialog(next, Dialog.Message.RequestedClose()), reload],
      ),
    MountedAvatar: () => ({ model }),
    Focused: () => ({ model }),
  });
};

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const selected = model.users?.find(({ id }) => id === model.selectedId);
  const busy = model.request !== null;
  return h.section(
    [
      h.Id("platform-users"),
      h.Class("settings-section"),
      h.AriaLabel("Platform users"),
      h.Tabindex(-1),
    ],
    [
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      alert(
        { message: model.status, severity: "success", announcement: "status" },
        h,
      ),
      ...(model.loadError
        ? [
            alert(
              {
                message: model.loadError,
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
            h.div(
              [],
              [
                button(
                  {
                    variant: "outline",
                    onClick: Message.Requested(),
                    children: ["Retry loading users"],
                  },
                  h,
                ),
              ],
            ),
          ]
        : !model.users
          ? [
              h.div(
                [h.Class("settings-loading")],
                [spinner("Loading users…", h)],
              ),
            ]
          : [
              itemGroup(
                model.users.map(
                  ({ id, email, active, canDisable, profile }) => {
                    const label = email ?? "No sign-in email";
                    const status = active ? "Active" : "Disabled";
                    return item(
                      {
                        key: id,
                        title: label,
                        description: h.span(
                          [],
                          [
                            id === instanceOwnerId
                              ? `Owner · ${status}`
                              : status,
                          ],
                        ),
                        media: profileAvatar(h, profile, email ?? "", {
                          imageMounted: Message.MountedAvatar(),
                        }),
                        ...(canDisable
                          ? {
                              action: button(
                                {
                                  size: "sm",
                                  variant: "outline",
                                  disabled: busy,
                                  ariaLabel: `Disable account for ${label}`,
                                  onClick: Message.RequestedDisable({ id }),
                                  children: ["Disable account"],
                                },
                                h,
                              ),
                            }
                          : {}),
                      },
                      h,
                    );
                  },
                ),
                h,
              ),
            ]),
      Dialog.view(
        {
          model: model.dialog,
          title: "Disable account?",
          alertDescription: `${selected?.email ?? "This user"} will lose access. Their sessions and connected credentials will be revoked.`,
          toParentMessage: toDialogMessage,
          content: (initialFocus) =>
            h.form(
              [h.OnSubmit(Message.ConfirmedDisable())],
              [
                Dialog.footer(
                  [
                    button(
                      {
                        variant: "outline",
                        disabled: busy,
                        attributes: initialFocus,
                        onClick: toDialogMessage(
                          Dialog.Message.RequestedClose(),
                        ),
                        children: ["Cancel"],
                      },
                      h,
                    ),
                    button(
                      {
                        type: "submit",
                        variant: "destructive",
                        disabled: busy,
                        focusableWhenDisabled: true,
                        children: [busy ? "Disabling…" : "Disable account"],
                      },
                      h,
                    ),
                  ],
                  h,
                ),
              ],
            ),
        },
        h,
      ),
    ],
  );
});
