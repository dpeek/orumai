import {
  buildingIconPaths,
  editIconPaths,
  ellipsisIconPaths,
  ItemActionMenu,
  peopleIconPaths,
  trashIconPaths,
} from "@orumai/ui";
import {
  alert,
  avatar,
  button,
  dialogFooterClassName,
  DropdownMenu,
  empty,
  field,
  inputClassName,
  item,
  itemGroup,
  nativeSelect,
  outlineIcon,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import {
  Command,
  Component,
  Mount,
  UiSchema,
  type View as UiView,
} from "effect/ui";
import { BrowserHost, Html, HtmlCommand } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import {
  isProfilePhoto,
  mountCompanyAvatar,
  photoTypes,
} from "./company-avatar-editor.ts";
import { contactImage } from "./contact-image.ts";
import { mountContactValues } from "./contact-values.ts";
import {
  ContactKind,
  contactPath,
  Person,
  PersonId,
  personNameLimit,
} from "./people-contract.ts";
import * as People from "./people.ts";

export const sectionLabels = { person: "People", company: "Companies" };

export const Feedback = Schema.Struct({
  error: Schema.NullOr(Schema.String),
  loading: Schema.NullOr(Schema.String),
  retry: Schema.Boolean,
});

const Actions = {
  canEdit: Schema.Boolean,
  canDelete: Schema.Boolean,
};

const Screen = UiSchema.TaggedEnum({
  List: {
    contacts: Schema.Array(Schema.Struct({ person: Person, ...Actions })),
    section: ContactKind,
    selected: Schema.NullOr(PersonId),
    activeMenu: Schema.NullOr(Schema.String),
    feedback: Feedback,
    empty: Schema.Boolean,
  },
  Detail: {
    person: Schema.NullOr(Person),
    edit: Schema.NullOr(Person),
    editError: Schema.NullOr(Schema.String),
    pending: Schema.Boolean,
    isOwner: Schema.Boolean,
    split: Schema.Boolean,
    ...Actions,
    feedback: Feedback,
    missing: Schema.Boolean,
  },
  DetailActions: { ...Actions, self: Schema.Boolean, editing: Schema.Boolean },
  Editor: {
    ready: Schema.Boolean,
    loading: Schema.Boolean,
    pending: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    person: Schema.NullOr(Person),
    address: Schema.NullOr(Schema.String),
    kind: ContactKind,
    suggestedName: Schema.String,
    suggestedDomains: Schema.Array(Schema.String),
    editorKey: Schema.String,
    linkSender: Schema.Boolean,
    linkPeople: Schema.Array(Person),
    canLink: Schema.Boolean,
    isOwner: Schema.Boolean,
  },
});
export const { List, Detail, DetailActions, Editor } = Screen;

const interacted = { message: People.Message };
const Event = UiSchema.TaggedEnum({ Interacted: interacted });
const Message = UiSchema.TaggedEnum({
  Interacted: interacted,
  RestoreEditFocus: {},
});
const editButton = Html.ref(People.detailEditButtonId, "button");
const interact = (message: typeof People.Message.Type) =>
  Event.Interacted({ message });
type Interaction = typeof Message.Type;
type Builder = Html.H<Interaction>;

const element = CustomElement.define({
  tag: "orumai-people-view",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Event.cases.Interacted },
});

const profileAvatar = (
  h: Builder,
  person: Person | null,
  address: string,
  options: { name?: string; size?: "lg"; kind?: ContactKind } = {},
) => {
  const { src, fit } = contactImage(person);
  return avatar(
    h,
    {
      fallback: People.profileInitials(
        options.name ?? person?.name ?? "",
        address,
      ),
      src,
      variant:
        (options.kind ?? person?.kind) === "company" ? "square" : "round",
      size: options.size,
      fit: options.kind === "person" ? "cover" : fit,
    },
    person?.id ?? "new-contact",
  );
};

const loadFeedback = (
  h: Builder,
  { error, loading, retry }: typeof Feedback.Type,
) => [
  alert(
    {
      message: error,
      severity: "error",
      announcement: "alert",
      action: retry
        ? button(h, {
            variant: "outline",
            size: "sm",
            onPress: interact(People.Message.RetriedDirectory()),
          }).children("Retry")
        : undefined,
    },
    h,
  ),
  loading && h.div.class("people-loading").children(spinner(loading, h)),
];

