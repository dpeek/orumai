import {
  avatar as uiAvatar,
  button,
  buttonGroup,
  Dialog,
  DropdownMenu,
  field,
  input,
  ItemActionMenu,
  nativeSelect,
  outlineIcon,
  Sheet,
  trashIconPaths,
  uploadIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Render, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as Mount from "foldkit/mount";
import type { CompanyAvatarStyle } from "./company-avatar-contract.ts";
import {
  isProfilePhoto,
  mountCompanyAvatar,
  photoTypes,
} from "./company-avatar-editor.ts";
import { mountContactValues } from "./contact-values.ts";
import {
  peopleApiPath,
  ContactKind,
  PeopleList,
  ContactsRoute,
  DeletedContact,
  Person,
  personAddressLimit,
  personApiPath,
  PersonDraft,
  PersonId,
  normalizePersonEmail,
  personLookupPath,
  PersonLookup,
  personNameLimit,
  type PersonSummary,
  profilePhotoSize,
  restoreContactPath,
  SelfProfile,
  SelfProfileDraft,
  selfProfilePath,
  selfProfilePhotoPath,
} from "./people-contract.ts";

import { contactImage } from "./contact-image.ts";
import { Action, ContactUndo, Notification } from "./notifications.ts";
import { normalizeCompanyDomain } from "./company-domains.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  workspaceDrawerMedia,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

export const dialogId = "person-profile-dialog";
const formId = "person-profile-form";
const profileNameSelector = `#${formId} input[name="name"]`;
export const contactActionsId = "contact-actions";
export const contactActionMenu = ItemActionMenu.create<
  "open" | "edit" | "delete"
>();
const closedActions = ItemActionMenu.init(contactActionsId);
const splitViewKey = "orumai.contacts.splitView";
const pictureMenuId = "account-picture";
const pictureTriggerId = DropdownMenu.buttonId(pictureMenuId);
const pictureInputId = "account-picture-file";
export const displayNameInputId = "account-display-name";
const pictureMenu = DropdownMenu.create<"upload" | "delete">();
const ProfileChange = Schema.Union([
  Schema.TaggedStruct("Name", { name: Schema.String }),
  Schema.TaggedStruct("Upload", {}),
  Schema.TaggedStruct("Delete", {}),
]);
const ProfileField = Schema.Literals(["name", "picture"]);
const initialSelfEditor = {
  draft: null,
  menu: DropdownMenu.init({ id: pictureMenuId }),
  saving: null,
  error: null,
};

export const Model = Schema.Struct({
  self: Schema.NullOr(SelfProfile),
  selfRequest: Schema.NullOr(Schema.String),
  selfEditor: Schema.Struct({
    draft: Schema.NullOr(Schema.String),
    menu: DropdownMenu.Model,
    saving: Schema.NullOr(
      Schema.Struct({ request: Schema.String, field: ProfileField }),
    ),
    error: Schema.NullOr(
      Schema.Struct({ field: ProfileField, message: Schema.String }),
    ),
  }),
  dialog: Dialog.Model,
  editorKey: Schema.String,
  address: Schema.NullOr(Schema.String),
  suggestedName: Schema.String,
  kind: ContactKind,
  suggestedDomains: Schema.Array(Schema.String),
  creating: Schema.Boolean,
  canLinkSender: Schema.Boolean,
  linkSender: Schema.Boolean,
  linkPeople: Schema.Array(Person),
  person: Schema.NullOr(Person),
  ready: Schema.Boolean,
  loadRequest: Schema.NullOr(Schema.String),
  saveRequest: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  directory: Schema.Struct({
    layout: WorkspaceLayout,
    folderSheet: Sheet.Model,
    selected: ContactsRoute.fields.id,
    records: Schema.NullOr(PeopleList.fields.people),
    actions: ItemActionMenu.Model,
    listRequest: Schema.NullOr(Schema.String),
    listFailed: Schema.Boolean,
    edit: Schema.NullOr(Person),
    editRequest: Schema.NullOr(Schema.String),
    editTarget: Schema.NullOr(Person),
    editError: Schema.NullOr(Schema.String),
    deletion: Schema.NullOr(
      Schema.Struct({
        request: Schema.String,
        id: PersonId,
        name: Schema.String,
        kind: ContactKind,
      }),
    ),
    restorations: Schema.Record(Schema.String, ContactUndo),
  }),
});
type Model = typeof Model.Type;
export const initial: Model = {
  self: null,
  selfRequest: null,
  selfEditor: initialSelfEditor,
  dialog: Dialog.init({ id: dialogId, focusSelector: profileNameSelector }),
  editorKey: "",
  address: null,
  suggestedName: "",
  kind: "person",
  suggestedDomains: [],
  creating: false,
  canLinkSender: false,
  linkSender: false,
  linkPeople: [],
  person: null,
  ready: false,
  loadRequest: null,
  saveRequest: null,
  error: null,
  directory: {
    layout: { wide: false, split: false },
    folderSheet: Sheet.init({ id: "contact-folders" }),
    selected: null,
    records: null,
    actions: closedActions,
    listRequest: null,
    listFailed: false,
    edit: null,
    editRequest: null,
    editTarget: null,
    editError: null,
    deletion: null,
    restorations: {},
  },
};

export const init = (): Model => ({
  ...initial,
  directory: {
    ...initial.directory,
    layout: readWorkspaceLayout(splitViewKey),
  },
});

export const Message = defineMessageUnion({
  GotFolderSheetMessage: { message: Sheet.Message },
  GotDialogMessage: { message: Dialog.Message },
  RequestedSelf: {},
  LeftSelfEditor: {},
  EditedSelfName: { name: Schema.String },
  DiscardedSelfName: {},
  SubmittedSelfName: {},
  RequestedSelfPicturePicker: {},
  SelectedSelfPicture: {},
  GotSelfPictureMenu: { message: DropdownMenu.Message },
  LoadedSelf: { request: Schema.String, profile: SelfProfile },
  SavedSelf: { request: Schema.String, profile: SelfProfile },
  Opened: {
    address: Schema.NullOr(Schema.String),
    suggestedName: Schema.optionalKey(Schema.String),
    suggestedKind: Schema.optionalKey(ContactKind),
    suggestedDomain: Schema.optionalKey(Schema.String),
    canLinkSender: Schema.optionalKey(Schema.Boolean),
  },
  Created: { kind: ContactKind },
  ChangedKind: { kind: ContactKind },
  RequestedSenderLink: {},
  SelectedLinkPerson: { id: Schema.String },
  Closed: {},
  Mounted: {},
  Retried: {},
  Loaded: {
    request: Schema.String,
    person: Schema.NullOr(Person),
    linkPeople: Schema.optionalKey(Schema.Array(Person)),
  },
  Submitted: {},
  Saved: { request: Schema.String, person: Person },
  Failed: { request: Schema.String, error: Schema.String },
  SessionExpired: { request: Schema.String },
  VisitedDirectory: { id: ContactsRoute.fields.id, refresh: Schema.Boolean },
  ...workspaceLayoutMessages,
  ToggledDirectorySplitView: {},
  RetriedDirectory: {},
  LoadedDirectory: { request: Schema.String, ...PeopleList.fields },
  DirectoryFailed: { request: Schema.String },
  GotActionMenu: { message: ItemActionMenu.Message },
  UnmountedDirectory: {},
  EditedRecord: {},
  CanceledEdit: {},
  SubmittedEdit: {},
  RequestedDelete: {},
  DeletedRecord: { request: Schema.String, ...DeletedContact.fields },
  RequestedRestore: ContactUndo.fields,
  RestoredRecord: { request: Schema.String, person: Person },
  ContactMutationFailed: {
    request: Schema.String,
    error: Schema.String,
    status: Schema.Number,
  },
});
type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  OpenContact: { id: PersonId },
  OpenDirectory: { kind: ContactKind },
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
});
export type OutMessage = typeof OutMessage.Type;

