import { alert, button, field, input, nativeSelect, spinner } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { adminRequest } from "./admin-settings-client.ts";
import {
  exactInboundAddress,
  Mailbox,
  Mailboxes,
  mailboxesApiPath,
  MailSettings,
  mailSettingsApiPath,
  NewMailbox,
} from "./mail-settings-contract.ts";

export const Model = Schema.Struct({
  data: Schema.NullOr(MailSettings),
  mailboxes: Schema.NullOr(Mailboxes.fields.mailboxes),
  name: Schema.String,
  domain: Schema.String,
  request: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      operation: Schema.Literals(["mailboxes", "settings", "create"]),
    }),
  ),
  error: Schema.String,
  status: Schema.String,
});
type Model = typeof Model.Type;

export const initial: Model = {
  data: null,
  mailboxes: null,
  name: "",
  domain: "",
  request: null,
  error: "",
  status: "",
};

export const Message = defineMessageUnion({
  Requested: {},
  RequestedMailboxes: {},
  ChangedName: { name: Schema.String },
  ChangedDomain: { domain: Schema.String },
  CreatedMailbox: {},
  Loaded: { request: Schema.String, data: MailSettings },
  LoadedMailboxes: { request: Schema.String, data: Mailboxes },
  Saved: { request: Schema.String, mailbox: Mailbox },
  Failed: { request: Schema.String, error: Schema.String },
});
type Message = typeof Message.Type;

const load = Command.define("LoadMailSettings", {
  args: { request: Schema.String, settings: Schema.Boolean },
  messages: [Message.Loaded, Message.LoadedMailboxes, Message.Failed],
  execute: ({ request, settings }) =>
    adminRequest(
      settings ? mailSettingsApiPath : mailboxesApiPath,
      "Could not load mailboxes. Try again.",
      async (response) => {
        const data = await response.json();
        return settings
          ? Message.Loaded({
              request,
              data: Schema.decodeUnknownSync(MailSettings)(data),
            })
          : Message.LoadedMailboxes({
              request,
              data: Schema.decodeUnknownSync(Mailboxes)(data),
            });
      },
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed(Message.Failed({ request, error })),
      ),
    ),
});

const create = Command.define("CreateMailbox", {
  args: { request: Schema.String, ...NewMailbox.fields },
  messages: [Message.Saved, Message.Failed],
  execute: ({ request, name, domain }) =>
    adminRequest(
      mailboxesApiPath,
      "Could not create the mailbox. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(Mailbox)(await response.json()),
      { method: "POST", body: { name, domain } },
    ).pipe(
      Effect.match({
        onSuccess: (mailbox) => Message.Saved({ request, mailbox }),
        onFailure: (error) => Message.Failed({ request, error }),
      }),
    ),
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  const startLoad = (settings: boolean): Update.Return<Model, Message> => {
    if (model.request && (!settings || model.request.operation !== "mailboxes"))
      return { model };
    const request = crypto.randomUUID();
    return {
      model: {
        ...model,
        request: {
          id: request,
          operation: settings ? "settings" : "mailboxes",
        },
        error: "",
        status: "",
      },
      commands: [load({ request, settings })],
    };
  };
  return Message.match<Update.Return<Model, Message>>(message, {
    Requested: () => startLoad(true),
    RequestedMailboxes: () => startLoad(false),
    ChangedName: ({ name }) => ({
      model: { ...model, name, error: "", status: "" },
    }),
    ChangedDomain: ({ domain }) => ({
      model: { ...model, domain, error: "", status: "" },
    }),
    CreatedMailbox: () => {
      if (model.request || !model.data) return { model };
      const input = Schema.decodeUnknownOption(NewMailbox)({
        name: model.name,
        domain: model.domain,
      });
      if (
        input._tag === "None" ||
        !exactInboundAddress(model.name, model.domain)
      )
        return {
          model: {
            ...model,
            error: "Enter a valid mailbox name and receiving domain.",
          },
        };
      const request = crypto.randomUUID();
      return {
        model: {
          ...model,
          request: { id: request, operation: "create" },
          error: "",
          status: "",
        },
        commands: [create({ request, ...input.value })],
      };
    },
    Loaded: ({ data }) => ({
      model: { ...model, data, mailboxes: data.mailboxes, request: null },
    }),
    LoadedMailboxes: ({ data }) => ({
      model: { ...model, mailboxes: data.mailboxes, request: null },
    }),
    Saved: ({ mailbox }) => {
      if (!model.data) return { model };
      const mailboxes = [...model.data.mailboxes, mailbox].sort((a, b) =>
        (a.address ?? "").localeCompare(b.address ?? ""),
      );
      return {
        model: {
          ...model,
          request: null,
          name: "",
          mailboxes,
          data: { ...model.data, mailboxes },
          status: `Created mailbox ${mailbox.address}.`,
        },
      };
    },
    Failed: ({ error }) => ({ model: { ...model, request: null, error } }),
  });
};

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const { data, error } = model;
  if (!data)
    return error
      ? h.div(
          [],
          [
            alert(
              { message: error, severity: "error", announcement: "alert" },
              h,
            ),
            button({ onClick: Message.Requested(), children: ["Retry"] }, h),
          ],
        )
      : spinner("Loading Mail settings…", h);
  const busy = model.request !== null;
  const address = exactInboundAddress(model.name, model.domain);
  const active = data.mailboxes.filter((mailbox) => mailbox.address !== null);
  return h.div(
    [h.Class("settings-mail")],
    [
      h.section(
        [h.Class("settings-section"), h.AriaLabelledBy("create-mailbox")],
        [
          h.h2([h.Id("create-mailbox")], ["Create mailbox"]),
          h.form(
            [
              h.Class("settings-mail-form"),
              h.OnSubmit(Message.CreatedMailbox()),
            ],
            [
              field(
                "Mailbox name",
                input(
                  [
                    h.Required(true),
                    h.Maxlength(64),
                    h.Value(model.name),
                    h.Disabled(busy),
                    h.Autocomplete("off"),
                    h.Spellcheck(false),
                    h.OnInput((name) => Message.ChangedName({ name })),
                  ],
                  h,
                ),
                h,
              ),
              nativeSelect(
                {
                  label: "Receiving domain",
                  value: model.domain,
                  options: [
                    { value: "", label: "Choose a domain" },
                    ...data.domains.map((domain) => ({
                      value: domain,
                      label: domain,
                    })),
                  ],
                  disabled: busy,
                  attributes: [h.Required(true)],
                  onChange: (domain) => Message.ChangedDomain({ domain }),
                },
                h,
              ),
              button(
                {
                  type: "submit",
                  disabled: busy,
                  children: ["Create mailbox"],
                },
                h,
              ),
            ],
          ),
          address ? h.p([h.Role("status")], [address]) : h.empty,
          alert(
            { message: error, severity: "error", announcement: "alert" },
            h,
          ),
          alert(
            {
              message: model.status,
              severity: "success",
              announcement: "status",
            },
            h,
          ),
        ],
      ),
      h.section(
        [h.Class("settings-section"), h.AriaLabelledBy("receiving-mailboxes")],
        [
          h.h2([h.Id("receiving-mailboxes")], ["Receiving mailboxes"]),
          active.length
            ? h.ul(
                [h.Class("settings-mail-addresses")],
                active.map((mailbox) =>
                  h.li([h.Key(mailbox.id)], [mailbox.address ?? ""]),
                ),
              )
            : h.p([], ["No receiving mailboxes."]),
        ],
      ),
    ],
  );
});