const rowActions = (
  h: Builder,
  person: Person,
  active: boolean,
  canEdit: boolean,
  canDelete: boolean,
) => {
  const { id } = person;
  const label = `Actions for ${People.displayName(person)}`;
  const message = (message: (typeof ItemActionMenu.Message.Type)["message"]) =>
    interact(
      People.toContactActionMessage(
        ItemActionMenu.Message.GotMenu({ key: id, message }),
      ),
    );
  return DropdownMenu(h, {
    key: id,
    props: {
      menuId: `${People.contactActionsId}-${encodeURIComponent(id)}`,
      rowLinkId: ItemActionMenu.rowLinkId(People.contactActionsId, id),
      label,
      contextLabel: null,
      hideRowTrigger: true,
      open: active,
      triggerSize: "icon",
      triggers: [{ label, iconPaths: ellipsisIconPaths }],
      content: {
        options: { side: "bottom", align: "end" },
        items: [
          {
            action: "open",
            label: "Open",
            iconPaths: ["M5 12h14m-6-6 6 6-6 6"],
          },
          {
            action: "edit",
            label: "Edit",
            iconPaths: editIconPaths,
            disabled: !canEdit,
          },
          ...(!person.self
            ? [
                {
                  action: "delete",
                  label: "Delete",
                  iconPaths: trashIconPaths,
                  disabled: !canDelete,
                  destructive: true,
                },
              ]
            : []),
        ],
      },
    },
    onEmit: (event) => {
      switch (event._tag) {
        case "Opened":
          return message({ _tag: "Opened" });
        case "Closed":
          return message({ _tag: "Closed", focusLeft: event.focusLeft });
        case "Picked":
          return message({ _tag: "SelectedItem", item: event.action });
        case "Submenu":
          return undefined;
      }
    },
  });
};

const list = (h: Builder, screen: typeof Screen.cases.List.Type) =>
  h.div.class("people-list-content").children(
    loadFeedback(h, screen.feedback),
    screen.contacts.length
      ? itemGroup(
          screen.contacts.map(({ person, canEdit, canDelete }) => {
            const title = People.displayName(person);
            const email = People.primaryEmail(person);
            const subtitle =
              person.kind === "company"
                ? (person.domains?.[0] ?? email)
                : email;
            return item(
              {
                key: person.id,
                title,
                href: contactPath(person.id),
                description: subtitle !== title ? subtitle : undefined,
                media: profileAvatar(h, person, email),
                attributes: { "data-item-action-row": "" },
                linkAttributes: {
                  id: ItemActionMenu.rowLinkId(
                    People.contactActionsId,
                    person.id,
                  ),
                  "aria-current":
                    screen.selected === person.id ? "page" : undefined,
                },
                action: rowActions(
                  h,
                  person,
                  screen.activeMenu === person.id,
                  canEdit,
                  canDelete,
                ),
              },
              h,
            );
          }),
          h,
        )
      : screen.empty &&
          empty(
            {
              title: `No ${sectionLabels[screen.section].toLowerCase()} yet.`,
              icon: outlineIcon(
                h,
                screen.section === "company"
                  ? buildingIconPaths
                  : peopleIconPaths,
              ),
            },
            h,
          ),
  );

type ActionsView = Omit<
  typeof Screen.cases.DetailActions.Type,
  "_tag" | "editing"
>;

const detailActions = (h: Builder, { canEdit, canDelete, self }: ActionsView) =>
  h.div.class("people-detail-actions").children(
    button(h, {
      variant: "ghost",
      size: "icon-sm",
      props: { disabled: !canEdit },
      onPress: interact(People.Message.EditedRecord()),
    })
      .ref(editButton)
      .attrs({
        id: People.detailEditButtonId,
        title: "Edit contact",
        "aria-label": "Edit contact",
      })
      .children(outlineIcon(h, editIconPaths)),
    !self &&
      button(h, {
        variant: "ghost",
        size: "icon-sm",
        props: { disabled: !canDelete },
        onPress: interact(People.Message.RequestedDelete()),
      })
        .attrs({ title: "Delete contact", "aria-label": "Delete contact" })
        .children(outlineIcon(h, trashIconPaths)),
  );

const profileHeader = <R>(
  h: Builder,
  name: string,
  media: UiView.Input<Interaction, R>,
  actions: UiView.Input<Interaction>,
  subtitle?: string,
) =>
  h.header
    .class("people-detail-header")
    .children(
      h.div
        .class(media ? "people-profile-identity" : "")
        .children(
          media,
          h.div.children(
            h.h2.children(name),
            subtitle && h.p.class("people-self").children(subtitle),
          ),
        ),
      actions,
    );

