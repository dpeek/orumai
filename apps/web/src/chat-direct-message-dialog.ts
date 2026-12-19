import {
  ModalDialog,
  alert,
  button,
  field,
  inputClassName,
  item,
} from "@orumai/ui/effect";
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { ChatStep } from "./chat.ts";
import {
  ChatDirectMessageLookup,
  ChatDirectRecipient,
  chatDirectMessageLookupApi,
  chatPeopleSearchLimit,
} from "./chat-contract.ts";

export const Model = Schema.Struct({
  open: Schema.Boolean,
  triggerId: Schema.String,
  email: Schema.String,
  request: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Struct({ recipient: ChatDirectMessageLookup })),
  error: Schema.Boolean,
  selected: Schema.Boolean,
});
type Model = typeof Model.Type;

export const dialogId = "chat-direct-message";
export const createTrigger = "chat-create-direct-message";
export const findTrigger = "chat-find-account";

export const initial: Model = {
  open: false,
  triggerId: createTrigger,
  email: "",
  request: null,
  result: null,
  error: false,
  selected: false,
};

export const Message = UiSchema.TaggedEnum({
  Opened: { triggerId: Schema.String },
  Dismissed: {},
  Closed: {},
  SessionExpired: {},
  Edited: { email: Schema.String },
  Submitted: {},
  Resolved: { request: Schema.String, recipient: ChatDirectMessageLookup },
  Failed: { request: Schema.String },
  Selected: {},
});
type Message = typeof Message.Type;

export const OutMessage = UiSchema.TaggedEnum({
  SelectedRecipient: { recipient: ChatDirectRecipient },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

const Lookup = Command.make(
  "LookupChatDirectRecipient",
  { args: { email: Schema.String, request: Schema.String } },
  ({ email, request }) =>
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
      if (response.status === 401) return Message.SessionExpired();
      if (!response.ok) throw new Error("Account lookup failed");
      const recipient = Schema.decodeUnknownSync(ChatDirectMessageLookup)(
        await response.json(),
      );
      return Message.Resolved({ request, recipient });
    }).pipe(Effect.orElseSucceed(() => Message.Failed({ request }))),
);

export const update = (
  model: Model,
  message: Message,
): ChatStep<Model, Message, OutMessage> => {
  if ("request" in message && model.request !== message.request)
    return { model };
  return Message.match(message, {
    Opened: ({ triggerId }) => ({
      model: { ...initial, open: true, triggerId },
    }),
    Dismissed: () => ({ model: { ...model, request: null, open: false } }),
    Closed: () => {
      if (model.open) return { model };
      const recipient = model.selected && model.result?.recipient;
      return {
        model: initial,
        ...(recipient
          ? { event: OutMessage.SelectedRecipient({ recipient }) }
          : {}),
      };
    },
    SessionExpired: () => ({
      model: initial,
      event: OutMessage.SessionExpired(),
    }),
    Edited: ({ email }) => ({
      model: { ...model, email, request: null, result: null, error: false },
    }),
    Submitted: () => {
      const email = model.email.trim();
      if (!model.open || model.request || !email) return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request, result: null, error: false },
        commands: [Lookup.make({ email, request })],
      };
    },
    Resolved: ({ recipient }) => ({
      model: { ...model, request: null, result: { recipient } },
    }),
    Failed: () => ({ model: { ...model, request: null, error: true } }),
    Selected: () =>
      model.open && model.result?.recipient
        ? { model: { ...model, selected: true, open: false } }
        : { model },
  });
};

export const view = <Parent>(
  model: Model,
  h: Html.H<Parent>,
  emit: (message: Message) => Parent,
) => {
  const recipient = model.result?.recipient;
  return ModalDialog(h, {
    key: dialogId,
    props: {
      config: {
        id: dialogId,
        title: "New direct message",
        open: model.open,
        triggerId: model.triggerId,
        pending: false,
        contentInSlots: true,
      },
    },
    onEmit: {
      Dismissed: () => emit(Message.Dismissed()),
      Closed: () => emit(Message.Closed()),
    },
    slots: {
      headerActions: null,
      content: h.div.class("chat-channel-editor").children(
        h.form
          .class("chat-channel-form")
          .on("submit", emit(Message.Submitted()), { preventDefault: "always" })
          .children(
            field(
              h,
              "Account email",
              h.input
                .class(inputClassName)
                .attrs({
                  "data-slot": "input",
                  required: "",
                  inputmode: "email",
                  autocomplete: "off",
                  maxlength: String(chatPeopleSearchLimit),
                  autofocus: "",
                })
                .value(model.email)
                .on("input", ({ value: email }) =>
                  emit(Message.Edited({ email })),
                ),
            ),
            button(h, {
              size: "sm",
              props: {
                type: "submit",
                disabled: model.request !== null || !model.email.trim(),
                focusableWhenDisabled: true,
              },
            }).children("Search"),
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
                description: recipient.name
                  ? h.span.children(recipient.email)
                  : undefined,
                action: button(h, {
                  size: "sm",
                  variant: "outline",
                  onPress: emit(Message.Selected()),
                }).children("Open conversation"),
              },
              h,
            )
          : model.result &&
              h.p.attr("role", "status").children("No matching account."),
      ),
    },
  });
};