export const closeFolderSheet = () =>
  Message.GotFolderSheetMessage({ message: Sheet.Message.RequestedClose() });

const foldFolderSheet = Update.foldChild({
  update: Sheet.update,
  read: (model: Model) => Option.some(model.directory.folderSheet),
  write: (model, folderSheet) => ({
    ...model,
    directory: { ...model.directory, folderSheet },
  }),
  toParentMessage: (message) => Message.GotFolderSheetMessage({ message }),
  foldOutMessage: () => (model) => ({ model }),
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

const notificationKey = (id: string) => `contact-save:${id}`;
const deletionKey = (id: string) => `contact-delete:${id}`;
const undoDuration = 10_000;

export const primaryEmail = (person: Person) =>
  person.managedAddresses[0] ??
  person.addresses[0] ??
  person.domains?.[0] ??
  "";
export const displayName = (person: Person) =>
  person.name ||
  (person.self ? "Your profile" : primaryEmail(person) || "Unnamed contact");

type Directory = Model["directory"];
export const isDirectoryListVisible = (directory: Directory) =>
  directory.selected === null || isWorkspaceSplit(directory.layout);

const names = new Intl.Collator(undefined, { sensitivity: "base" });
const compareContacts = (first: Person, second: Person) =>
  names.compare(displayName(first), displayName(second)) ||
  names.compare(primaryEmail(first), primaryEmail(second));
export const directoryContacts = (directory: Directory, section: ContactKind) =>
  (directory.records ?? [])
    .filter(({ kind }) => (kind ?? "person") === section)
    .sort(compareContacts);

export const canEditContact = (directory: Directory, person: Person) =>
  !directory.edit &&
  !directory.editRequest &&
  !directory.listRequest &&
  directory.deletion?.id !== person.id;

export const canDeleteContact = (directory: Directory, person: Person) =>
  !person.self && !directory.deletion && canEditContact(directory, person);

const editFormId = "person-directory-edit";
export const detailEditButtonId = "edit-contact";
const decodeError = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.String }),
);

const Load = Command.define("LoadPersonProfile", {
  args: {
    request: Schema.String,
    address: Schema.String,
    linkSender: Schema.Boolean,
  },
  messages: [Message.Loaded, Message.Failed, Message.SessionExpired],
  execute: ({ request, address, linkSender }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        linkSender ? `${peopleApiPath}?kind=person` : personLookupPath(address),
        { cache: "no-store", signal },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok)
        return Message.Failed({
          request,
          error: "Could not load the profile. Try again.",
        });
      const value = await response.json();
      if (linkSender)
        return Message.Loaded({
          request,
          person: null,
          linkPeople:
            Schema.decodeUnknownSync(PeopleList)(value).people.toSorted(
              compareContacts,
            ),
        });
      const { person } = Schema.decodeUnknownSync(PersonLookup)(value);
      return Message.Loaded({ request, person });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: "Could not load the profile. Try again.",
          }),
        ),
      ),
    ),
});

const LoadSelf = Command.define("LoadAccountProfile", {
  args: { request: Schema.String },
  messages: [Message.LoadedSelf, Message.Failed, Message.SessionExpired],
  execute: ({ request }) =>
    Effect.promise(async (signal) => {
      try {
        const response = await fetch(selfProfilePath, {
          cache: "no-store",
          signal,
        });
        if (response.status === 401) return Message.SessionExpired({ request });
        if (response.ok)
          return Message.LoadedSelf({
            request,
            profile: Schema.decodeUnknownSync(SelfProfile)(
              await response.json(),
            ),
          });
      } catch {
        // Network and decoding failures both leave the editor available to retry.
      }
      return Message.Failed({
        request,
        error: "Could not load the profile. Try again.",
      });
    }),
});

const LoadDirectory = Command.define("LoadPeopleDirectory", {
  args: { request: Schema.String },
  messages: [
    Message.LoadedDirectory,
    Message.DirectoryFailed,
    Message.SessionExpired,
  ],
  execute: ({ request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(peopleApiPath, {
        cache: "no-store",
        signal,
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.DirectoryFailed({ request });
      return Message.LoadedDirectory({
        request,
        ...Schema.decodeUnknownSync(PeopleList)(await response.json()),
      });
    }).pipe(
      Effect.catch(() => Effect.succeed(Message.DirectoryFailed({ request }))),
    ),
});

const ContactMutation = defineMessageUnion({
  Delete: { id: PersonId, revision: PersonId },
  Restore: { receipt: PersonId },
});

const MutateContact = Command.define("MutateContact", {
  args: { request: Schema.String, mutation: ContactMutation },
  messages: [
    Message.DeletedRecord,
    Message.RestoredRecord,
    Message.ContactMutationFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, mutation }) =>
    Effect.promise(async (signal) => {
      const deleting = mutation._tag === "Delete";
      const error = deleting
        ? "Could not delete the contact. Try again."
        : "Could not restore the contact. Try Undo again.";
      try {
        const response = await fetch(
          deleting
            ? personApiPath(mutation.id)
            : restoreContactPath(mutation.receipt),
          {
            method: deleting ? "DELETE" : "POST",
            headers: {
              "x-effect-auth-csrf": "1",
              "content-type": "application/json",
            },
            ...(deleting
              ? { body: JSON.stringify({ revision: mutation.revision }) }
              : {}),
            signal,
          },
        );
        if (response.status === 401) return Message.SessionExpired({ request });
        if (!response.ok) {
          const problem = decodeError(await response.json().catch(() => null));
          return Message.ContactMutationFailed({
            request,
            error: problem._tag === "Some" ? problem.value.error : error,
            status: response.status,
          });
        }
        const value: unknown = await response.json();
        return deleting
          ? Message.DeletedRecord({
              request,
              ...Schema.decodeUnknownSync(DeletedContact)(value),
            })
          : Message.RestoredRecord({
              request,
              person: Schema.decodeUnknownSync(Person)(value),
            });
      } catch {
        return Message.ContactMutationFailed({ request, error, status: 0 });
      }
    }),
});

const FocusDirectory = Command.define("FocusPeopleDirectory", {
  args: { id: Schema.NullOr(PersonId), recover: Schema.Boolean },
  messages: [Message.Mounted],
  execute: ({ id, recover }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          const list = document.querySelector<HTMLElement>(
            ".people-workspace:not([data-panel]) .people-list",
          );
          if (list && (!recover || document.activeElement === document.body)) {
            const trigger =
              recover && id
                ? document.getElementById(
                    ItemActionMenu.triggerId(contactActionsId, id),
                  )
                : null;
            const link = id
              ? document.getElementById(
                  ItemActionMenu.rowLinkId(contactActionsId, id),
                )
              : null;
            const target = trigger?.getClientRects().length
              ? trigger
              : (link ?? list);
            target.focus({ preventScroll: !recover });
          }
          return Message.Mounted();
        }),
      ),
    ),
});