const addressList = (
  h: Builder,
  heading: string,
  addresses: readonly string[],
) =>
  addresses.length > 0 &&
  h.section
    .class("people-addresses")
    .children(
      h.h3.children(heading),
      h.ul.children(
        addresses.map((address) => h.li.key(address).children(address)),
      ),
    );

const InitName = Mount.make(
  "InitContactName",
  { args: { name: Schema.String, focus: Schema.Boolean } },
  (input: HTMLInputElement, { name, focus }) =>
    Effect.sync(() => {
      input.value = name;
      if (focus) input.focus({ preventScroll: true });
      return Component.noop;
    }),
);

const ContactValues = Mount.make(
  "ContactValues",
  {
    args: {
      name: Schema.Literals(["addresses", "domains"]),
      values: Schema.Array(Schema.String),
      canSetNoise: Schema.Boolean,
    },
  },
  (element: HTMLFieldSetElement, { name, values, canSetNoise }) =>
    Effect.promise((signal) =>
      mountContactValues(element, name, values, canSetNoise, signal),
    ).pipe(Effect.as(Component.noop)),
);

const CompanyAvatar = Mount.make(
  "CompanyAvatarEditor",
  { args: { person: Schema.NullOr(Person), fallback: Schema.String } },
  (element: HTMLFieldSetElement, { person, fallback }) =>
    Effect.acquireRelease(
      Effect.sync(() => mountCompanyAvatar(element, person, fallback)),
      (cleanup) => Effect.sync(() => cleanup?.()),
    ).pipe(Effect.as(Component.noop)),
);

const PreviewPhoto = Mount.make(
  "PreviewPersonProfilePhoto",
  {},
  (element: HTMLLabelElement) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const input = element.querySelector('input[type="file"]');
        const preview = element.querySelector("img[data-photo-preview]");
        if (
          !(input instanceof HTMLInputElement) ||
          !(preview instanceof HTMLImageElement)
        )
          return;
        let url: string | null = null;
        const clear = () => {
          preview.hidden = true;
          preview.removeAttribute("src");
          if (url) URL.revokeObjectURL(url);
          url = null;
        };
        const select = () => {
          clear();
          const file = input.files?.[0];
          if (file && isProfilePhoto(file)) {
            url = URL.createObjectURL(file);
            preview.src = url;
          }
        };
        const reveal = () => {
          preview.hidden = false;
        };
        input.addEventListener("change", select);
        preview.addEventListener("load", reveal);
        return () => {
          input.removeEventListener("change", select);
          preview.removeEventListener("load", reveal);
          clear();
        };
      }),
      (cleanup) => Effect.sync(() => cleanup?.()),
    ).pipe(Effect.as(Component.noop)),
);

const photoPicker = (
  h: Builder,
  person: Person | null,
  name: string,
  address: string,
  pending: boolean,
) => {
  const label = `${person?.photo ? "Change" : "Upload"} profile photo`;
  return h.label
    .class("person-photo-picker")
    .attrs({ title: label, inert: pending ? "" : undefined })
    .onMount(PreviewPhoto())
    .children(
      profileAvatar(h, person, address, { name, kind: "person", size: "lg" }),
      h.img.attrs({ "data-photo-preview": "", hidden: "", alt: "" }),
      h.span
        .class("person-photo-picker-icon")
        .children(
          outlineIcon(
            h,
            ["M4 6h4l2-2h4l2 2h4v14H4z", "M15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0"],
            14,
          ),
        ),
      h.input.attrs({
        name: "photo",
        type: "file",
        "aria-label": label,
        accept: photoTypes.join(","),
      }),
    );
};

const nameInput = (
  h: Builder,
  name: string,
  pending: boolean,
  focus: boolean,
) =>
  field(
    h,
    "Display name",
    h.input
      .class(inputClassName)
      .attrs({
        "data-slot": "input",
        name: "name",
        type: "text",
        autofocus: focus ? "" : undefined,
        maxlength: String(personNameLimit),
        readonly: pending ? "" : undefined,
      })
      .onMount(InitName({ name, focus })),
  ).key("display-name");

