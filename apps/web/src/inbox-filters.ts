import { DropdownMenu } from "@orumai/ui";
import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import type * as Update from "./route-update.ts";
import { focus } from "./route-dom.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import {
  emptyMailFilters,
  MailFilters,
  MailReadFilter,
} from "./inbox-contract.ts";
import { PeopleList, mailPeopleApiPath, PersonId } from "./people-contract.ts";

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
export type Model = typeof Model.Type;

export const initial: Model = { ...closedMenu, selection: emptyMailFilters };
export const resetMenu = (model: Model): Model => ({ ...model, ...closedMenu });

export const Message = MessageSchema.TaggedEnum({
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
