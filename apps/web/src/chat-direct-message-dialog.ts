import { Dialog, alert, button, field, input, item } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import {
  ChatDirectMessageLookup,
  ChatDirectRecipient,
  chatDirectMessageLookupApi,
  chatPeopleSearchLimit,
} from "./chat-contract.ts";

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  email: Schema.String,
  request: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Struct({ recipient: ChatDirectMessageLookup })),
  error: Schema.Boolean,
  selected: Schema.Boolean,
});
type Model = typeof Model.Type;

export const initial: Model = {
  dialog: Dialog.init({ id: "chat-direct-message" }),
  email: "",
  request: null,
  result: null,
  error: false,
  selected: false,
};

export const Message = defineMessageUnion({
  Opened: {},
  GotDialogMessage: { message: Dialog.Message },
  Edited: { email: Schema.String },
  Submitted: {},
  Resolved: { request: Schema.String, recipient: ChatDirectMessageLookup },
  Failed: { request: Schema.String },
  Selected: {},
});
type Message = typeof Message.Type;

export const OutMessage = defineMessageUnion({
  SelectedRecipient: { recipient: ChatDirectRecipient },
});
type OutMessage = typeof OutMessage.Type;

const lookup = Command.define("LookupChatDirectRecipient", {
  args: { email: Schema.String, request: Schema.String },
  messages: [Message.Resolved, Message.Failed],
  execute: ({ email, request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(chatDirectMessageLookupApi, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify({ email }),
        signal,
      });
      if (!response.ok) throw new Error("Account lookup failed");
      const recipient = Schema.decodeUnknownSync(ChatDirectMessageLookup)(
        await response.json(),
      );
      return Message.Resolved({ request, recipient });
    }).pipe(Effect.orElseSucceed(() => Message.Failed({ request }))),
});

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const update = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if ("request" in message && model.request !== message.request)
    return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      Opened: () => foldDialog(model, Dialog.Message.RequestedOpen()),
      GotDialogMessage: ({ message }) => {
        const next = foldDialog(model, message);
        switch (message._tag) {
          case "CompletedCloseDialog": {
            const recipient = model.selected && model.result?.recipient;
            return {
              ...next,
              model: { ...initial, dialog: next.model.dialog },
              ...(recipient
                ? { outMessage: OutMessage.SelectedRecipient({ recipient }) }
                : {}),
            };
          }
          case "FailedShowDialog":
          case "FailedAcquireResources":
          case "Unmounted":
            return {
              ...next,
              model: { ...initial, dialog: next.model.dialog },
            };
          default:
            return next;
        }
      },
      Edited: ({ email }) => ({
        model: { ...model, email, request: null, result: null, error: false },
      }),
      Submitted: () => {
        const email = model.email.trim();
        if (!model.dialog.isOpen || model.request || !email) return { model };
        const request = crypto.randomUUID();
        return {
          model: { ...model, request, result: null, error: false },
          commands: [lookup({ email, request })],
        };
      },
      Resolved: ({ recipient }) => ({
        model: { ...model, request: null, result: { recipient } },
      }),
      Failed: () => ({ model: { ...model, request: null, error: true } }),
      Selected: () =>
        model.result?.recipient
          ? foldDialog(
              { ...model, selected: true },
              Dialog.Message.RequestedClose(),
            )
          : { model },
    },
  );
};

export const view = Submodel.defineView<Model, Message, object>(
  (model, _inputs, h) => {
    const recipient = model.result?.recipient;
    return Dialog.view(
      {
        model: model.dialog,
        title: "New direct message",
        toParentMessage: toDialogMessage,
        content: (initialFocus) =>
          h.div(
            [h.Class("chat-channel-editor")],
            [
              h.form(
                [h.Class("chat-channel-form"), h.OnSubmit(Message.Submitted())],
                [
                  field(
                    "Account email",
                    input(
                      [
                        ...initialFocus,
                        h.Required(true),
                        h.InputMode("email"),
                        h.Autocomplete("off"),
                        h.Maxlength(chatPeopleSearchLimit),
                        h.Value(model.email),
                        h.OnInput((email) => Message.Edited({ email })),
                      ],
                      h,
                    ),
                    h,
                  ),
                  button(
                    {
                      size: "sm",
                      type: "submit",
                      disabled: model.request !== null || !model.email.trim(),
                      focusableWhenDisabled: true,
                      children: ["Search"],
                    },
                    h,
                  ),
                ],
              ),
              alert(
                {
                  message: model.error
                    ? "Could not look up the account. Try again."
                    : null,
                  severity: "error",
                  announcement: "alert",
                },
                h,
              ),
              recipient
                ? item(
                    {
                      key: recipient.id,
                      title: recipient.name || recipient.email,
                      ...(recipient.name
                        ? { description: h.span([], [recipient.email]) }
                        : {}),
                      action: button(
                        {
                          size: "sm",
                          variant: "outline",
                          onClick: Message.Selected(),
                          children: ["Open conversation"],
                        },
                        h,
                      ),
                    },
                    h,
                  )
                : model.result
                  ? h.p([h.Role("status")], ["No matching account."])
                  : h.empty,
            ],
          ),
      },
      h,
    );
  },
);