const formActions = (
  h: Builder,
  pending: boolean,
  inline: boolean,
  canLink = false,
  linkSender = false,
) => {
  const actions = [
    canLink &&
      button(h, {
        variant: "ghost",
        size: "sm",
        props: { disabled: pending },
        onPress: interact(People.Message.RequestedSenderLink()),
      }).children("Link to a person"),
    button(h, {
      variant: "outline",
      size: "sm",
      props: { disabled: pending },
      onPress: interact(
        inline ? People.Message.CanceledEdit() : People.Message.Closed(),
      ),
    }).children("Cancel"),
    button(h, {
      size: "sm",
      props: { type: "submit", disabled: pending, focusableWhenDisabled: true },
    }).children(
      linkSender
        ? pending
          ? "Linking…"
          : "Link sender"
        : pending
          ? "Saving…"
          : "Save",
    ),
  ];
  return inline
    ? h.div.class("people-detail-actions").children(actions)
    : h.div
        .class(dialogFooterClassName)
        .attr("data-slot", "dialog-footer")
        .children(actions);
};

const profileForm = (
  h: Builder,
  person: Person | null,
  pending: boolean,
  options: {
    isOwner: boolean;
    heading?: string;
    editorKey?: string;
    address?: string | null;
    suggestedName?: string;
    kind?: ContactKind;
    domains?: readonly string[];
    canLink?: boolean;
  },
) => {
  const { heading, address, isOwner } = options;
  const inline = heading !== undefined;
  const formId = inline ? People.editFormId : People.formId;
  const kind = options.kind ?? person?.kind ?? "person";
  const domains = person?.domains ?? options.domains ?? [];
  const emails = person?.addresses ?? (address ? [address] : []);
  const name = person?.name || options.suggestedName || "";
  const profileAddress =
    address ?? emails[0] ?? person?.managedAddresses[0] ?? "";
  const photo =
    kind === "person"
      ? photoPicker(h, person, name, profileAddress, pending)
      : undefined;
  const actions = formActions(h, pending, inline, options.canLink);
  const inert = pending ? "" : undefined;
  return h.form
    .key(`${formId}-${options.editorKey ?? person?.id ?? "new"}`)
    .class("person-fields")
    .attr("id", formId)
    .on(
      "submit",
      interact(
        inline ? People.Message.SubmittedEdit() : People.Message.Submitted(),
      ),
      {
        preventDefault: "always",
      },
    )
    .children(
      inline &&
        person &&
        h.input.attrs({
          type: "hidden",
          name: "revision",
          value: person.revision,
        }),
      inline ? profileHeader(h, heading, photo, actions) : photo,
      isOwner &&
        nativeSelect(h, {
          label: "Contact type",
          value: kind,
          options: [
            { value: "person", label: "Person" },
            { value: "company", label: "Company" },
          ],
          disabled: pending || Boolean(person?.self),
          onChange: (value) =>
            interact(
              People.Message.ChangedKind({
                kind: value === "company" ? "company" : "person",
              }),
            ),
        }).key("contact-type"),
      h.input.attrs({ type: "hidden", name: "kind", value: kind }),
      nameInput(h, name, pending, true),
      kind === "person" &&
        h.fieldset
          .key("addresses")
          .class("person-value-fields")
          .attrs({ id: `${formId}-addresses`, inert })
          .onMount(
            ContactValues({
              name: "addresses",
              values: emails,
              canSetNoise: isOwner,
            }),
          ),
      h.fieldset
        .key("domains")
        .class("person-value-fields")
        .attrs({
          id: `${formId}-domains`,
          inert,
          hidden: kind !== "company" ? "" : undefined,
        })
        .disabled(kind !== "company")
        .onMount(
          ContactValues({
            name: "domains",
            values: domains,
            canSetNoise: false,
          }),
        ),
      kind === "company"
        ? h.fieldset
            .key("company-avatar")
            .class("company-avatar-editor")
            .attr("inert", inert)
            .onMount(
              CompanyAvatar({
                person,
                fallback: People.profileInitials(name, profileAddress),
              }),
            )
        : person?.photo &&
            h.label
              .class("person-photo-remove")
              .attr("inert", inert)
              .children(
                h.input.attrs({ type: "checkbox", name: "removePhoto" }),
                "Remove photo",
              ),
      !inline && actions,
    );
};

