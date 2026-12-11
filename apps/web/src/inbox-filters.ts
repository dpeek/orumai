import { DropdownMenu } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, type Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { type FilterCategory, filterMenu } from "./filter-menu.ts";
import {
  emptyMailFilters,
  mailFilterCount,
  MailFilters,
  MailReadFilter,
} from "./inbox-contract.ts";
import { PeopleList, mailPeopleApiPath, PersonId } from "./people-contract.ts";
import { displayName, primaryEmail } from "./people.ts";

const ContactCategory = Schema.Literals(["people", "companies"]);
const menu = DropdownMenu.init({ id: "mail-filters" });
const closedMenu = {
  menu,
  contacts: null,
  contactsRequest: null,
  contactsFailed: false,
};

export const Model = Schema.Struct({
  selection: MailFilters,
  menu: DropdownMenu.Model,
  contacts: Schema.NullOr(PeopleList.fields.people),
  contactsRequest: Schema.NullOr(Schema.String),
  contactsFailed: Schema.Boolean,
});
type Model = typeof Model.Type;

export const initial: Model = { ...closedMenu, selection: emptyMailFilters };
export const resetMenu = (model: Model): Model => ({ ...model, ...closedMenu });

export const Message = defineMessageUnion({
  ChangedMenu: { open: Schema.Boolean },
  OpenedCategory: { category: Schema.String },
  SelectedStatus: { status: MailReadFilter },
  ToggledContact: { category: ContactCategory, id: PersonId },
  Cleared: {},
  RetriedContacts: {},
  LoadedContacts: { request: Schema.String, ...PeopleList.fields },
  ContactsFailed: { request: Schema.String },
  SessionExpired: { request: Schema.String },
  FocusUpdated: {},
});
type Message = typeof Message.Type;

const FocusFilter = Command.define("FocusMailFilter", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${DropdownMenu.buttonId(menu.id)}`, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const LoadContacts = Command.define("LoadMailFilterContacts", {
  args: { request: Schema.String },
  messages: [
    Message.LoadedContacts,
    Message.ContactsFailed,
    Message.SessionExpired,
  ],
  execute: ({ request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(mailPeopleApiPath, {
        cache: "no-store",
        signal,
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.ContactsFailed({ request });
      const contacts = Schema.decodeUnknownSync(PeopleList)(
        await response.json(),
      );
      return Message.LoadedContacts({ request, ...contacts });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.ContactsFailed({ request }))),
    ),
});

const loadContacts = (model: Model): Update.Return<Model, Message> => {
  if (model.contactsRequest || model.contacts) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, contactsRequest: request, contactsFailed: false },
    commands: [LoadContacts({ request })],
  };
};

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    ChangedMenu: ({ open }) => ({
      model: open
        ? { ...model, menu: { ...model.menu, isOpen: true } }
        : resetMenu(model),
    }),
    OpenedCategory: ({ category }) =>
      model.menu.isOpen && Schema.is(ContactCategory)(category)
        ? loadContacts(model)
        : { model },
    SelectedStatus: ({ status }) => ({
      model:
        status === model.selection.status
          ? model
          : { ...model, selection: { ...model.selection, status } },
    }),
    ToggledContact: ({ category, id }) => {
      if (!model.menu.isOpen) return { model };
      const ids = model.selection[category];
      const selected = ids.includes(id)
        ? ids.filter((item) => item !== id)
        : [...ids, id];
      return {
        model: {
          ...model,
          selection: { ...model.selection, [category]: selected },
        },
      };
    },
    Cleared: () => ({
      model: { ...resetMenu(model), selection: emptyMailFilters },
      ...(model.menu.isOpen ? {} : { commands: [FocusFilter()] }),
    }),
    RetriedContacts: () => loadContacts(model),
    LoadedContacts: ({ request, people }) => ({
      model:
        request === model.contactsRequest
          ? { ...model, contacts: people, contactsRequest: null }
          : model,
    }),
    ContactsFailed: ({ request }) => ({
      model:
        request === model.contactsRequest
          ? { ...model, contactsFailed: true, contactsRequest: null }
          : model,
    }),
    SessionExpired: () => ({ model }),
    FocusUpdated: () => ({ model }),
  });

const statusLabels = { all: "All", read: "Read", unread: "Unread" };
const names = new Intl.Collator(undefined, { sensitivity: "base" });

const contactCategory = (
  model: Model,
  category: typeof ContactCategory.Type,
): FilterCategory<Message> => {
  const label = category === "people" ? "People" : "Companies";
  const kind = category === "people" ? "person" : "company";
  const items = (model.contacts ?? [])
    .filter((person) => (person.kind ?? "person") === kind)
    .sort(
      (a, b) =>
        names.compare(displayName(a), displayName(b)) ||
        names.compare(primaryEmail(a), primaryEmail(b)),
    )
    .map((person) => ({
      id: person.id,
      label: displayName(person),
      keywords: [
        ...person.addresses,
        ...person.managedAddresses,
        ...(person.domains ?? []),
      ],
      checked: model.selection[category].includes(person.id),
      message: Message.ToggledContact({ category, id: person.id }),
    }));
  return {
    id: category,
    label,
    searchLabel: `Search ${category}`,
    searchFilter: model.contactsFailed ? null : undefined,
    emptyMessage:
      model.contacts === null
        ? `Loading ${category}…`
        : items.length
          ? `No matching ${category}.`
          : `No ${category} yet.`,
    items: model.contactsFailed
      ? [
          {
            id: "retry",
            label: `Could not load ${category}. Retry`,
            message: Message.RetriedContacts(),
          },
        ]
      : items,
  };
};

type ViewInputs = { readOnly: boolean };

const filtersView = (
  model: Model,
  { readOnly }: ViewInputs,
  h: HtmlBuilder<Message>,
) =>
  filterMenu(
    {
      model: model.menu,
      count: mailFilterCount(model.selection),
      categories: [
        {
          id: "status",
          label: "Status",
          radio: true,
          items: MailReadFilter.literals.map((status) => ({
            id: status,
            label: statusLabels[status],
            checked: model.selection.status === status,
            message: Message.SelectedStatus({ status }),
          })),
        },
        contactCategory(model, "people"),
        ...(readOnly ? [] : [contactCategory(model, "companies")]),
      ],
      clear: Message.Cleared(),
      onOpenChange: (open) => Message.ChangedMenu({ open }),
      onSubmenuOpen: (category) => Message.OpenedCategory({ category }),
    },
    h,
  );

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  filtersView,
);