const FocusDirectoryEdit = Command.define("FocusPeopleDirectoryEdit", {
  args: { editing: Schema.Boolean },
  messages: [Message.Mounted],
  execute: ({ editing }) =>
    focus(
      editing ? `#${editFormId} input[name="name"]` : `#${detailEditButtonId}`,
    ).pipe(Effect.ignore, Effect.as(Message.Mounted())),
});

const photoFor = async (file: File, preserveAspect: boolean) => {
  if (!isProfilePhoto(file))
    throw new Error("Choose a JPEG, PNG, or WebP photo up to 10 MB.");
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const side = Math.min(source.width, source.height);
    const width = preserveAspect ? source.width : side;
    const height = preserveAspect ? source.height : side;
    const scale = profilePhotoSize / Math.max(width, height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not process the photo.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      source,
      (source.width - width) / 2,
      (source.height - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return canvas.toDataURL("image/jpeg", 0.86).split(",", 2)[1];
  } finally {
    source.close();
  }
};

const saveDraft = async (
  request: string,
  person: Person | null,
  draft: typeof PersonDraft.Type,
  signal: AbortSignal,
) => {
  const response = await fetch(
    person ? personApiPath(person.id) : peopleApiPath,
    {
      method: person ? "PUT" : "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify(draft),
      signal,
    },
  );
  if (response.status === 401) return Message.SessionExpired({ request });
  if (response.ok)
    return Message.Saved({
      request,
      person: Schema.decodeUnknownSync(Person)(await response.json()),
    });
  const problem = decodeError(await response.json());
  return Message.Failed({
    request,
    error:
      problem._tag === "Some"
        ? problem.value.error
        : "Could not save the profile. Try again.",
  });
};

const openPicturePicker = Command.define("OpenAccountPicturePicker", {
  args: {},
  messages: [Message.Mounted],
  execute: () =>
    Effect.sync(() => document.getElementById(pictureInputId)?.click()).pipe(
      Effect.as(Message.Mounted()),
    ),
});

const restoreSelfEditorFocus = Command.define("RestoreAccountProfileFocus", {
  args: { id: Schema.String },
  messages: [Message.Mounted],
  execute: ({ id }) =>
    Render.afterCommit.pipe(
      Effect.andThen(() =>
        document.activeElement === document.body
          ? focus(`#${id}`)
          : Effect.void,
      ),
      Effect.ignore,
      Effect.as(Message.Mounted()),
    ),
});

const saveSelf = Command.define("SaveAccountProfile", {
  args: { request: Schema.String, profile: SelfProfile, change: ProfileChange },
  messages: [Message.SavedSelf, Message.Failed, Message.SessionExpired],
  execute: ({ request, profile, change }) =>
    Effect.promise(async (signal) => {
      const fail = (error: string) => Message.Failed({ request, error });
      try {
        let photo: string | null | undefined;
        if (change._tag === "Delete") photo = null;
        if (change._tag === "Upload") {
          const picker = document.getElementById(pictureInputId);
          if (!(picker instanceof HTMLInputElement) || !picker.files?.length)
            return fail("Choose a picture to upload.");
          const file = picker.files[0]!;
          picker.value = "";
          try {
            photo = await photoFor(file, false);
          } catch {
            return fail(
              "Choose a readable JPEG, PNG, or WebP photo up to 10 MB.",
            );
          }
        }
        const draft = Schema.decodeUnknownOption(SelfProfileDraft)({
          name: change._tag === "Name" ? change.name : profile.name,
          revision: profile.revision,
          ...(photo === undefined ? {} : { photo }),
        });
        if (draft._tag === "None") return fail("Enter a valid display name.");
        const response = await fetch(selfProfilePath, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify(draft.value),
          signal,
        });
        if (response.status === 401) return Message.SessionExpired({ request });
        if (response.ok)
          return Message.SavedSelf({
            request,
            profile: Schema.decodeUnknownSync(SelfProfile)(
              await response.json(),
            ),
          });
        const problem = decodeError(await response.json());
        if (problem._tag === "Some") return fail(problem.value.error);
      } catch {
        // Use the same error for network failures and invalid responses.
      }
      return fail("Could not save the profile. Try again.");
    }),
});

const Save = Command.define("SavePersonProfile", {
  args: {
    request: Schema.String,
    person: Schema.NullOr(Person),
    formId: Schema.String,
    linkAddress: Schema.optionalKey(Schema.String),
  },
  messages: [Message.Saved, Message.Failed, Message.SessionExpired],
  execute: ({ request, person, formId, linkAddress }) =>
    Effect.promise(async (signal) => {
      const fail = (error: string) => Message.Failed({ request, error });
      try {
        const form = document.getElementById(formId);
        if (!(form instanceof HTMLFormElement))
          return fail("Reopen the profile and try again.");
        const fields = new FormData(form);
        const kind = fields.get("kind") === "company" ? "company" : "person";
        const mode =
          kind === "company" ? fields.get("companyAvatarSource") : null;
        const file = fields.get(mode === "upload" ? "companyPhoto" : "photo");
        const noiseChanges = fields.get("noiseChanges");
        let photo: string | null | undefined;
        let avatarStyle: CompanyAvatarStyle | undefined;
        if (mode === "automatic" || fields.has("removePhoto")) photo = null;
        if (mode === "website") {
          const selected = fields.get("websitePhoto");
          if (typeof selected === "string" && selected) photo = selected;
          else if (!person?.photo || person.avatarStyle !== "website")
            return fail("Choose a website image.");
          avatarStyle = "website";
        }
        if (mode === "upload") {
          if (
            !(file instanceof File && file.size) &&
            (!person?.photo || person.avatarStyle === "website")
          )
            return fail("Choose an image to upload.");
          avatarStyle =
            fields.get("companyAvatarFit") === "fit" ? "fit" : "fill";
        }
        if (
          (mode === "upload" || kind === "person") &&
          file instanceof File &&
          file.size
        ) {
          try {
            photo = await photoFor(file, kind === "company");
          } catch {
            return fail(
              "Choose a readable JPEG, PNG, or WebP photo up to 10 MB.",
            );
          }
        }
        const decoded = Schema.decodeUnknownOption(PersonDraft)({
          name: linkAddress && person ? person.name : fields.get("name"),
          kind,
          domains:
            kind === "company"
              ? fields
                  .getAll("domains")
                  .map((domain) => normalizeCompanyDomain(String(domain)))
                  .filter(Boolean)
              : [],
          ...(kind === "person"
            ? {
                addresses: linkAddress
                  ? [...new Set([...(person?.addresses ?? []), linkAddress])]
                  : fields
                      .getAll("addresses")
                      .map((address) => String(address).trim())
                      .filter(Boolean),
              }
            : {}),
          ...(noiseChanges
            ? { noiseChanges: JSON.parse(String(noiseChanges)) }
            : {}),
          ...(person ? { revision: person.revision } : {}),
          ...(photo === undefined ? {} : { photo }),
          ...(avatarStyle ? { avatarStyle } : {}),
        });
        if (decoded._tag === "None")
          return fail(
            kind === "company"
              ? "Enter a valid company name and website domains."
              : `Enter a valid name and up to ${personAddressLimit} email addresses.`,
          );
        return await saveDraft(request, person, decoded.value, signal);
      } catch {
        return fail("Could not save the profile. Try again.");
      }
    }),
});

const loadDialog = (model: Model): Update.Return<Model, Message> => {
  if (model.address === null) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, loadRequest: request, error: null },
    commands: [
      Load({ request, address: model.address, linkSender: model.linkSender }),
    ],
  };
};

