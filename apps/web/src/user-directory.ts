import {
  alert,
  avatar,
  button,
  dialogFooterClassName,
  field,
  inputClassName,
  item,
  itemGroup,
  ModalDialog,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { Attribute, HtmlBuilder } from "foldkit/html";
import { PlatformUsers } from "./account-invitation-contract.ts";
import { instanceOwnerId } from "./auth-contract.ts";
import { contactImage } from "./contact-image.ts";
import { profileInitials } from "./people.ts";
import { userSettingsPath } from "./settings-route.ts";

export const listId = "platform-users";
export const rowLinkId = (id: string) =>
  `platform-user-${encodeURIComponent(id)}`;
export const createDialogId = "create-platform-user";
export const createTriggerId = `${createDialogId}-button`;
export const createFormId = `${createDialogId}-form`;

export const userStatus = (user: (typeof PlatformUsers.Type)[number]) => {
  const status = user.deleting
    ? "Deletion in progress"
    : user.active
      ? "Active"
      : "Disabled";
  return user.id === instanceOwnerId ? `Owner · ${status}` : status;
};

const Directory = Schema.Struct({
  users: Schema.NullOr(PlatformUsers),
  selectedId: Schema.NullOr(Schema.String),
  visible: Schema.Boolean,
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  createOpen: Schema.Boolean,
  createPending: Schema.Boolean,
  createError: Schema.NullOr(Schema.String),
});
const Events = UiSchema.TaggedEnum({
  Retried: {},
  Submitted: {},
  Dismissed: {},
});
type Event = typeof Events.Type;
const element = CustomElement.define({
  tag: "orumai-user-directory",
  properties: { directory: Schema.NullOr(Directory) },
  events: {
    retried: Events.cases.Retried,
    submitted: Events.cases.Submitted,
    dismissed: Events.cases.Dismissed,
  },
});

const directoryFeedback = (
  h: Html.H<Event>,
  { users, loadError }: typeof Directory.Type,
) =>
  h.div.class("settings-content").children(
    loadError
      ? h.div.class("settings-section").children(
          alert(
            {
              message: loadError,
              severity: "error",
              announcement: "alert",
            },
            h,
          ),
          h.div.children(
            button(h, {
              variant: "outline",
              onPress: Events.Retried(),
            }).children("Retry loading users"),
          ),
        )
      : users
        ? h.p.children("No users yet.")
        : h.div
            .class("settings-loading")
            .children(spinner("Loading users…", h)),
  );

const createUserDialog = (
  h: Html.H<Event>,
  { createOpen, createPending, createError }: typeof Directory.Type,
) =>
  ModalDialog(h, {
    key: createDialogId,
    props: {
      config: {
        id: createDialogId,
        triggerId: createTriggerId,
        open: createOpen,
        title: "Create user",
        pending: createPending,
        contentInSlots: true,
        showCloseButton: false,
      },
    },
    onEmit: (event) =>
      event._tag === "Dismissed" ? Events.Dismissed() : undefined,
    slots: {
      content: createOpen
        ? h.form
            .id(createFormId)
            .class("account-form")
            .attr("method", "post")
            .on("submit", Events.Submitted(), { preventDefault: "always" })
            .children(
              field(
                h,
                "Email address",
                h.input.class(inputClassName).attrs({
                  name: "email",
                  type: "email",
                  autocomplete: "off",
                  required: "",
                  maxlength: "320",
                  readonly: createPending ? "" : undefined,
                  autofocus: "",
                  "data-slot": "input",
                }),
              ),
              field(
                h,
                "Initial password",
                h.input.class(inputClassName).attrs({
                  name: "new-password",
                  type: "password",
                  autocomplete: "new-password",
                  required: "",
                  maxlength: "4096",
                  readonly: createPending ? "" : undefined,
                  "aria-describedby": "create-user-password-hint",
                  "data-slot": "input",
                }),
              ),
              h.p
                .id("create-user-password-hint")
                .class("account-hint")
                .children("Use at least 15 characters."),
              alert(
                {
                  message: createError,
                  severity: "error",
                  announcement: "alert",
                },
                h,
              ),
              h.div
                .class(dialogFooterClassName)
                .attr("data-slot", "dialog-footer")
                .children(
                  button(h, {
                    variant: "outline",
                    props: { disabled: createPending },
                    onPress: Events.Dismissed(),
                  }).children("Cancel"),
                  button(h, {
                    props: {
                      type: "submit",
                      disabled: createPending,
                      focusableWhenDisabled: true,
                    },
                  })
                    .attr("aria-busy", createPending ? "true" : "false")
                    .children(createPending ? "Creating…" : "Create user"),
                ),
            )
        : undefined,
    },
  });

const UserDirectory = Html.component({
  name: "UserDirectory",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Events,
  events: Events,
}).make({
  init: () => undefined,
  update: {
    Retried: ($, event) => $.emit(event),
    Submitted: ($, event) => $.emit(event),
    Dismissed: ($, event) => $.emit(event),
  },
  view: (h) => {
    const { directory } = h.props;
    if (!directory) return h.div;
    return h.div.class("workspace-results").children(
      alert(
        {
          message: directory.status,
          severity: "success",
          announcement: "status",
        },
        h,
      ),
      directory.users?.length
        ? itemGroup(
            directory.users.map((user) => {
              const id = rowLinkId(user.id);
              const statusId = `${id}-status`;
              const { src, fit, company } = contactImage(user.profile);
              return item(
                {
                  key: user.id,
                  href: userSettingsPath(user.id),
                  title: user.email ?? "No sign-in email",
                  description: h.span.id(statusId).children(userStatus(user)),
                  media: avatar(
                    h,
                    {
                      fallback: profileInitials(
                        user.profile?.name ?? "",
                        user.email ?? "",
                      ),
                      src,
                      fit,
                      variant: company ? "square" : "round",
                    },
                    id,
                  ),
                  linkAttributes: {
                    id,
                    "aria-current":
                      user.id === directory.selectedId ? "page" : undefined,
                    "aria-describedby": statusId,
                  },
                },
                h,
              );
            }),
            h,
          )
        : directory.visible && directoryFeedback(h, directory),
      createUserDialog(h, directory),
    );
  },
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, UserDirectory, {
    props: { directory: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export const view = <Parent>(
  directory: typeof Directory.Type,
  h: HtmlBuilder<Parent>,
  callbacks: {
    retry: () => Parent;
    submit: () => Parent;
    dismiss: () => Parent;
  },
  attributes: readonly Attribute<Parent>[],
) => {
  const host = element.withMessage(h);
  return host([
    ...attributes,
    host.Directory(directory),
    host.OnRetried(() => callbacks.retry()),
    host.OnSubmitted(() => callbacks.submit()),
    host.OnDismissed(() => callbacks.dismiss()),
  ]);
};