const detail = (h: Builder, screen: typeof Screen.cases.Detail.Type) => {
  const {
    person,
    edit,
    editError,
    pending,
    isOwner,
    split,
    canEdit,
    canDelete,
  } = screen;
  return h.div.class("people-detail-content").children(
    loadFeedback(h, screen.feedback),
    person
      ? [
          editError && h.p.attr("role", "alert").children(editError),
          edit
            ? profileForm(h, edit, pending, {
                heading: People.displayName(person),
                isOwner,
              })
            : profileHeader(
                h,
                People.displayName(person),
                profileAvatar(h, person, People.primaryEmail(person), {
                  size: "lg",
                }),
                !split &&
                  detailActions(h, {
                    canEdit,
                    canDelete,
                    self: person.self,
                  }),
                person.self && person.name
                  ? "Your profile"
                  : person.kind === "company"
                    ? "Company"
                    : undefined,
              ),
          addressList(h, "Account addresses", person.managedAddresses),
          !edit && addressList(h, "Email addresses", person.addresses),
          !edit &&
            person.kind === "company" &&
            addressList(h, "Website domains", person.domains ?? []),
        ]
      : screen.missing && h.p.children("Contact not found."),
  );
};

const editor = (h: Builder, screen: typeof Screen.cases.Editor.Type) => {
  const { person, pending } = screen;
  return h.div.class("person-dialog-content").children(
    screen.error && h.p.attr("role", "alert").children(screen.error),
    screen.loading && h.p.attr("role", "status").children("Loading profile…"),
    !screen.ready
      ? h.div
          .class(dialogFooterClassName)
          .attr("data-slot", "dialog-footer")
          .children(
            button(h, {
              variant: "outline",
              size: "sm",
              onPress: interact(People.Message.Closed()),
            }).children("Close"),
            !screen.loading &&
              button(h, {
                size: "sm",
                onPress: interact(People.Message.Retried()),
              }).children("Retry"),
          )
      : screen.linkSender
        ? h.form
            .key("link-sender")
            .attr("id", People.formId)
            .class("person-fields")
            .on("submit", interact(People.Message.Submitted()), {
              preventDefault: "always",
            })
            .children(
              h.p.children(screen.address),
              nativeSelect(h, {
                label: "Link to",
                value: person?.id ?? "",
                options: [
                  { value: "", label: "New person" },
                  ...screen.linkPeople.map((person) => ({
                    value: person.id,
                    label:
                      person.name && People.primaryEmail(person)
                        ? `${person.name} · ${People.primaryEmail(person)}`
                        : People.displayName(person),
                  })),
                ],
                disabled: pending,
                onChange: (id) =>
                  interact(People.Message.SelectedLinkPerson({ id })),
              }),
              !person && nameInput(h, screen.suggestedName, pending, false),
              formActions(h, pending, false, false, true),
            )
        : [
            person &&
              person.managedAddresses.length > 0 &&
              h.div
                .class("person-managed-emails")
                .children(
                  h.strong.children("Account addresses"),
                  h.p.children(person.managedAddresses.join(", ")),
                ),
            profileForm(h, person, pending, {
              isOwner: screen.isOwner,
              address: screen.address,
              kind: screen.kind,
              suggestedName: screen.suggestedName,
              domains: screen.suggestedDomains,
              canLink: screen.canLink,
              editorKey: screen.editorKey,
            }),
          ],
  );
};

const PeopleView = Html.component({
  name: "PeopleView",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Message,
  events: Event,
}).make({
  init: () => undefined,
  onPropsChange: ({ screen }, previous) => {
    const current = previous.screen;
    const finished =
      (screen?._tag === "Detail" &&
        current?._tag === "Detail" &&
        !screen.split &&
        current.edit &&
        !screen.edit &&
        screen.person?.id === current.edit.id) ||
      (screen?._tag === "DetailActions" &&
        current?._tag === "DetailActions" &&
        current.editing &&
        !screen.editing);
    return finished ? Message.RestoreEditFocus() : undefined;
  },
  update: {
    Interacted: ($, event) => $.emit(event),
    RestoreEditFocus: ($) =>
      $.run(
        Command.asNoop(
          HtmlCommand.Focus.make({
            ref: editButton,
            options: { preventScroll: true },
          }),
        ),
      ),
  },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          List: (screen) => list(h, screen),
          Detail: (screen) => detail(h, screen),
          DetailActions: (screen) =>
            screen.editing ? h.div : detailActions(h, screen),
          Editor: (screen) => editor(h, screen),
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, PeopleView, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export const hosted = <Parent>(
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof People.Message.Type) => NoInfer<Parent>,
  key?: string,
) => {
  const host = element.withMessage(h);
  return host([
    ...(key ? [h.Key(key)] : []),
    host.Screen(screen),
    host.OnInteracted(({ message }) => emit(message)),
  ]);
};