const FocusProfileName = Command.define("FocusPersonProfileName", {
  args: {},
  messages: [Message.Mounted],
  execute: () =>
    focus(profileNameSelector).pipe(
      Effect.ignore,
      Effect.as(Message.Mounted()),
    ),
});

const resetEditor = (model: Model): Model => ({
  ...initial,
  dialog: model.dialog,
  self: model.self,
  selfRequest: model.selfRequest,
  selfEditor: model.selfEditor,
  directory: model.directory,
});

const canLinkAddress = ({ canLinkSender, person }: Model) =>
  canLinkSender && (!person || person.kind === "company");

const loadDirectory = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      directory: {
        ...model.directory,
        listRequest: request,
        listFailed: false,
      },
    },
    commands: [LoadDirectory({ request })],
  };
};

const editContact = (
  model: Model,
  person: Person,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if (!canEditContact(model.directory, person)) return { model };
  return {
    model: {
      ...model,
      directory: {
        ...model.directory,
        actions: closedActions,
        edit: person,
        editError: null,
      },
    },
    ...(model.directory.selected === person.id
      ? { commands: [FocusDirectoryEdit({ editing: true })] }
      : { outMessage: OutMessage.OpenContact({ id: person.id }) }),
  };
};

const deleteContact = (
  model: Model,
  person: Person,
): Update.Return<Model, Message> => {
  if (!canDeleteContact(model.directory, person)) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      directory: {
        ...model.directory,
        deletion: {
          request,
          id: person.id,
          name: displayName(person),
          kind: person.kind ?? "person",
        },
      },
    },
    commands: [
      MutateContact({
        request,
        mutation: ContactMutation.Delete({
          id: person.id,
          revision: person.revision,
        }),
      }),
    ],
  };
};

export const toContactActionMessage = (message: ItemActionMenu.Message) =>
  Message.GotActionMenu({ message });

const foldContactActions = Update.foldChild({
  update: contactActionMenu.update,
  read: (model: Model) => Option.some(model.directory.actions),
  write: (model, actions) => ({
    ...model,
    directory: { ...model.directory, actions },
  }),
  toParentMessage: toContactActionMessage,
  foldOutMessage:
    ({ key, action }): Update.StepWithOutMessage<Model, Message, OutMessage> =>
    (model) => {
      const person = model.directory.records?.find(({ id }) => id === key);
      if (!person) return { model };
      switch (action) {
        case "open":
          return {
            model,
            outMessage: OutMessage.OpenContact({ id: person.id }),
          };
        case "edit":
          return editContact(model, person);
        case "delete":
          return deleteContact(model, person);
      }
    },
});

const withDirectoryLayout = (
  model: Model,
  layout: Directory["layout"],
): Model => {
  const directory = { ...model.directory, layout };
  const listBecameHidden =
    isDirectoryListVisible(model.directory) &&
    !isDirectoryListVisible(directory);
  return {
    ...model,
    directory: listBecameHidden
      ? { ...directory, actions: closedActions }
      : directory,
  };
};

const startSelfSave = (
  model: Model,
  change: typeof ProfileChange.Type,
): Update.Return<Model, Message> => {
  if (!model.self || model.selfEditor.saving) return { model };
  const request = crypto.randomUUID();
  const field = change._tag === "Name" ? "name" : "picture";
  return {
    model: {
      ...model,
      selfEditor: {
        ...model.selfEditor,
        saving: { request, field } as const,
        error: null,
      },
    },
    commands: [saveSelf({ request, profile: model.self, change })],
  };
};

const toSelfPictureMenu = (message: typeof DropdownMenu.Message.Type) =>
  Message.GotSelfPictureMenu({ message });

const foldPictureMenu = Update.foldChild({
  update: pictureMenu.update,
  read: (model: Model) => Option.some(model.selfEditor.menu),
  write: (model, menu) => ({
    ...model,
    selfEditor: { ...model.selfEditor, menu },
  }),
  toParentMessage: toSelfPictureMenu,
  foldOutMessage:
    ({ value }: { value: "upload" | "delete" }): Update.Step<Model, Message> =>
    (model) =>
      value === "delete"
        ? startSelfSave(model, { _tag: "Delete" })
        : { model, commands: [openPicturePicker({})] },
});

