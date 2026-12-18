import {
  alert,
  button,
  field,
  inputClassName,
  nativeSelect,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { adminRequest } from "./admin-settings-client.ts";
import {
  exactInboundAddress,
  mailboxSendingApiPath,
  MailboxSendingUpdate,
  mailboxesApiPath,
  MailSettings,
  MailSettingsMailbox,
  mailSettingsApiPath,
  NewMailbox,
} from "./mail-settings-contract.ts";

const Model = Schema.Struct({
  data: Schema.NullOr(MailSettings),
  name: Schema.String,
  domain: Schema.String,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});

const Message = UiSchema.TaggedEnum({
  RetriedLoad: {},
  ChangedName: { name: Schema.String },
  ChangedDomain: { domain: Schema.String },
  SubmittedMailbox: {},
  ChangedSending: MailboxSendingUpdate.fields,
  LoadedSettings: { data: MailSettings },
  SavedMailbox: { mailbox: MailSettingsMailbox },
  SavedSending: { data: MailSettings },
  Failed: { error: Schema.String },
});

const LoadSettings = Command.make("LoadMailSettings", {}, () =>
  adminRequest(
    mailSettingsApiPath,
    "Could not load mailboxes. Try again.",
    async (response) =>
      Schema.decodeUnknownSync(MailSettings)(await response.json()),
  ).pipe(
    Effect.match({
      onSuccess: (data) => Message.LoadedSettings({ data }),
      onFailure: (error) => Message.Failed({ error }),
    }),
  ),
);

const CreateMailbox = Command.make(
  "CreateMailbox",
  { args: NewMailbox.fields },
  ({ name, domain }) =>
    adminRequest(
      mailboxesApiPath,
      "Could not create the mailbox. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(MailSettingsMailbox)(await response.json()),
      { method: "POST", body: { name, domain } },
    ).pipe(
      Effect.match({
        onSuccess: (mailbox) => Message.SavedMailbox({ mailbox }),
        onFailure: (error) => Message.Failed({ error }),
      }),
    ),
);

const SaveSending = Command.make(
  "SaveMailboxSending",
  { args: MailboxSendingUpdate.fields },
  ({ address, enabled }) =>
    adminRequest(
      mailboxSendingApiPath,
      "Could not update sending. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(MailSettings)(await response.json()),
      { method: "PUT", body: { address, enabled } },
    ).pipe(
      Effect.match({
        onSuccess: (data) => Message.SavedSending({ data }),
        onFailure: (error) => Message.Failed({ error }),
      }),
    ),
);

const MailSettingsScreen = Html.component({
  name: "MailSettings",
  model: Model,
  message: Message,
}).make({
  init: ($) =>
    $.set({
      data: null,
      name: "",
      domain: "",
      busy: true,
      error: null,
      status: null,
    }).run(LoadSettings.make()),
  update: {
    RetriedLoad: ($) =>
      $.model.busy || $.model.data
        ? $.model
        : $.evolve({ busy: true, error: null }).run(LoadSettings.make()),
    ChangedName: ($, { name }) => $.evolve({ name, error: null, status: null }),
    ChangedDomain: ($, { domain }) =>
      $.evolve({ domain, error: null, status: null }),
    SubmittedMailbox: ($) => {
      const { busy, data, name, domain } = $.model;
      if (busy || !data) return $.model;
      const input = Schema.decodeUnknownOption(NewMailbox)({ name, domain });
      if (input._tag === "None" || !exactInboundAddress(name, domain))
        return $.evolve({
          error: "Enter a valid mailbox name and receiving domain.",
        });
      return $.evolve({ busy: true, error: null, status: null }).run(
        CreateMailbox.make(input.value),
      );
    },
    ChangedSending: ($, { address, enabled }) =>
      $.model.busy || !$.model.data
        ? $.model
        : $.evolve({ busy: true, error: null, status: null }).run(
            SaveSending.make({ address, enabled }),
          ),
    LoadedSettings: ($, { data }) => $.evolve({ data, busy: false }),
    SavedMailbox: ($, { mailbox }) => {
      const { data } = $.model;
      if (!data) return $.model;
      const mailboxes = [...data.mailboxes, mailbox].sort((a, b) =>
        (a.address ?? "").localeCompare(b.address ?? ""),
      );
      return $.evolve({
        busy: false,
        name: "",
        data: { ...data, mailboxes },
        status: `Created mailbox ${mailbox.address}.`,
      });
    },
    SavedSending: ($, { data }) =>
      $.evolve({ data, busy: false, status: "Sending setting saved." }),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
  },
  view: (h, { data, name, domain, busy, error, status }) => {
    const errorAlert = alert(
      { message: error, severity: "error", announcement: "alert" },
      h,
    );
    if (!data)
      return error
        ? h.div.children(
            errorAlert,
            button(h, { onPress: Message.RetriedLoad() }).children("Retry"),
          )
        : spinner("Loading Mail settings…", h);

    const address = exactInboundAddress(name, domain);
    const receiving = data.mailboxes.flatMap((mailbox) =>
      mailbox.address ? [{ ...mailbox, address: mailbox.address }] : [],
    );
    return h.div.class("settings-mail").children(
      h.section
        .class("settings-section")
        .attr("aria-labelledby", "create-mailbox")
        .children(
          h.h2.attr("id", "create-mailbox").children("Create mailbox"),
          h.form
            .class("settings-mail-form")
            .on("submit", Message.SubmittedMailbox(), {
              preventDefault: "always",
            })
            .children(
              field(
                h,
                "Mailbox name",
                h.input
                  .class(inputClassName)
                  .attrs({
                    "data-slot": "input",
                    required: "",
                    maxlength: "64",
                    autocomplete: "off",
                    spellcheck: "false",
                  })
                  .value(name)
                  .disabled(busy)
                  .on("input", ({ value }) =>
                    Message.ChangedName({ name: value }),
                  ),
              ),
              nativeSelect(h, {
                label: "Receiving domain",
                value: domain,
                options: [
                  { value: "", label: "Choose a domain" },
                  ...data.domains.map((domain) => ({
                    value: domain,
                    label: domain,
                  })),
                ],
                required: true,
                disabled: busy,
                onChange: (domain) => Message.ChangedDomain({ domain }),
              }),
              button(h, { props: { type: "submit", disabled: busy } }).children(
                "Create mailbox",
              ),
            ),
          address && h.p.attr("role", "status").children(address),
          errorAlert,
          alert(
            { message: status, severity: "success", announcement: "status" },
            h,
          ),
        ),
      h.section
        .class("settings-section")
        .attr("aria-labelledby", "receiving-mailboxes")
        .children(
          h.h2
            .attr("id", "receiving-mailboxes")
            .children("Receiving mailboxes"),
          receiving.length
            ? h.ul.class("settings-mail-addresses").children(
                receiving.map(({ id, address, sendingEnabled }) => {
                  const domain = address.slice(address.lastIndexOf("@") + 1);
                  const activeDomain = data.sendingDomains.some(
                    (name) => name === domain,
                  );
                  const label = sendingEnabled
                    ? "Disable sending"
                    : "Enable sending";
                  return h.li.key(id).children(
                    h.div.children(
                      h.strong(address),
                      h.div
                        .class("settings-mail-domain-status")
                        .children(
                          activeDomain
                            ? "Cloudflare Email Sending active"
                            : "Cloudflare Email Sending inactive",
                        ),
                    ),
                    button(h, {
                      variant: "outline",
                      size: "sm",
                      props: { disabled: busy },
                      onPress: Message.ChangedSending({
                        address,
                        enabled: !sendingEnabled,
                      }),
                    })
                      .attr("aria-label", `${label} for ${address}`)
                      .children(label),
                  );
                }),
              )
            : h.p("No receiving mailboxes."),
        ),
    );
  },
});

const element = CustomElement.define({
  tag: "orumai-mail-settings",
  properties: {},
  events: {},
});

export const registerMailSettings = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, MailSettingsScreen, {
    props: {},
  }).pipe(Layer.launch, Effect.runFork);
};

export const mailSettings = <Message>(h: HtmlBuilder<Message>) =>
  element.withMessage(h)([]);