export const update = (
  model: Model,
  message: Message,
  directoryVisible = true,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  const directory = model.directory;
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      GotFolderSheetMessage: ({ message }) =>
        message._tag === "RequestedOpen" &&
        !matchMedia(workspaceDrawerMedia).matches
          ? { model }
          : foldFolderSheet(model, message),
      RequestedSelf: () => {
        if (model.selfRequest || model.selfEditor.saving) return { model };
        const request = crypto.randomUUID();
        return {
          model: { ...model, selfRequest: request },
          commands: [LoadSelf({ request })],
        };
      },
      LeftSelfEditor: () => ({
        model: {
          ...model,
          selfEditor: { ...initialSelfEditor, saving: model.selfEditor.saving },
        },
      }),
      EditedSelfName: ({ name }) => ({
        model: {
          ...model,
          selfEditor: {
            ...model.selfEditor,
            draft: name,
            error:
              model.selfEditor.error?.field === "name"
                ? null
                : model.selfEditor.error,
          },
        },
      }),
      DiscardedSelfName: () => ({
        model: {
          ...model,
          selfEditor: {
            ...model.selfEditor,
            draft: null,
            error:
              model.selfEditor.error?.field === "name"
                ? null
                : model.selfEditor.error,
          },
        },
      }),
      SubmittedSelfName: () =>
        model.selfEditor.draft !== null &&
        model.selfEditor.draft !== model.self?.name
          ? startSelfSave(model, { _tag: "Name", name: model.selfEditor.draft })
          : { model },
      RequestedSelfPicturePicker: () => ({
        model,
        commands: [openPicturePicker({})],
      }),
      SelectedSelfPicture: () => startSelfSave(model, { _tag: "Upload" }),
      GotSelfPictureMenu: ({ message }) => foldPictureMenu(model, message),
      LoadedSelf: ({ request, profile }) =>
        request === model.selfRequest
          ? { model: { ...model, selfRequest: null, self: profile } }
          : { model },
      SavedSelf: ({ request, profile }) => {
        const { saving } = model.selfEditor;
        if (request !== saving?.request) return { model };
        return {
          model: {
            ...model,
            self: profile,
            selfRequest: null,
            selfEditor: {
              ...model.selfEditor,
              saving: null,
              draft: saving.field === "name" ? null : model.selfEditor.draft,
            },
            directory: {
              ...directory,
              records:
                directory.records?.map((person) =>
                  person.id === profile.id ? { ...person, ...profile } : person,
                ) ?? null,
              listRequest: directory.records ? null : directory.listRequest,
            },
          },
          commands: [
            restoreSelfEditorFocus({
              id:
                saving.field === "name" ? displayNameInputId : pictureTriggerId,
            }),
          ],
          outMessage: OutMessage.DismissNotification({
            key: notificationKey(profile.id),
          }),
        };
      },
      Created: ({ kind }) =>
        model.dialog.isOpen
          ? { model }
          : foldDialog(
              {
                ...resetEditor(model),
                editorKey: crypto.randomUUID(),
                creating: true,
                ready: true,
                kind,
              },
              Dialog.Message.RequestedOpen(),
            ),
      ChangedKind: ({ kind }) => {
        if (model.saveRequest || directory.editRequest) return { model };
        if (directory.edit?.self) return { model };
        if (directory.edit)
          return {
            model: {
              ...model,
              directory: { ...directory, edit: { ...directory.edit, kind } },
            },
          };
        if (model.person?.self) return { model };
        return { model: { ...model, kind } };
      },
      RequestedSenderLink: () =>
        model.dialog.isOpen &&
        model.ready &&
        !model.linkSender &&
        !model.saveRequest &&
        canLinkAddress(model)
          ? loadDialog({ ...model, linkSender: true, ready: false })
          : { model },
      SelectedLinkPerson: ({ id }) =>
        model.linkSender && !model.saveRequest
          ? {
              model: {
                ...model,
                person:
                  model.linkPeople.find((person) => person.id === id) ?? null,
                error: null,
              },
            }
          : { model },
      Opened: ({
        address,
        suggestedName,
        suggestedKind,
        suggestedDomain,
        canLinkSender = false,
      }) =>
        model.dialog.isOpen
          ? { model }
          : Update.combine(
              {
                ...resetEditor(model),
                editorKey: crypto.randomUUID(),
                address,
                canLinkSender,
                kind: suggestedKind ?? "person",
                suggestedDomains: suggestedDomain ? [suggestedDomain] : [],
                suggestedName:
                  suggestedName
                    ?.trim()
                    .slice(0, personNameLimit)
                    .replace(/[\uD800-\uDBFF]$/u, "") ?? "",
              },
              [
                (next) => foldDialog(next, Dialog.Message.RequestedOpen()),
                loadDialog,
              ],
            ),
      Closed: () =>
        model.saveRequest
          ? { model }
          : foldDialog(resetEditor(model), Dialog.Message.RequestedClose()),
      GotDialogMessage: ({ message }) =>
        message._tag === "RequestedClose"
          ? update(model, Message.Closed(), directoryVisible)
          : foldDialog(model, message),
      Mounted: () => ({ model }),
      Retried: () =>
        model.dialog.isOpen && !model.loadRequest
          ? loadDialog(model)
          : { model },
      Loaded: ({ request, person, linkPeople = [] }) => {
        if (request !== model.loadRequest) return { model };
        return {
          model: {
            ...model,
            loadRequest: null,
            ready: true,
            person,
            linkPeople,
            kind: person ? (person.kind ?? "person") : model.kind,
            self: person?.self ? person : model.self,
          },
          commands: [FocusProfileName({})],
        };
      },
      Submitted: () => {
        if (!model.ready || !model.dialog.isOpen || model.saveRequest)
          return { model };
        const request = crypto.randomUUID();
        return {
          model: { ...model, saveRequest: request, error: null },
          commands: [
            Save({
              request,
              person: model.person,
              formId,
              ...(model.linkSender && model.address
                ? { linkAddress: normalizePersonEmail(model.address) }
                : {}),
            }),
          ],
        };
      },
      Saved: ({ request, person }) => {
        const editing = request === directory.editRequest;
        if (!editing && request !== model.saveRequest) return { model };
        if (editing && directory.editTarget?.id !== person.id) return { model };
        const records = directory.records
          ? [...directory.records.filter(({ id }) => id !== person.id), person]
          : null;
        const next: Model = {
          ...(editing ? model : resetEditor(model)),
          self: person.self ? person : model.self,
          selfRequest: person.self ? null : model.selfRequest,
          directory: {
            ...directory,
            records,
            listRequest: records ? null : directory.listRequest,
            ...(editing
              ? {
                  edit: null,
                  editRequest: null,
                  editTarget: null,
                  editError: null,
                }
              : {}),
          },
        };
        return {
          ...(editing
            ? {
                model: next,
                ...(directoryVisible &&
                directory.selected === person.id &&
                directory.edit?.id === person.id
                  ? { commands: [FocusDirectoryEdit({ editing: false })] }
                  : {}),
              }
            : foldDialog(next, Dialog.Message.RequestedClose())),
          outMessage: OutMessage.DismissNotification({
            key: notificationKey(person.id),
          }),
        };
      },
      Failed: ({ request, error }) => {
        if (request === model.selfEditor.saving?.request)
          return {
            model: {
              ...model,
              selfEditor: {
                ...model.selfEditor,
                saving: null,
                error: { field: model.selfEditor.saving.field, message: error },
              },
            },
          };
        if (request === directory.editRequest) {
          const target = directory.editTarget;
          const visible =
            directoryVisible &&
            target &&
            directory.selected === target.id &&
            directory.edit?.id === target.id;
          return {
            model: {
              ...model,
              directory: {
                ...directory,
                editRequest: null,
                editTarget: null,
                editError: visible ? error : null,
              },
            },
            ...(!visible && target
              ? {
                  outMessage: OutMessage.Notify({
                    notification: {
                      key: notificationKey(target.id),
                      variant: "Error",
                      title:
                        "Could not save the contact. Reopen it in Contacts to try again.",
                      description:
                        target.name || target.addresses[0] || "Unnamed contact",
                    },
                  }),
                }
              : target
                ? {
                    outMessage: OutMessage.DismissNotification({
                      key: notificationKey(target.id),
                    }),
                  }
                : {}),
          };
        }
        if (request === model.selfRequest)
          return { model: { ...model, selfRequest: null } };
        if (request !== model.loadRequest && request !== model.saveRequest)
          return { model };
        return {
          model: { ...model, error, loadRequest: null, saveRequest: null },
          ...(request === model.saveRequest && model.person
            ? {
                outMessage: OutMessage.DismissNotification({
                  key: notificationKey(model.person.id),
                }),
              }
            : {}),
        };
      },
      SessionExpired: () => ({ model }),
      ChangedLayoutWidth: ({ wide }) => ({
        model:
          directory.layout.wide === wide
            ? model
            : withDirectoryLayout(model, { ...directory.layout, wide }),
      }),
      ToggledDirectorySplitView: () => {
        if (!directoryVisible || !directory.layout.wide || directory.edit)
          return { model };
        const split = !directory.layout.split;
        return {
          model: withDirectoryLayout(model, { ...directory.layout, split }),
          commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
          ...(!split && directory.selected
            ? {
                outMessage: OutMessage.OpenDirectory({
                  kind:
                    directory.records?.find(
                      ({ id }) => id === directory.selected,
                    )?.kind ?? "person",
                }),
              }
            : {}),
        };
      },
      FinishedSavingSplitView: () => ({ model }),
      VisitedDirectory: ({ id, refresh }) => {
        const edit =
          !refresh && directory.edit?.id === id ? directory.edit : null;
        const next = {
          ...model,
          directory: {
            ...directory,
            selected: id,
            actions: closedActions,
            edit,
            editError: null,
          },
        };
        const result =
          refresh || (directory.records === null && !directory.listRequest)
            ? loadDirectory(next)
            : { model: next };
        const focusTarget = edit
          ? FocusDirectoryEdit({ editing: true })
          : id === null && directory.selected && !refresh
            ? FocusDirectory({ id: directory.selected, recover: false })
            : null;
        return focusTarget
          ? {
              ...result,
              commands: [...(result.commands ?? []), focusTarget],
            }
          : result;
      },
      RetriedDirectory: () => loadDirectory(model),
      LoadedDirectory: ({ request, people }) =>
        request !== directory.listRequest
          ? { model }
          : {
              model: {
                ...model,
                directory: {
                  ...directory,
                  records: people,
                  listRequest: null,
                  actions: people.some(
                    ({ id }) => id === directory.actions.row?.key,
                  )
                    ? directory.actions
                    : closedActions,
                },
              },
            },
      DirectoryFailed: ({ request }) =>
        request !== directory.listRequest
          ? { model }
          : {
              model: {
                ...model,
                directory: {
                  ...directory,
                  listRequest: null,
                  listFailed: true,
                },
              },
            },
      GotActionMenu: ({ message }) =>
        directoryVisible ? foldContactActions(model, message) : { model },
      UnmountedDirectory: () => ({
        model: {
          ...model,
          directory: { ...directory, actions: closedActions },
        },
      }),
      EditedRecord: () => {
        const person = directory.records?.find(
          ({ id }) => id === directory.selected,
        );
        return directoryVisible && person
          ? editContact(model, person)
          : { model };
      },
      CanceledEdit: () =>
        directory.editRequest
          ? { model }
          : {
              model: {
                ...model,
                directory: { ...directory, edit: null, editError: null },
              },
              commands: [FocusDirectoryEdit({ editing: false })],
            },
      SubmittedEdit: () => {
        if (!directory.edit || directory.editRequest) return { model };
        const request = crypto.randomUUID();
        return {
          model: {
            ...model,
            directory: {
              ...directory,
              editRequest: request,
              editTarget: directory.edit,
              editError: null,
            },
          },
          commands: [
            Save({ request, person: directory.edit, formId: editFormId }),
          ],
        };
      },
      RequestedDelete: () => {
        const person = directory.records?.find(
          ({ id }) => id === directory.selected,
        );
        return directoryVisible && person
          ? deleteContact(model, person)
          : { model };
      },
      DeletedRecord: ({ request, receipt }) => {
        const deletion = directory.deletion;
        if (request !== deletion?.request) return { model };
        const { id, name, kind } = deletion;
        const records =
          directory.records?.filter((person) => person.id !== id) ?? null;
        const sectionRecords = directoryContacts(directory, kind);
        const deletedIndex = sectionRecords.findIndex(
          (person) => person.id === id,
        );
        const neighbor =
          sectionRecords[deletedIndex + 1] ?? sectionRecords[deletedIndex - 1];
        return {
          model: {
            ...model,
            directory: {
              ...directory,
              records,
              actions:
                directory.actions.row?.key === id
                  ? closedActions
                  : directory.actions,
              listRequest: records ? null : directory.listRequest,
              deletion: null,
            },
          },
          ...(directoryVisible &&
          directory.selected === null &&
          deletedIndex >= 0
            ? {
                commands: [
                  FocusDirectory({ id: neighbor?.id ?? null, recover: true }),
                ],
              }
            : {}),
          outMessage: OutMessage.Notify({
            notification: {
              key: deletionKey(id),
              variant: "Success",
              title: "Contact deleted.",
              description: name,
              durationMs: undoDuration,
              action: Action.RestoreContact({ id, receipt, name }),
            },
          }),
        };
      },
      RequestedRestore: ({ id, receipt, name }) => {
        if (
          Object.values(directory.restorations).some(
            (undo) => undo.receipt === receipt,
          )
        )
          return { model };
        const request = crypto.randomUUID();
        return {
          model: {
            ...model,
            directory: {
              ...directory,
              restorations: {
                ...directory.restorations,
                [request]: { id, receipt, name },
              },
            },
          },
          commands: [
            MutateContact({
              request,
              mutation: ContactMutation.Restore({ receipt }),
            }),
          ],
          outMessage: OutMessage.DismissNotification({ key: deletionKey(id) }),
        };
      },
      RestoredRecord: ({ request, person }) => {
        const { [request]: undo, ...restorations } = directory.restorations;
        if (!undo || undo.id !== person.id) return { model };
        const records = directory.records
          ? [...directory.records.filter(({ id }) => id !== person.id), person]
          : null;
        return {
          model: {
            ...model,
            directory: {
              ...directory,
              records,
              listRequest: records ? null : directory.listRequest,
              restorations,
            },
          },
          outMessage: OutMessage.Notify({
            notification: {
              key: deletionKey(person.id),
              variant: "Success",
              title: "Contact restored.",
              description: undo.name,
              durationMs: undoDuration,
            },
          }),
        };
      },
      ContactMutationFailed: ({ request, error, status }) => {
        const { [request]: undo, ...restorations } = directory.restorations;
        const deletion =
          request === directory.deletion?.request ? directory.deletion : null;
        const target = undo ?? deletion;
        if (!target) return { model };
        const next = {
          ...model,
          directory: {
            ...directory,
            restorations,
            deletion: deletion ? null : directory.deletion,
          },
        };
        return {
          ...(directoryVisible &&
          (status === 404 || (deletion && status === 409))
            ? loadDirectory(next)
            : { model: next }),
          outMessage: OutMessage.Notify({
            notification: {
              key: deletionKey(target.id),
              variant: "Error",
              title: error,
              description: target.name,
              ...(undo && (status === 0 || status === 409 || status >= 500)
                ? {
                    action: Action.RestoreContact(undo),
                    durationMs: undoDuration,
                  }
                : {}),
            },
          }),
        };
      },
    },
  );
};

const CompanyAvatarEditor = Mount.define("CompanyAvatarEditor", {
  args: { person: Schema.NullOr(Person), fallback: Schema.String },
  messages: [Message.Mounted],
  execute: ({ element, person, fallback }) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        element instanceof HTMLFieldSetElement
          ? mountCompanyAvatar(element, person, fallback)
          : undefined,
      ),
      (cleanup) => Effect.sync(() => cleanup?.()),
    ).pipe(Effect.as(Message.Mounted())),
});

const PrepareForm = Mount.define("PrefillPersonProfileForm", {
  args: { name: Schema.String },
  messages: [Message.Mounted],
  execute: ({ element, name }) =>
    Effect.sync(() => {
      if (element instanceof HTMLFormElement) {
        const nameField = element.elements.namedItem("name");
        if (nameField instanceof HTMLInputElement) nameField.value = name;
      }
      return Message.Mounted();
    }),
});

const MountContactValues = Mount.define("MountContactValues", {
  args: {
    name: Schema.Literals(["addresses", "domains"]),
    values: Schema.Array(Schema.String),
  },
  messages: [Message.Mounted],
  execute: ({ element, name, values }) =>
    Effect.promise(async (signal) => {
      if (element instanceof HTMLFieldSetElement)
        await mountContactValues(element, name, values, signal);
      return Message.Mounted();
    }),
});

const PreviewPhoto = Mount.define("PreviewPersonProfilePhoto", {
  messages: [Message.Mounted],
  execute: ({ element }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const input = element.querySelector('input[type="file"]');
        const preview = element.querySelector("img[data-photo-preview]");
        if (
          !(input instanceof HTMLInputElement) ||
          !(preview instanceof HTMLImageElement)
        )
          return;
        let previewUrl: string | null = null;
        const clear = () => {
          preview.hidden = true;
          preview.removeAttribute("src");
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = null;
        };
        const select = () => {
          clear();
          const file = input.files?.[0];
          if (file && isProfilePhoto(file)) {
            previewUrl = URL.createObjectURL(file);
            preview.src = previewUrl;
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
    ).pipe(Effect.as(Message.Mounted())),
});

export const profileInitials = (name: string, address: string) => {
  const words = (name || address.split("@", 1)[0] || "").match(
    /[\p{L}\p{N}]+/gu,
  );
  return (
    words
      ?.slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join("")
      .toLocaleUpperCase() || "?"
  );
};

export const profileAvatar = <Parent>(
  h: HtmlBuilder<Parent>,
  person: PersonSummary | null,
  address: string,
  options: {
    name?: string;
    size?: "sm" | "lg";
    imageMounted: Parent;
    kind?: typeof ContactKind.Type;
  },
) => {
  const { src, fit } = contactImage(person);
  return uiAvatar(
    {
      fallback: profileInitials(options.name ?? person?.name ?? "", address),
      src,
      variant:
        (options.kind ?? person?.kind) === "company" ? "square" : "round",
      imageMounted: options.imageMounted,
      size: options.size,
      fit: options.kind === "person" ? "cover" : fit,
    },
    h,
  );
};

export const selfProfileAvatar = <Parent>(
  h: HtmlBuilder<Parent>,
  profile: SelfProfile | null,
  address: string,
  options: { imageMounted: Parent; size?: "sm" | "lg" },
) =>
  uiAvatar(
    {
      fallback: profileInitials(profile?.name ?? "", address),
      src: profile?.photo ? selfProfilePhotoPath(profile.photo) : null,
      variant: "round",
      fit: "cover",
      imageMounted: options.imageMounted,
      size: options.size,
    },
    h,
  );

export const selfEditorView = <Parent>(
  model: Model,
  address: string,
  h: HtmlBuilder<Parent>,
  emit: (message: Message) => Parent,
) => {
  const {
    self,
    selfEditor: { draft, menu, saving, error },
  } = model;
  const name = draft ?? self?.name ?? "";
  const dirty = self !== null && name !== self.name;
  const busy = saving !== null;
  const avatar = selfProfileAvatar(h, self, address, {
    imageMounted: emit(Message.Mounted()),
  });
  const fieldError = (field: typeof ProfileField.Type) =>
    error?.field === field
      ? [h.p([h.Class("account-hint"), h.Role("alert")], [error.message])]
      : [];
  return {
    picture: [
      h.div(
        [h.Class("account-picture")],
        [
          ...(self?.photo
            ? [
                h.span([h.Class("account-picture-avatar")], [avatar]),
                pictureMenu.view(
                  {
                    model: menu,
                    label: "Profile picture",
                    disabled: busy,
                    triggerClassName: "account-picture-trigger",
                    trigger: h.span(
                      [h.Class("account-picture-chevron"), h.AriaHidden(true)],
                      [outlineIcon(h, ["m6 9 6 6 6-6"])],
                    ),
                    items: [
                      {
                        action: "upload",
                        label: "Upload new picture",
                        icon: outlineIcon(h, uploadIconPaths),
                      },
                      {
                        action: "delete",
                        label: "Delete picture",
                        icon: outlineIcon(h, trashIconPaths),
                        destructive: true,
                      },
                    ],
                    toParentMessage: (message) =>
                      emit(toSelfPictureMenu(message)),
                  },
                  h,
                ),
              ]
            : [
                button(
                  {
                    variant: "ghost",
                    size: "icon",
                    ariaLabel: "Upload profile picture",
                    attributes: [h.Id(pictureTriggerId)],
                    disabled: !self || busy,
                    focusableWhenDisabled: true,
                    onClick: emit(Message.RequestedSelfPicturePicker()),
                    children: [avatar],
                  },
                  h,
                ),
              ]),
          h.input([
            h.Id(pictureInputId),
            h.Type("file"),
            h.Accept(photoTypes.join(",")),
            h.Hidden(true),
            h.OnChange(() => emit(Message.SelectedSelfPicture())),
          ]),
        ],
      ),
      ...(saving?.field === "picture"
        ? [
            h.p(
              [h.Class("account-hint"), h.Role("status")],
              ["Saving picture…"],
            ),
          ]
        : []),
      ...fieldError("picture"),
    ],
    name: [
      h.form(
        [
          h.Class("account-name-form"),
          h.OnSubmit(emit(Message.SubmittedSelfName())),
        ],
        [
          input(
            [
              h.Id(displayNameInputId),
              h.Autocomplete("name"),
              h.Value(name),
              h.Maxlength(personNameLimit),
              h.Disabled(!self),
              h.Readonly(saving?.field === "name"),
              h.OnInput((name) => emit(Message.EditedSelfName({ name }))),
              h.OnKeyDownPreventDefault((key) =>
                key === "Escape" &&
                (dirty || error?.field === "name") &&
                saving?.field !== "name"
                  ? Option.some(emit(Message.DiscardedSelfName()))
                  : Option.none(),
              ),
            ],
            h,
          ),
          ...(dirty
            ? [
                button(
                  {
                    type: "submit",
                    size: "sm",
                    disabled: busy,
                    focusableWhenDisabled: true,
                    children: [saving?.field === "name" ? "Saving…" : "Save"],
                  },
                  h,
                ),
              ]
            : []),
        ],
      ),
      ...(!self && !model.selfRequest
        ? [
            button(
              {
                variant: "outline",
                size: "sm",
                onClick: emit(Message.RequestedSelf()),
                children: ["Retry loading profile"],
              },
              h,
            ),
          ]
        : []),
      ...fieldError("name"),
    ],
  };
};

export const profileHeader = (
  h: HtmlBuilder<Message>,
  name: string,
  media: Html | null,
  actions: Html,
  subtitle?: string,
) =>
  h.header(
    [h.Class("people-detail-header")],
    [
      h.div(media ? [h.Class("people-profile-identity")] : [], [
        ...(media ? [media] : []),
        h.div(
          [],
          [
            h.h2([], [name]),
            ...(subtitle ? [h.p([h.Class("people-self")], [subtitle])] : []),
          ],
        ),
      ]),
      actions,
    ],
  );

const photoPicker = (
  h: HtmlBuilder<Message>,
  person: Person | null,
  name: string,
  address: string,
  pending: boolean,
) => {
  const label = `${person?.photo ? "Change" : "Upload"} profile photo`;
  return h.label(
    [
      h.Class("person-photo-picker"),
      h.Title(label),
      h.Inert(pending),
      h.OnMount(PreviewPhoto()),
    ],
    [
      profileAvatar(h, person, address, {
        name,
        kind: "person",
        size: "lg",
        imageMounted: Message.Mounted(),
      }),
      h.img([h.DataAttribute("photo-preview", ""), h.Hidden(true), h.Alt("")]),
      h.span(
        [h.Class("person-photo-picker-icon"), h.AriaHidden(true)],
        [
          h.svg(
            [
              h.ViewBox("0 0 24 24"),
              h.Width("14"),
              h.Height("14"),
              h.Fill("none"),
              h.Stroke("currentColor"),
              h.StrokeWidth("2"),
              h.StrokeLinejoin("round"),
            ],
            [
              h.path([h.D("M4 6h4l2-2h4l2 2h4v14H4z")], []),
              h.circle([h.Cx("12"), h.Cy("13"), h.R("3")], []),
            ],
          ),
        ],
      ),
      h.input([
        h.Name("photo"),
        h.Type("file"),
        h.AriaLabel(label),
        h.Accept(photoTypes.join(",")),
      ]),
    ],
  );
};

const profileForm = (
  h: HtmlBuilder<Message>,
  person: typeof Person.Type | null,
  address: string | null,
  pending: boolean,
  options: {
    formId: string;
    submit: Message;
    cancel: Message;
    link?: Message;
    suggestedName?: string;
    heading?: string;
    kind?: typeof ContactKind.Type;
    domains?: readonly string[];
    key?: string;
  },
) => {
  const kind = options.kind ?? person?.kind ?? "person";
  const domains = person?.domains ?? options.domains ?? [];
  const emails = person?.addresses ?? (address ? [address] : []);
  const name = person?.name || options.suggestedName || "";
  const profileAddress =
    address ?? emails[0] ?? person?.managedAddresses[0] ?? "";
  const photo =
    kind === "person"
      ? photoPicker(h, person, name, profileAddress, pending)
      : null;
  const actions = [
    ...(options.link
      ? [
          button(
            {
              variant: "ghost",
              size: "sm",
              disabled: pending,
              onClick: options.link,
              children: ["Link to a person"],
            },
            h,
          ),
        ]
      : []),
    button(
      {
        variant: "outline",
        size: "sm",
        disabled: pending,
        onClick: options.cancel,
        children: ["Cancel"],
      },
      h,
    ),
    button(
      {
        type: "submit",
        size: "sm",
        disabled: pending,
        focusableWhenDisabled: true,
        children: [pending ? "Saving…" : "Save"],
      },
      h,
    ),
  ];
  return h.form(
    [
      h.Id(options.formId),
      h.Key(`${options.formId}-${options.key ?? person?.id ?? "new"}`),
      h.Class("person-fields"),
      h.OnSubmit(options.submit),
      h.OnMount(PrepareForm({ name })),
    ],
    [
      ...(options.heading
        ? [profileHeader(h, options.heading, photo, buttonGroup(actions, h))]
        : photo
          ? [photo]
          : []),
      nativeSelect(
        {
          label: "Contact type",
          options: [
            { value: "person", label: "Person" },
            { value: "company", label: "Company" },
          ],
          value: kind,
          disabled: pending || Boolean(person?.self),
          onChange: (value) =>
            Message.ChangedKind({
              kind: value === "company" ? "company" : "person",
            }),
        },
        h,
      ),
      // Disabled controls are excluded from FormData while a save is pending.
      h.input([h.Type("hidden"), h.Name("kind"), h.Value(kind)]),
      field(
        "Display name",
        input(
          [
            h.Name("name"),
            h.Type("text"),
            h.Maxlength(personNameLimit),
            h.Readonly(pending),
          ],
          h,
        ),
        h,
      ),
      ...(kind === "person"
        ? [
            h.fieldset(
              [
                h.Key("addresses"),
                h.Id(`${options.formId}-addresses`),
                h.Class("person-value-fields"),
                h.Inert(pending),
                h.OnMount(
                  MountContactValues({ name: "addresses", values: emails }),
                ),
              ],
              [],
            ),
          ]
        : []),
      h.fieldset(
        [
          h.Key("domains"),
          h.Id(`${options.formId}-domains`),
          h.Class("person-value-fields"),
          h.Hidden(kind !== "company"),
          h.Disabled(kind !== "company"),
          h.Inert(pending),
          h.OnMount(MountContactValues({ name: "domains", values: domains })),
        ],
        [],
      ),
      ...(kind === "company"
        ? [
            h.fieldset(
              [
                h.Key("company-avatar"),
                h.Class("company-avatar-editor"),
                h.Inert(pending),
                h.OnMount(
                  CompanyAvatarEditor({
                    person,
                    fallback: profileInitials(name, profileAddress),
                  }),
                ),
              ],
              [],
            ),
          ]
        : person?.photo
          ? [
              h.label(
                [h.Class("person-photo-remove"), h.Inert(pending)],
                [
                  h.input([h.Type("checkbox"), h.Name("removePhoto")]),
                  "Remove photo",
                ],
              ),
            ]
          : []),
      ...(options.heading ? [] : [Dialog.footer(actions, h)]),
    ],
  );
};

export const editForm = (
  h: HtmlBuilder<Message>,
  person: typeof Person.Type,
  pending: boolean,
  heading: string,
) =>
  profileForm(h, person, null, pending, {
    formId: editFormId,
    submit: Message.SubmittedEdit(),
    cancel: Message.CanceledEdit(),
    heading,
  });

const linkSenderForm = (
  model: Model,
  pending: boolean,
  h: HtmlBuilder<Message>,
) =>
  h.form(
    [h.Id(formId), h.Class("person-fields"), h.OnSubmit(Message.Submitted())],
    [
      h.p([], [model.address ?? ""]),
      nativeSelect(
        {
          label: "Link to",
          showLabel: true,
          value: model.person?.id ?? "",
          options: [
            { value: "", label: "New person" },
            ...model.linkPeople.map((person) => ({
              value: person.id,
              label:
                person.name && primaryEmail(person)
                  ? `${person.name} · ${primaryEmail(person)}`
                  : displayName(person),
            })),
          ],
          disabled: pending,
          onChange: (id) => Message.SelectedLinkPerson({ id }),
        },
        h,
      ),
      ...(model.person
        ? []
        : [
            field(
              "Display name",
              input(
                [
                  h.Name("name"),
                  h.Type("text"),
                  h.Value(model.suggestedName),
                  h.Maxlength(personNameLimit),
                  h.Readonly(pending),
                ],
                h,
              ),
              h,
            ),
          ]),
      Dialog.footer(
        [
          button(
            {
              variant: "outline",
              size: "sm",
              disabled: pending,
              onClick: Message.Closed(),
              children: ["Cancel"],
            },
            h,
          ),
          button(
            {
              type: "submit",
              size: "sm",
              disabled: pending,
              focusableWhenDisabled: true,
              children: [pending ? "Linking…" : "Link sender"],
            },
            h,
          ),
        ],
        h,
      ),
    ],
  );

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const { person, address } = model;
  const heading = model.linkSender
    ? "Link sender to a person"
    : model.creating
      ? model.kind === "company"
        ? "New company"
        : "New person"
      : person?.self || !address
        ? "Your profile"
        : model.kind === "company"
          ? "Company profile"
          : "Contact profile";
  const pending = model.saveRequest !== null;
  return Dialog.view(
    {
      model: model.dialog,
      title: heading,
      showCloseButton: false,
      content: () =>
        h.div(
          [h.Class("person-dialog-content")],
          [
            ...(model.error ? [h.p([h.Role("alert")], [model.error])] : []),
            ...(model.loadRequest
              ? [h.p([h.Role("status")], ["Loading profile…"])]
              : []),
            ...(model.ready && model.linkSender
              ? [linkSenderForm(model, pending, h)]
              : model.ready
                ? [
                    ...(person?.managedAddresses.length
                      ? [
                          h.div(
                            [h.Class("person-managed-emails")],
                            [
                              h.strong([], ["Account addresses"]),
                              h.p([], [person.managedAddresses.join(", ")]),
                            ],
                          ),
                        ]
                      : []),
                    profileForm(h, person, address, pending, {
                      formId,
                      key: model.editorKey,
                      submit: Message.Submitted(),
                      cancel: Message.Closed(),
                      ...(canLinkAddress(model)
                        ? { link: Message.RequestedSenderLink() }
                        : {}),
                      suggestedName: model.suggestedName,
                      kind: model.kind,
                      domains: model.suggestedDomains,
                    }),
                  ]
                : [
                    Dialog.footer(
                      [
                        button(
                          {
                            variant: "outline",
                            size: "sm",
                            onClick: Message.Closed(),
                            children: ["Close"],
                          },
                          h,
                        ),
                        ...(!model.loadRequest
                          ? [
                              button(
                                {
                                  size: "sm",
                                  onClick: Message.Retried(),
                                  children: ["Retry"],
                                },
                                h,
                              ),
                            ]
                          : []),
                      ],
                      h,
                    ),
                  ]),
          ],
        ),
      toParentMessage: toDialogMessage,
    },
    h,
  );
});
