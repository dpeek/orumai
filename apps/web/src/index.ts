import * as MailSettings from "./mail-settings.ts";
import {
  mailboxFromSearch,
  selectedMailbox,
  selectedMailboxUrl,
} from "./mailbox-client.ts";
import "./mail-editor.ts";
import "./markdown-editor.ts";
import * as PushSettings from "./push-settings.ts";
import {
  clearPushAfterSignOut,
  registerServiceWorker,
} from "./push-browser.ts";
import {
  authorizationFromFragment,
  bitwardenSignInQuery,
} from "./bitwarden-connection.ts";
import { appName, vaultPath, workspacePath } from "@orumai/core";
import {
  alert,
  button,
  calendarIconPaths,
  CommandMenu,
  Dialog,
  field,
  input,
  item,
  itemGroup,
  linkIconPaths,
  mailIconPaths,
  nativeSelect,
  outlineIcon,
  plusIcon,
  Sheet,
  spinner,
  taskIconPaths,
  uploadIconPaths,
} from "@orumai/ui";
import * as Client from "@yielded/auth/Client";
import { Effect, Option, Schedule, Schema, Stream } from "effect";
import {
  Command,
  Navigation,
  Runtime,
  Subscription,
  Update,
  Url,
} from "foldkit";
import { focus } from "foldkit/dom";
import type { Document, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { ThemePreference } from "./account-contract.ts";
import * as AccountSettings from "./account-settings.ts";
import * as AdminSettings from "./admin-settings.ts";
import { Account, AuthApi, instanceOwnerId } from "./auth-contract.ts";
import * as Calendar from "./calendar.ts";
import {
  calendarListPath,
  CalendarRoute,
  calendarRouteFor,
} from "./calendar-contract.ts";
import * as CliLogin from "./cli-login.ts";
import * as ConnectedClients from "./connected-clients.ts";
import * as ExtensionAccess from "./extension-access.ts";
import * as Home from "./home.ts";
import * as Inbox from "./inbox.ts";
import {
  folderPath,
  inboxChanged,
  mailMessagePage,
  MailRoute,
  mailRouteFor,
} from "./inbox-contract.ts";
import * as Links from "./links.ts";
import { linksPage } from "./links-client.ts";
import * as Notifications from "./notifications.ts";
import { notificationView } from "./notification-view.ts";
import { mcpAuthorizePath, mcpLoginQuery } from "./mcp-access-contract.ts";
import * as AppNavigation from "./navigation.ts";
import * as PasswordRecovery from "./password-recovery.ts";
import { forgotPasswordPage } from "./password-recovery-contract.ts";
import * as People from "./people.ts";
import {
  ContactsRoute,
  contactPath,
  contactsListPath,
  contactsRouteFor,
} from "./people-contract.ts";
import * as PeopleDirectory from "./people-directory.ts";
import {
  canAccessSettings,
  settingsNavigation,
  SettingsSection,
  settingsSectionFor,
  settingsSectionLabel,
  settingsSectionPath,
} from "./settings-navigation.ts";
import * as TagSettings from "./tag-settings.ts";
import * as Files from "./files.ts";
import {
  filesChanged,
  filePath,
  filesPath,
  FileRoute,
  fileRouteFor,
} from "./files-contract.ts";
import {
  createView as documentCreateView,
  detailView as fileDetailView,
  view as filesView,
} from "./files-view.ts";
import * as Tasks from "./tasks.ts";
import { TaskDeployment } from "./task-run-contract.ts";
import {
  taskListPath,
  TaskRoute,
  taskRouteFor,
  tasksChanged,
  tasksPath,
} from "./tasks-contract.ts";
import {
  createView as taskCreateView,
  detailView as taskDetailView,
  view as tasksView,
} from "./tasks-view.ts";
import * as VaultSetup from "./vault-setup.ts";
import {
  forgetVaultKey,
  readVaultAutoLock,
  saveVaultAutoLock,
  VaultAutoLock,
} from "./vault-session.ts";
import {
  creationDialogId,
  screenHeader,
  workspace,
  workspaceDrawerMedia,
} from "./workspace.ts";
import { changes as workspaceChanges } from "./workspace-changes.ts";

type Page = typeof AppNavigation.Page.Type;
const pageFor = (pathname: string): Page | null => {
  if (mailRouteFor(pathname)) return "mail";
  if (calendarRouteFor(pathname)) return "calendar";
  if (taskRouteFor(pathname)) return "tasks";
  if (fileRouteFor(pathname)) return "files";
  if (contactsRouteFor(pathname)) return "contacts";
  if (settingsSectionFor(pathname)) return "settings";
  const path = pathname.replace(/\/$/u, "");
  if (path === vaultPath) return "vault";
  if (path === workspacePath) return "home";
  return path === linksPage ? "links" : null;
};

const settingsSheetId = "settings-sections";
const reloadDialogId = "reload-app-dialog";
const Model = Schema.Struct({
  page: AppNavigation.Page,
  navigation: AppNavigation.Model,
  account: Schema.NullOr(Account),
  appearance: AccountSettings.Appearance,
  sessionCheck: Schema.Literals(["checking", "failed", "resolved"]),
  accountSettings: AccountSettings.Model,
  adminSettings: AdminSettings.Model,
  settingsSection: Schema.NullOr(SettingsSection),
  settingsSheet: Sheet.Model,
  tagSettings: TagSettings.Model,
  pushSettings: PushSettings.Model,
  mailSettings: MailSettings.Model,
  vaultSetup: VaultSetup.Model,
  vaultAutoLock: VaultAutoLock,
  inbox: Inbox.Model,
  home: Home.Model,
  homeSelection: Schema.NullOr(Home.Selection),
  people: People.Model,
  calendar: Calendar.Model,
  calendarRoute: Schema.NullOr(CalendarRoute),
  tasks: Tasks.Model,
  files: Files.Model,
  fileRoute: Schema.NullOr(FileRoute),
  creationDialog: Dialog.Model,
  creationMenu: Schema.NullOr(CommandMenu.Model),
  pendingCreateAction: Schema.NullOr(Schema.Literals(["email", "contact"])),
  taskRoute: Schema.NullOr(TaskRoute),
  mailRoute: Schema.NullOr(MailRoute),
  peopleRoute: Schema.NullOr(ContactsRoute),
  signInNotice: Schema.NullOr(Schema.String),
  links: Links.Model,
  notifications: Notifications.Model,
  reloadDialog: Dialog.Model,
  connectedClients: ConnectedClients.Model,
  cliLogin: Schema.NullOr(CliLogin.Model),
  extensionAccess: ExtensionAccess.Model,
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Message = defineMessageUnion({
  RequestedUrl: { request: Navigation.UrlRequest },
  ChangedUrl: { url: Url.Url },
  GotNavigationMessage: { message: AppNavigation.Message },
  NavigationFinished: {},
  RequestedFolderSheetClose: {},
  RetriedSessionCheck: {},
  SessionCheckFailed: {},
  SubmittedSignIn: {},
  ClickedSignOut: {},
  LoadedAccount: { account: Schema.NullOr(Account) },
  GotAppearanceMessage: { message: AccountSettings.AppearanceMessage },
  GotAccountSettingsMessage: { message: AccountSettings.Message },
  GotAdminSettingsMessage: { message: AdminSettings.Message },
  GotSettingsSheetMessage: { message: Sheet.Message },
  GotPushSettingsMessage: { message: PushSettings.Message },
  GotMailSettingsMessage: { message: MailSettings.Message },
  CompletedAccountSettingsRequest: {
    request: Schema.String,
    message: AccountSettings.Message,
  },
  GotVaultSetupMessage: { message: VaultSetup.Message },
  SelectedVaultAutoLock: { value: Schema.String },
  GotInboxMessage: { message: Inbox.Message },
  GotHomeMessage: { message: Home.Message },
  GotPeopleMessage: { message: People.Message },
  GotCalendarMessage: { message: Calendar.Message },
  GotTasksMessage: { message: Tasks.Message },
  GotFilesMessage: { message: Files.Message },
  ItemViewsRefreshRequested: {
    source: Schema.optionalKey(Schema.Literals(["tasks", "files"])),
  },
  OpenedCreationMenu: {},
  GotCreationDialogMessage: { message: Dialog.Message },
  FocusedCreationField: {},
  GotCreationMenuMessage: { message: CommandMenu.Message },
  GotLinksMessage: { message: Links.Message },
  GotNotificationMessage: { message: Notifications.Message },
  DeployedTask: { generation: Schema.Int, deployment: TaskDeployment },
  GotReloadDialogMessage: { message: Dialog.Message },
  ConfirmedReload: {},
  GotConnectedClientsMessage: { message: ConnectedClients.Message },
  GotTagSettingsMessage: { message: TagSettings.Message },
  GotCliLoginMessage: { message: CliLogin.Message },
  GotExtensionAccessMessage: { message: ExtensionAccess.Message },
  RequestFailed: { error: Schema.String },
});
type Message = typeof Message.Type;

const AuthClient = Client.make(AuthApi, { baseUrl: window.location.origin });
const initialUrl = new URL(window.location.href);
const bitwardenAuthorization = authorizationFromFragment(initialUrl);
const connectingBitwarden =
  bitwardenAuthorization !== null &&
  initialUrl.searchParams.get(bitwardenSignInQuery) === "1";
const connectingMcp = initialUrl.searchParams.get(mcpLoginQuery) === "1";
const toAccountSettingsMessage = (
  message: typeof AccountSettings.Message.Type,
) => Message.GotAccountSettingsMessage({ message });

const toAdminSettingsMessage = (message: typeof AdminSettings.Message.Type) =>
  Message.GotAdminSettingsMessage({ message });
const foldAdminSettings = Update.foldChild({
  update: AdminSettings.update,
  read: (model: Model) =>
    isOwner(model) ? Option.some(model.adminSettings) : Option.none(),
  write: (model, adminSettings) => ({ ...model, adminSettings }),
  toParentMessage: toAdminSettingsMessage,
});

const toAppearanceMessage = (
  message: typeof AccountSettings.AppearanceMessage.Type,
) => Message.GotAppearanceMessage({ message });
const isThemePreference = Schema.is(ThemePreference);
const isVaultAutoLock = Schema.is(VaultAutoLock);
const foldAccountDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.accountSettings.modal),
  write: (model, modal) => ({
    ...model,
    accountSettings: { ...model.accountSettings, modal },
  }),
  toParentMessage: (message) =>
    toAccountSettingsMessage(
      AccountSettings.Message.GotDialogMessage({ message }),
    ),
  foldOutMessage: () => (model) => ({ model }),
});
const toSettingsSheetMessage = (message: typeof Sheet.Message.Type) =>
  Message.GotSettingsSheetMessage({ message });
const foldSettingsSheet = Update.foldChild({
  update: Sheet.update,
  read: (model: Model) => Option.some(model.settingsSheet),
  write: (model, settingsSheet) => ({ ...model, settingsSheet }),
  toParentMessage: toSettingsSheetMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const toPushSettingsMessage = (message: typeof PushSettings.Message.Type) =>
  Message.GotPushSettingsMessage({ message });
const foldPushSettings = Update.foldChild({
  update: PushSettings.update,
  read: (model: Model) =>
    model.account ? Option.some(model.pushSettings) : Option.none(),
  write: (model, pushSettings) => ({ ...model, pushSettings }),
  toParentMessage: toPushSettingsMessage,
});
const toVaultSetupMessage = (message: typeof VaultSetup.Message.Type) =>
  Message.GotVaultSetupMessage({ message });
const foldVaultSetup = Update.foldChild({
  update: VaultSetup.update,
  read: (model: Model) =>
    model.account ? Option.some(model.vaultSetup) : Option.none(),
  write: (model, vaultSetup) => ({ ...model, vaultSetup }),
  toParentMessage: toVaultSetupMessage,
});
const toMailSettingsMessage = (message: typeof MailSettings.Message.Type) =>
  Message.GotMailSettingsMessage({ message });
const foldMailSettings = Update.foldChild({
  update: MailSettings.update,
  read: (model: Model) =>
    model.account ? Option.some(model.mailSettings) : Option.none(),
  write: (model, mailSettings) => ({ ...model, mailSettings }),
  toParentMessage: toMailSettingsMessage,
});

const toInboxMessage = (message: typeof Inbox.Message.Type) =>
  Message.GotInboxMessage({ message });
const foldInbox = Update.foldChild({
  update: Inbox.update,
  read: (model: Model) =>
    model.account ? Option.some(model.inbox) : Option.none(),
  write: (model, inbox) => ({ ...model, inbox }),
  toParentMessage: toInboxMessage,
  foldOutMessage: (out: Inbox.OutMessage) => (model) =>
    applyNotification(model, out),
});
const toNavigationMessage = (message: typeof AppNavigation.Message.Type) =>
  Message.GotNavigationMessage({ message });
const foldNavigation = Update.foldChild({
  update: AppNavigation.update,
  read: (model: Model) => Option.some(model.navigation),
  write: (model, navigation) => ({ ...model, navigation }),
  toParentMessage: toNavigationMessage,
});
const toPeopleMessage = (message: typeof People.Message.Type) =>
  Message.GotPeopleMessage({ message });
const foldPeople = (parent: Model, message: typeof People.Message.Type) =>
  Update.foldChild({
    update: (
      model: typeof People.Model.Type,
      message: typeof People.Message.Type,
    ) => People.update(model, message, parent.page === "contacts"),
    read: (model: Model) =>
      model.account ? Option.some(model.people) : Option.none(),
    write: (model, people) => ({ ...model, people }),
    toParentMessage: toPeopleMessage,
    foldOutMessage: (out: People.OutMessage) => (model) => {
      if (out._tag === "OpenDirectory")
        return model.peopleRoute?.id
          ? {
              model,
              commands: [
                Navigate({ href: contactsListPath(out.kind), mode: "push" }),
              ],
            }
          : { model };
      if (out._tag !== "OpenContact") return applyNotification(model, out);
      return model.peopleRoute?.id === out.id
        ? { model }
        : {
            model,
            commands: [Navigate({ href: contactPath(out.id), mode: "push" })],
          };
    },
  })(parent, message);
const toConnectedClientsMessage = (
  message: typeof ConnectedClients.Message.Type,
) => Message.GotConnectedClientsMessage({ message });
const foldConnectedClients = (
  parent: Model,
  message: typeof ConnectedClients.Message.Type,
) =>
  Update.foldChild({
    update: (
      model: typeof ConnectedClients.Model.Type,
      message: typeof ConnectedClients.Message.Type,
    ) =>
      ConnectedClients.update(
        model,
        message,
        parent.settingsSection === "clients",
      ),
    read: (model: Model) =>
      model.account ? Option.some(model.connectedClients) : Option.none(),
    write: (model, connectedClients) => ({ ...model, connectedClients }),
    toParentMessage: toConnectedClientsMessage,
    foldOutMessage:
      (out: ConnectedClients.OutMessage): Update.Step<Model, Message> =>
      (model) =>
        out._tag === "SessionExpired"
          ? update(model, Message.LoadedAccount({ account: null }))
          : applyNotification(model, out),
  })(parent, message);
const toTagSettingsMessage = (message: typeof TagSettings.Message.Type) =>
  Message.GotTagSettingsMessage({ message });
const foldTagSettings = (
  parent: Model,
  message: typeof TagSettings.Message.Type,
) =>
  Update.foldChild({
    update: (
      model: typeof TagSettings.Model.Type,
      message: typeof TagSettings.Message.Type,
    ) => TagSettings.update(model, message, parent.settingsSection === "tags"),
    read: (model: Model) =>
      model.account ? Option.some(model.tagSettings) : Option.none(),
    write: (model, tagSettings) => ({ ...model, tagSettings }),
    toParentMessage: toTagSettingsMessage,
    foldOutMessage: () => (model) =>
      update(model, Message.LoadedAccount({ account: null })),
  })(parent, message);
const toCliLoginMessage = (message: typeof CliLogin.Message.Type) =>
  Message.GotCliLoginMessage({ message });
const foldCliLogin = Update.foldChild({
  update: CliLogin.update,
  read: (model: Model) => Option.fromNullishOr(model.cliLogin),
  write: (model, cliLogin) => ({ ...model, cliLogin }),
  toParentMessage: toCliLoginMessage,
});
const toExtensionAccessMessage = (
  message: typeof ExtensionAccess.Message.Type,
) => Message.GotExtensionAccessMessage({ message });
const foldExtensionAccess = Update.foldChild({
  update: ExtensionAccess.update,
  read: (model: Model) =>
    model.account ? Option.some(model.extensionAccess) : Option.none(),
  write: (model, extensionAccess) => ({ ...model, extensionAccess }),
  toParentMessage: toExtensionAccessMessage,
});

const applyNotification = (
  model: Model,
  outcome: Inbox.OutMessage,
): Update.Return<Model, Message> => {
  const result =
    outcome._tag === "Notify"
      ? Notifications.show(model.notifications, outcome.notification)
      : Notifications.dismiss(model.notifications, outcome.key);
  return {
    model: { ...model, notifications: result.model },
    commands: Command.mapMessages(result.commands ?? [], toNotificationMessage),
  };
};
const toNotificationMessage = (message: Notifications.Message) =>
  Message.GotNotificationMessage({ message });
const toReloadDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotReloadDialogMessage({ message });
const foldReloadDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.reloadDialog),
  write: (model, reloadDialog) => ({ ...model, reloadDialog }),
  toParentMessage: toReloadDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const ReloadApp = Command.define("ReloadApp", {
  args: {},
  messages: [Message.NavigationFinished],
  execute: () =>
    Effect.sync(() => {
      window.location.reload();
      return Message.NavigationFinished();
    }),
});
const hasUnsavedChanges = (model: Model) => {
  const { compose, quickReply } = model.inbox;
  const tagAction = model.tagSettings.action;
  return (
    Tasks.hasUnsavedChanges(model.tasks) ||
    Boolean(model.links.creation?.url) ||
    Boolean(quickReply.text || quickReply.html || quickReply.request) ||
    (compose.dialog.isOpen &&
      Boolean(
        compose.reply ||
        compose.body.text ||
        compose.body.html ||
        Object.values(compose.headers).some(Boolean) ||
        compose.attachments.length ||
        compose.loadingFiles,
      )) ||
    model.calendar.editor !== null ||
    model.calendar.calendarEditor !== null ||
    model.calendar.preview !== null ||
    model.people.dialog.isOpen ||
    model.people.directory.edit !== null ||
    model.tagSettings.name !== "" ||
    (tagAction?._tag === "Rename" && tagAction.name !== tagAction.tag.name) ||
    document.querySelector(".vault-item-form") !== null ||
    Array.from(
      document.querySelectorAll<HTMLInputElement>(
        ".account-form input:not([type=hidden]), #vault-setup input, vault-reader input",
      ),
    ).some((input) => input.value !== input.defaultValue)
  );
};
const foldNotifications = Update.foldChild({
  update: Notifications.update,
  read: (model: Model) => Option.some(model.notifications),
  write: (model, notifications) => ({ ...model, notifications }),
  toParentMessage: toNotificationMessage,
  foldOutMessage: (action: Notifications.Action) => (model) => {
    switch (action._tag) {
      case "ReloadApp":
        if (model.reloadDialog.isOpen) return { model };
        return hasUnsavedChanges(model)
          ? foldReloadDialog(model, Dialog.Message.RequestedOpen())
          : { model, commands: [ReloadApp({})] };
      case "RestoreContact":
        return foldPeople(
          model,
          People.Message.RequestedRestore({
            id: action.id,
            receipt: action.receipt,
            name: action.name,
          }),
        );
      case "RestoreMail":
        return foldInbox(
          model,
          Inbox.Message.ActivatedNotification({ action }),
        );
    }
  },
});
const toLinksMessage = (message: Links.Message) =>
  Message.GotLinksMessage({ message });
const toHomeMessage = (message: typeof Home.Message.Type) =>
  Message.GotHomeMessage({ message });
const foldHome = Update.foldChild({
  update: Home.update,
  read: (model: Model) =>
    model.account ? Option.some(model.home) : Option.none(),
  write: (model, home) => ({ ...model, home }),
  toParentMessage: toHomeMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const refreshHome = (model: Model) =>
  model.page === "home" && isOwner(model) && !isApproval(model)
    ? foldHome(model, Home.Message.RefreshRequested())
    : { model };
const foldLinksFeature = Update.foldChild({
  update: Links.update,
  read: (model: Model) =>
    model.account ? Option.some(model.links) : Option.none(),
  write: (model, links) => ({ ...model, links }),
  toParentMessage: toLinksMessage,
  foldOutMessage:
    (out: Links.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "SessionExpired")
        return update(model, Message.LoadedAccount({ account: null }));
      if (out._tag === "Created")
        return model.page === "links" && model.links.records !== null
          ? { model }
          : applyNotification(model, {
              _tag: "Notify",
              notification: {
                key: "links-create",
                variant: "Success",
                title: "Link saved.",
              },
            });
      return applyNotification(model, out);
    },
});

const toCalendarMessage = (message: typeof Calendar.Message.Type) =>
  Message.GotCalendarMessage({ message });
const foldCalendarFeature = Update.foldChild({
  update: Calendar.update,
  read: (model: Model) =>
    model.account ? Option.some(model.calendar) : Option.none(),
  write: (model, calendar) => ({ ...model, calendar }),
  toParentMessage: toCalendarMessage,
  foldOutMessage:
    (out: Calendar.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "SessionExpired")
        return update(model, Message.LoadedAccount({ account: null }));
      return model.page === "calendar"
        ? {
            model,
            commands: [
              Navigate({ href: calendarListPath(out.id), mode: "push" }),
            ],
          }
        : { model };
    },
});

const toTasksMessage = (message: Tasks.Message) =>
  Message.GotTasksMessage({ message });
const toCreationDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotCreationDialogMessage({ message });
const foldCreationDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.creationDialog),
  write: (model, creationDialog) => ({ ...model, creationDialog }),
  toParentMessage: toCreationDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const closeCreationMenu = (model: Model) =>
  foldCreationDialog(
    { ...model, creationMenu: null },
    Dialog.Message.RequestedClose(),
  );
const FocusCreationField = Command.define("FocusCreationField", {
  args: { id: Schema.String },
  messages: [Message.FocusedCreationField],
  execute: ({ id }) =>
    focus(`#${id}`).pipe(
      Effect.ignore,
      Effect.as(Message.FocusedCreationField()),
    ),
});
const foldTaskFeature = Update.foldChild({
  update: Tasks.update,
  read: (model: Model) =>
    model.account ? Option.some(model.tasks) : Option.none(),
  write: (model, tasks) => ({ ...model, tasks }),
  toParentMessage: toTasksMessage,
  foldOutMessage:
    (out: Tasks.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "SessionExpired")
        return update(model, Message.LoadedAccount({ account: null }));
      return model.page === "tasks"
        ? {
            model,
            commands: [
              Navigate({
                href: taskListPath(model.tasks.list),
                mode: out.mode,
              }),
            ],
          }
        : { model };
    },
});

const creationEditors = {
  task: { title: "Add task", focusId: Tasks.creationTitleId },
  document: { title: "New document", focusId: Files.creationTitleId },
  event: { title: "New event", focusId: Calendar.creationTitleId },
  link: { title: "Save link", focusId: Links.creationUrlId },
};

const creationEditor = (model: Model): keyof typeof creationEditors | null => {
  if (model.tasks.creation) return "task";
  if (model.files.creation) return "document";
  if (Calendar.hasGlobalEventEditor(model.calendar)) return "event";
  return model.links.creation ? "link" : null;
};

const foldCreationEditor = (model: Model, step: Update.Step<Model, Message>) =>
  Update.combine(model, [
    step,
    (next) => {
      const editor = creationEditor(next);
      if (creationEditor(model) === editor) return { model: next };
      if (!editor)
        return foldCreationDialog(next, Dialog.Message.RequestedClose());
      if (next.creationMenu)
        return {
          model: { ...next, creationMenu: null },
          commands: [
            FocusCreationField({ id: creationEditors[editor].focusId }),
          ],
        };
      return foldCreationDialog(next, Dialog.Message.RequestedOpen());
    },
  ]);

const foldTasks = (model: Model, message: Tasks.Message) =>
  foldCreationEditor(model, (next) => foldTaskFeature(next, message));

const foldCalendar = (model: Model, message: typeof Calendar.Message.Type) =>
  foldCreationEditor(model, (next) => foldCalendarFeature(next, message));

const foldLinks = (model: Model, message: Links.Message) =>
  foldCreationEditor(model, (next) =>
    Update.combine(next, [
      (current) => foldLinksFeature(current, message),
      // History navigation can reach Links while a global save holds the request slot.
      (current) =>
        model.links.request?.kind === "create" &&
        current.links.request === null &&
        current.page === "links"
          ? foldLinksFeature(current, Links.Message.Requested())
          : { model: current },
    ]),
  );

const toFilesMessage = (message: Files.Message) =>
  Message.GotFilesMessage({ message });
const fileUploadNotificationKey = "files-upload";
const foldFilesFeature = Update.foldChild({
  update: Files.update,
  read: (model: Model) =>
    model.account ? Option.some(model.files) : Option.none(),
  write: (model, files) => ({ ...model, files }),
  toParentMessage: toFilesMessage,
  foldOutMessage:
    (out: Files.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "SessionExpired")
        return update(model, Message.LoadedAccount({ account: null }));
      if (out._tag === "UploadFailed")
        return model.page !== "files"
          ? applyNotification(model, {
              _tag: "Notify",
              notification: {
                key: fileUploadNotificationKey,
                variant: "Error",
                title: out.error,
              },
            })
          : { model };
      if (out._tag === "OpenList")
        return model.page === "files"
          ? {
              model,
              commands: [Navigate({ href: filesPath, mode: out.mode })],
            }
          : { model };
      return Update.combine(model, [
        (current) =>
          applyNotification(current, {
            _tag: "DismissNotification",
            key: fileUploadNotificationKey,
          }),
        (current) => ({
          model: current,
          commands: [Navigate({ href: filePath(out.id), mode: "push" })],
        }),
      ]);
    },
});

const foldFiles = (model: Model, message: Files.Message) =>
  foldCreationEditor(model, (next) => foldFilesFeature(next, message));

const Navigate = Command.define("Navigate", {
  args: {
    href: Schema.String,
    mode: Schema.Literals(["push", "replace", "load"]),
  },
  messages: [Message.NavigationFinished],
  execute: ({ href, mode }) => {
    const navigate = {
      push: Navigation.pushUrl,
      replace: Navigation.replaceUrl,
      load: Navigation.load,
    }[mode];
    return navigate(href).pipe(Effect.as(Message.NavigationFinished()));
  },
});

const creationItems = [
  { value: "task", label: "Task", iconPaths: taskIconPaths },
  {
    value: "document",
    label: "Document",
    iconPaths: ["M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"],
  },
  { value: "event", label: "Event", iconPaths: calendarIconPaths },
  { value: "email", label: "Email", iconPaths: mailIconPaths },
  { value: "link", label: "Link", iconPaths: linkIconPaths },
  {
    value: "contact",
    label: "Contact",
    iconPaths: AppNavigation.contactsIconPaths,
  },
  {
    value: "upload",
    label: "Upload",
    iconPaths: uploadIconPaths,
  },
] as const;
const creationMenu = CommandMenu.create<
  (typeof creationItems)[number]["value"]
>({
  value: "upload",
  run: Files.openUploadPicker,
});
const toCreationMenu = (message: typeof CommandMenu.Message.Type) =>
  Message.GotCreationMenuMessage({ message });
const foldCreationMenu = Update.foldChild({
  update: creationMenu.update,
  read: (model: Model) => Option.fromNullishOr(model.creationMenu),
  write: (model, creationMenu) => ({ ...model, creationMenu }),
  toParentMessage: toCreationMenu,
  foldOutMessage:
    (out): Update.Step<Model, Message> =>
    (model) => {
      if (
        out._tag !== "Selected" ||
        (!isOwner(model) && !pilotCreation.has(out.value))
      )
        return { model };
      switch (out.value) {
        case "event":
          return foldCalendar(
            model,
            Calendar.Message.OpenedCreate({
              useCalendarContext: model.page === "calendar",
            }),
          );
        case "task":
          return foldTasks(model, Tasks.Message.OpenedCreate());
        case "document":
          return foldFiles(model, Files.Message.OpenedCreate());
        case "email":
          return Inbox.composeSender(model.inbox)
            ? closeCreationMenu({ ...model, pendingCreateAction: "email" })
            : { model };
        case "contact":
          return closeCreationMenu({
            ...model,
            pendingCreateAction: "contact",
          });
        case "link":
          return foldLinks(model, Links.Message.OpenedCreate());
        case "upload":
          return closeCreationMenu(model);
      }
    },
});

const canonicalMailNavigation = (url: Url.Url, route: Model["mailRoute"]) => {
  if (!route?.id) return;
  const pathname = mailMessagePage(route.folder, route.id);
  if (url.pathname !== pathname) {
    return Navigate({
      href: Url.toString({ ...url, pathname }),
      mode: "replace",
    });
  }
};

const readAccount = Effect.tryPromise(async () => {
  const response = await fetch("/api/me", { cache: "no-store" });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Account request failed");
  return Schema.decodeUnknownSync(Account)(await response.json());
});

const LoadAccount = Command.define("LoadAccount", {
  args: {},
  messages: [Message.LoadedAccount, Message.SessionCheckFailed],
  execute: () =>
    readAccount.pipe(
      Effect.map((account) => Message.LoadedAccount({ account })),
      Effect.catch(() => Effect.succeed(Message.SessionCheckFailed())),
    ),
});

const SignIn = Command.define("SignIn", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    Effect.gen(function* () {
      const form = document.getElementById("sign-in");
      if (!(form instanceof HTMLFormElement)) {
        return Message.RequestFailed({
          error: "Could not read the sign-in form.",
        });
      }

      // Keep the password out of Foldkit messages, state, and command arguments.
      const values = new FormData(form);
      form.reset();
      const email = values.get("email");
      const password = values.get("password");
      if (typeof email !== "string" || typeof password !== "string") {
        return Message.RequestFailed({
          error: "Enter your email and password.",
        });
      }

      const client = yield* AuthClient;
      yield* client.auth.signIn({ email, password });
      const account = yield* readAccount;
      if (account && connectingMcp) window.location.replace(mcpAuthorizePath);
      return account
        ? Message.LoadedAccount({ account })
        : Message.RequestFailed({
            error: "Could not start a session. Try again.",
          });
    }).pipe(
      Effect.provide(AuthClient.layerFetch),
      Effect.catch((error) =>
        Effect.succeed(
          Message.RequestFailed({
            error:
              error._tag === "PasswordRejected"
                ? "Email or password is incorrect."
                : "Could not sign in. Try again.",
          }),
        ),
      ),
    ),
});

const SignOut = Command.define("SignOut", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    Effect.gen(function* () {
      const client = yield* AuthClient;
      yield* client.auth.signOut();
      yield* Effect.tryPromise(clearPushAfterSignOut).pipe(Effect.ignore);
      return Message.LoadedAccount({ account: null });
    }).pipe(
      Effect.provide(AuthClient.layerFetch),
      Effect.catch(() =>
        Effect.succeed(
          Message.RequestFailed({ error: "Could not sign out. Try again." }),
        ),
      ),
    ),
});

const isApproval = (model: Model) =>
  connectingBitwarden ||
  connectingMcp ||
  model.cliLogin !== null ||
  model.extensionAccess.approvalId !== null ||
  model.extensionAccess.approved;

const closeFolderSheet = (model: Model): Update.Return<Model, Message> => {
  if (model.page === "home") return { model };
  if (model.page === "settings")
    return foldSettingsSheet(model, Sheet.Message.RequestedClose());
  if (model.page === "calendar")
    return foldCalendar(model, Calendar.closeFolderSheet());
  if (model.page === "tasks") return foldTasks(model, Tasks.closeFolderSheet());
  return model.page === "contacts"
    ? foldPeople(model, People.closeFolderSheet())
    : foldInbox(model, Inbox.closeFolderSheet());
};

const closeNavigationOverflow = (model: Model) =>
  model.navigation.overflow.isOpen
    ? foldNavigation(model, AppNavigation.closeOverflow())
    : { model };

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      'input, textarea, select, [role="textbox"], [role="combobox"]',
    ) !== null);

const isCreationShortcut = (event: KeyboardEvent) =>
  event.key.toUpperCase() === AppNavigation.creationShortcut &&
  !event.defaultPrevented &&
  !event.isComposing &&
  !event.repeat &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  !document.querySelector('dialog:modal, dialog[open][aria-modal="true"]') &&
  !isEditable(event.target) &&
  !isEditable(document.activeElement);

const subscriptions = Subscription.make<Model, Message>()((entry) => ({
  creationShortcut: entry(
    { active: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        active: model.account !== null && !isApproval(model),
      }),
      dependenciesToStream: ({ active }) =>
        active
          ? Stream.fromEventListener<KeyboardEvent>(document, "keydown").pipe(
              Stream.filter(isCreationShortcut),
              Stream.map(() => Message.OpenedCreationMenu()),
            )
          : Stream.empty,
    },
  ),
  folderSheet: entry(
    { open: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        open:
          model.inbox.folderSheet.isOpen ||
          model.people.directory.folderSheet.isOpen ||
          model.calendar.folderSheet.isOpen ||
          model.tasks.folderSheet.isOpen ||
          model.settingsSheet.isOpen,
      }),
      dependenciesToStream: ({ open }) =>
        open
          ? Stream.fromEventListener<MediaQueryListEvent>(
              matchMedia(workspaceDrawerMedia),
              "change",
            ).pipe(
              Stream.filter((event) => !event.matches),
              Stream.map(() => Message.RequestedFolderSheetClose()),
            )
          : Stream.empty,
    },
  ),
  workspaceChanges: entry(
    { generation: Schema.NullOr(Schema.Int), isOwner: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        isOwner: isOwner(model),
        generation:
          model.account !== null && !isApproval(model)
            ? model.notifications.generation
            : null,
      }),
      dependenciesToStream: ({ generation, isOwner }) =>
        generation !== null
          ? workspaceChanges(isOwner).pipe(
              Stream.map((change) => {
                if (change === "session-expired")
                  return Message.LoadedAccount({ account: null });
                if (typeof change !== "string" && "inboxVersion" in change)
                  return toInboxMessage(
                    Inbox.Message.LiveChanged({
                      version: change.inboxVersion,
                      refreshView: true,
                    }),
                  );
                if (typeof change !== "string")
                  return Message.DeployedTask({
                    generation,
                    deployment: change,
                  });
                switch (change) {
                  case inboxChanged:
                    return toHomeMessage(Home.Message.RefreshRequested());
                  case tasksChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "tasks",
                    });
                  case filesChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "files",
                    });
                  default:
                    return Message.ItemViewsRefreshRequested({});
                }
              }),
            )
          : Stream.empty,
    },
  ),
  itemVersions: entry(
    { active: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        active:
          model.account !== null &&
          !isApproval(model) &&
          (model.page === "home" ||
            model.page === "tasks" ||
            model.page === "files" ||
            model.tasks.creation !== null),
      }),
      dependenciesToStream: ({ active }) =>
        active
          ? Stream.fromSchedule(Schedule.spaced("30 seconds")).pipe(
              Stream.filter(() => document.visibilityState === "visible"),
              Stream.map(() => Message.ItemViewsRefreshRequested({})),
            )
          : Stream.empty,
    },
  ),
  taskRunExpiry: entry(
    { at: Schema.NullOr(Schema.Number) },
    {
      modelToDependencies: (model) => ({
        at:
          (model.page === "tasks" || showsHomeSource(model, "tasks")) &&
          model.account
            ? Tasks.nextRunExpiry(model.tasks)
            : null,
      }),
      dependenciesToStream: ({ at }) =>
        at === null
          ? Stream.empty
          : Stream.fromEffect(
              Effect.sleep(Math.max(0, at - Date.now())).pipe(
                Effect.map(() =>
                  toTasksMessage(
                    Tasks.Message.RunExpired({ at: Math.max(at, Date.now()) }),
                  ),
                ),
              ),
            ),
    },
  ),
}));

const isOwner = (model: Model) => model.account?.id === instanceOwnerId;

const pilotCreation = new Set(["task", "document", "link", "upload"]);

const showsHomeSource = (model: Model, source: Home.Selection["source"]) =>
  model.page === "home" && model.homeSelection?.source === source;

const loadHomeSelection = (model: Model): Update.Return<Model, Message> => {
  const selection = model.homeSelection;
  if (!selection) return { model };
  if (!model.home.request && Home.selectionMissing(selection, model.home.feed))
    return {
      model,
      commands: [Navigate({ href: workspacePath, mode: "replace" })],
    };
  const { source, id } = selection;
  switch (source) {
    case "tasks":
      return Update.combine(model, [
        (next) =>
          foldTasks(
            next,
            Tasks.Message.Opened({ id, list: null, refresh: true }),
          ),
        (next) => foldPeople(next, People.Message.RequestedSelf()),
      ]);
    case "documents":
      return foldFiles(model, Files.Message.Opened({ id, refresh: true }));
    case "mail":
      return foldInbox(
        model,
        Inbox.Message.Opened({ id, folder: "inbox", preview: true }),
      );
  }
};

const loadPage = (
  model: Model,
  previousPage?: Page,
): Update.Return<Model, Message> => {
  if (!model.account || isApproval(model)) return { model };
  if (!isOwner(model)) {
    const path = !AppNavigation.pilotPages.has(model.page)
      ? tasksPath
      : model.settingsSection &&
          !canAccessSettings(model.settingsSection, false)
        ? settingsSectionPath("account")
        : null;
    if (path)
      return { model, commands: [Navigate({ href: path, mode: "replace" })] };
  }
  if (model.page === "home")
    return Update.combine(model, [
      (next) => (previousPage === "home" ? { model: next } : refreshHome(next)),
      loadHomeSelection,
    ]);
  if (model.page === "links")
    return foldLinks(model, Links.Message.Requested());
  if (model.calendarRoute)
    return foldCalendar(
      model,
      Calendar.Message.Opened({
        id: model.calendarRoute.id,
        refresh: previousPage !== "calendar",
      }),
    );
  if (model.taskRoute) {
    const refresh = previousPage !== "tasks";
    const opened = Tasks.Message.Opened({ ...model.taskRoute, refresh });
    return Update.combine(model, [
      (next) => foldTasks(next, opened),
      (next) =>
        refresh && isOwner(next)
          ? foldPeople(next, People.Message.RequestedSelf())
          : { model: next },
    ]);
  }
  if (model.fileRoute)
    return foldFiles(
      model,
      Files.Message.Opened({
        id: model.fileRoute.id,
        refresh: previousPage !== "files",
      }),
    );
  if (model.page === "vault")
    return foldVaultSetup(model, VaultSetup.Message.Requested());
  const mail = model.mailRoute;
  if (mail)
    return Update.combine(model, [
      (next) =>
        previousPage === "mail"
          ? { model: next }
          : foldMailSettings(next, MailSettings.Message.RequestedMailboxes()),
      (next) =>
        foldInbox(
          next,
          Inbox.Message.Opened({
            ...mail,
            refresh: previousPage !== "mail",
          }),
        ),
    ]);
  if (model.peopleRoute)
    return foldPeople(
      model,
      People.Message.VisitedDirectory({
        id: model.peopleRoute.id,
        refresh: previousPage !== "contacts",
      }),
    );
  switch (model.settingsSection) {
    case "account":
      return Update.combine(model, [
        (next) =>
          applyNotification(next, {
            _tag: "DismissNotification",
            key: AccountSettings.notificationKey,
          }),
        (next) =>
          isOwner(next)
            ? foldPeople(next, People.Message.RequestedSelf())
            : { model: next },
      ]);
    case "mail":
      return foldMailSettings(model, MailSettings.Message.Requested());
    case "notifications":
      return foldPushSettings(model, PushSettings.Message.Requested());
    case "clients":
      return foldConnectedClients(model, ConnectedClients.Message.Requested());
    case "tags":
      return foldTagSettings(model, TagSettings.Message.Requested());
    case "admin":
    case null:
      return { model };
  }
};

const init: Runtime.RoutingApplicationInit<Model, Message> = (url) => {
  const fragment = Option.getOrUndefined(url.hash);
  const model: Model = {
    page: pageFor(url.pathname) ?? "home",
    navigation: AppNavigation.init(),
    account: null,
    appearance: AccountSettings.initialAppearance,
    sessionCheck: "checking",
    accountSettings: AccountSettings.initial,
    adminSettings: AdminSettings.initial,
    settingsSection: settingsSectionFor(url.pathname, fragment),
    settingsSheet: Sheet.init({ id: settingsSheetId }),
    tagSettings: TagSettings.initial,
    pushSettings: PushSettings.initial,
    mailSettings: MailSettings.initial,
    vaultSetup: VaultSetup.initial,
    vaultAutoLock: "navigation",
    inbox: Inbox.initial,
    home: Home.initial,
    homeSelection: Home.selectionFor(fragment),
    people: People.initial,
    calendar: Calendar.initial(),
    calendarRoute: calendarRouteFor(url.pathname),
    tasks: Tasks.initial,
    files: Files.initial,
    fileRoute: fileRouteFor(url.pathname),
    creationDialog: Dialog.init({ id: creationDialogId }),
    creationMenu: null,
    pendingCreateAction: null,
    taskRoute: taskRouteFor(url.pathname),
    mailRoute: mailRouteFor(url.pathname, fragment),
    peopleRoute: contactsRouteFor(url.pathname),
    signInNotice: null,
    links: Links.initial,
    notifications: Notifications.init(),
    reloadDialog: Dialog.init({ id: reloadDialogId }),
    connectedClients: ConnectedClients.initial,
    cliLogin: CliLogin.initial(),
    extensionAccess: ExtensionAccess.initial(),
    pending: false,
    error: null,
  };
  const commands: NonNullable<
    Update.Return<Model, Message>["commands"]
  >[number][] = [LoadAccount({})];
  const mailNavigation = canonicalMailNavigation(url, model.mailRoute);
  if (mailNavigation) commands.push(mailNavigation);
  return { model, commands };
};

const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match<Update.Return<Model, Message>>(message, {
    RequestedUrl: ({ request }) => {
      const href =
        request._tag === "Internal" ? Url.toString(request.url) : request.href;
      if (
        request._tag === "Internal" &&
        !isApproval(model) &&
        pageFor(request.url.pathname) &&
        mailboxFromSearch(Option.getOrElse(request.url.search, () => "")) ===
          selectedMailbox()
      ) {
        const from = Update.combine(model, [
          closeNavigationOverflow,
          closeFolderSheet,
        ]);
        if (href === window.location.href) return from;
        return {
          model: from.model,
          commands: [
            ...(from.commands ?? []),
            Navigate({ href, mode: "push" }),
          ],
        };
      }
      return { model, commands: [Navigate({ href, mode: "load" })] };
    },
    ChangedUrl: ({ url }) => {
      const page = pageFor(url.pathname) ?? "home";
      const fragment = Option.getOrUndefined(url.hash);
      const homeSelection =
        page === "home" ? Home.selectionFor(fragment) : null;
      const settingsSection = settingsSectionFor(url.pathname, fragment);
      const mailRoute = mailRouteFor(url.pathname, fragment);
      const calendarRoute = calendarRouteFor(url.pathname);
      const taskRoute = taskRouteFor(url.pathname);
      const fileRoute = fileRouteFor(url.pathname);
      const peopleRoute = contactsRouteFor(url.pathname);
      const sameRoute =
        page === model.page &&
        homeSelection?.source === model.homeSelection?.source &&
        homeSelection?.id === model.homeSelection?.id &&
        settingsSection === model.settingsSection &&
        calendarRoute?.id === model.calendarRoute?.id &&
        taskRoute?.id === model.taskRoute?.id &&
        taskRoute?.list === model.taskRoute?.list &&
        fileRoute?.id === model.fileRoute?.id &&
        mailRoute?.folder === model.mailRoute?.folder &&
        mailRoute?.id === model.mailRoute?.id &&
        mailRoute?.focusMessage === model.mailRoute?.focusMessage &&
        peopleRoute?.id === model.peopleRoute?.id &&
        peopleRoute?.section === model.peopleRoute?.section;
      const result = sameRoute
        ? { model }
        : Update.combine(model, [
            (next) =>
              next.page === "tasks" || showsHomeSource(next, "tasks")
                ? foldTasks(next, Tasks.Message.LeftTaskView())
                : { model: next },
            closeNavigationOverflow,
            closeFolderSheet,
            (next) =>
              next.page === "home" && page !== "home"
                ? foldHome(next, Home.Message.Left())
                : { model: next },
            (next) =>
              next.creationMenu ? closeCreationMenu(next) : { model: next },
            (next) =>
              loadPage(
                {
                  ...next,
                  page,
                  homeSelection,
                  settingsSection,
                  calendarRoute,
                  taskRoute,
                  fileRoute,
                  mailRoute,
                  peopleRoute,
                  pendingCreateAction: null,
                  error: null,
                },
                model.page,
              ),
            (next) =>
              next.page === "home" && !next.homeSelection && model.homeSelection
                ? foldHome(
                    next,
                    Home.Message.ReturnedToList({
                      selection: model.homeSelection,
                    }),
                  )
                : { model: next },
          ]);
      const canonicalNavigation = canonicalMailNavigation(url, mailRoute);
      return canonicalNavigation
        ? {
            ...result,
            commands: [...(result.commands ?? []), canonicalNavigation],
          }
        : result;
    },
    RequestedFolderSheetClose: () => closeFolderSheet(model),
    GotSettingsSheetMessage: ({ message }) => foldSettingsSheet(model, message),
    GotNavigationMessage: ({ message }) => foldNavigation(model, message),
    NavigationFinished: () => ({ model }),
    RetriedSessionCheck: () =>
      model.sessionCheck === "failed"
        ? {
            model: { ...model, sessionCheck: "checking" },
            commands: [LoadAccount({})],
          }
        : { model },
    SessionCheckFailed: () => ({ model: { ...model, sessionCheck: "failed" } }),
    SubmittedSignIn: () =>
      model.sessionCheck !== "resolved" || model.pending
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignIn({})],
          },
    ClickedSignOut: () =>
      model.pending
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignOut({})],
          },
    LoadedAccount: ({ account }) => {
      if (account?.id !== model.account?.id) forgetVaultKey();
      const cliLogin = CliLogin.initial();
      const next: Model = {
        page: model.page,
        navigation: AppNavigation.init(),
        account,
        appearance: AccountSettings.initialAppearance,
        sessionCheck: "resolved",
        accountSettings: AccountSettings.initial,
        adminSettings: AdminSettings.initial,
        settingsSection: model.settingsSection,
        settingsSheet: Sheet.init({ id: settingsSheetId }),
        tagSettings: TagSettings.initial,
        pushSettings: PushSettings.initial,
        mailSettings: MailSettings.initial,
        vaultSetup: VaultSetup.initial,
        vaultAutoLock: account ? readVaultAutoLock(account.id) : "navigation",
        inbox: Inbox.init(),
        home: Home.initial,
        homeSelection: model.homeSelection,
        people: People.init(),
        calendar: Calendar.initial(),
        calendarRoute: model.calendarRoute,
        tasks: Tasks.init(),
        files: Files.init(),
        fileRoute: model.fileRoute,
        creationDialog: Dialog.init({ id: creationDialogId }),
        creationMenu: null,
        pendingCreateAction: null,
        taskRoute: model.taskRoute,
        mailRoute: model.mailRoute,
        peopleRoute: model.peopleRoute,
        signInNotice: null,
        links: Links.initial,
        notifications: Notifications.clear(model.notifications),
        reloadDialog: Dialog.init({ id: reloadDialogId }),
        connectedClients: {
          ...ConnectedClients.initial,
          allowBitwarden: account?.id === instanceOwnerId,
        },
        cliLogin,
        extensionAccess: ExtensionAccess.initial(),
        pending: false,
        error: null,
      };
      if (account?.id === instanceOwnerId && connectingBitwarden)
        return {
          model: next,
          commands: [Navigate({ href: bitwardenAuthorization, mode: "load" })],
        };
      if (account && cliLogin)
        return foldCliLogin(next, CliLogin.Message.Requested());
      const result = loadPage(next);
      if (!account || !isOwner(next) || isApproval(next)) return result;
      const unread = foldInbox(result.model, Inbox.Message.RefreshedUnread());
      return {
        model: unread.model,
        commands: [...(result.commands ?? []), ...(unread.commands ?? [])],
      };
    },
    GotAppearanceMessage: ({ message }) => {
      const { account, appearance } = model;
      if (!account) return { model };
      const save = (theme: ThemePreference): Update.Return<Model, Message> => {
        if (
          model.pending ||
          appearance._tag === "Saving" ||
          theme === account.theme
        )
          return { model };
        const request = crypto.randomUUID();
        return {
          model: { ...model, appearance: { _tag: "Saving", request, theme } },
          commands: [
            Command.mapMessage(
              AccountSettings.SaveTheme({ requestId: request, theme }),
              toAppearanceMessage,
            ),
          ],
        };
      };
      switch (message._tag) {
        case "SelectedTheme":
          return isThemePreference(message.value)
            ? save(message.value)
            : { model };
        case "RetriedTheme":
          return appearance._tag === "Failed"
            ? save(appearance.theme)
            : { model };
        case "FinishedSavingTheme":
          if (
            appearance._tag !== "Saving" ||
            appearance.request !== message.request
          )
            return { model };
          if (message.outcome === "signed-out" && !model.pending)
            return update(model, Message.LoadedAccount({ account: null }));
          return {
            model:
              message.outcome === "saved"
                ? {
                    ...model,
                    account: { ...account, theme: appearance.theme },
                    appearance: AccountSettings.initialAppearance,
                  }
                : {
                    ...model,
                    appearance: { _tag: "Failed", theme: appearance.theme },
                  },
          };
      }
    },
    CompletedAccountSettingsRequest: ({ request, message }) =>
      model.accountSettings.request === request &&
      model.accountSettings.pending !== null
        ? update(model, Message.GotAccountSettingsMessage({ message }))
        : { model },
    GotPushSettingsMessage: ({ message }) => foldPushSettings(model, message),
    GotAdminSettingsMessage: ({ message }) => foldAdminSettings(model, message),
    GotMailSettingsMessage: ({ message }) =>
      message._tag === "SessionExpired" &&
      MailSettings.isCurrentRequest(model.mailSettings, message.request)
        ? update(model, Message.LoadedAccount({ account: null }))
        : foldMailSettings(model, message),
    GotAccountSettingsMessage: ({ message }) => {
      const account = model.account;
      if (!account) return { model };
      const settings = model.accountSettings;
      const focusAccountElement = (selector: string) =>
        Command.mapMessage(
          AccountSettings.FocusElement({ selector }),
          toAccountSettingsMessage,
        );
      const start = (
        pending: NonNullable<typeof settings.pending>,
        command: NonNullable<Update.Return<Model, Message>["commands"]>[number],
      ) => {
        if (model.pending || settings.pending) return { model };
        const request = crypto.randomUUID();
        return {
          model: {
            ...model,
            accountSettings: { ...settings, pending, request, error: "" },
          },
          commands: [
            Command.mapMessage(command, (message) =>
              message._tag === "GotAccountSettingsMessage"
                ? Message.CompletedAccountSettingsRequest({
                    request,
                    message: message.message,
                  })
                : message,
            ),
          ],
        };
      };
      const verified = () => ({
        model: {
          ...model,
          account: { ...account, emailVerified: true },
          accountSettings: AccountSettings.initial,
        },
      });
      const signedOut = (notice: string | null) => {
        const closing = foldAccountDialog(
          model,
          Dialog.Message.RequestedClose(),
        );
        const result = update(
          closing.model,
          Message.LoadedAccount({ account: null }),
        );
        return {
          model: { ...result.model, signInNotice: notice },
          commands: [...(closing.commands ?? []), ...(result.commands ?? [])],
        };
      };
      const result = AccountSettings.Message.match<
        Update.Return<Model, Message>
      >(message, {
        SendCode: () =>
          start(
            "send",
            Command.mapMessage(
              AccountSettings.SendCode({}),
              toAccountSettingsMessage,
            ),
          ),
        VerifyCode: () =>
          settings.verification
            ? start(
                "verify",
                Command.mapMessage(
                  AccountSettings.VerifyCode({
                    verification: settings.verification,
                  }),
                  toAccountSettingsMessage,
                ),
              )
            : { model },
        ChangePassword: () =>
          settings.dialog?.kind === "password"
            ? start(
                "password",
                Command.mapMessage(
                  AccountSettings.ChangePassword({}),
                  toAccountSettingsMessage,
                ),
              )
            : { model },
        CodeSent: ({ verification }) =>
          verification
            ? {
                model: {
                  ...model,
                  accountSettings: {
                    ...settings,
                    pending: null,
                    request: null,
                    verification,
                  },
                },
                commands: [focusAccountElement("#email-code")],
              }
            : verified(),
        EmailVerified: verified,
        PasswordChanged: () =>
          signedOut("Password changed. Sign in with your new password."),
        OpenDialog: ({ dialog }) => {
          if (
            model.pending ||
            settings.pending ||
            (dialog === "email" && !account.emailDeliveryEnabled)
          )
            return { model };
          const next = {
            ...model,
            accountSettings: {
              ...settings,
              dialog: { kind: dialog, key: crypto.randomUUID() },
              emailChange: null,
              error: "",
            },
          };
          return settings.modal.isOpen
            ? { model: next, commands: [focusAccountElement("#new-email")] }
            : foldAccountDialog(next, Dialog.Message.RequestedOpen());
        },
        CloseDialog: () =>
          settings.modal.isOpen && !model.pending && !settings.pending
            ? foldAccountDialog(
                {
                  ...model,
                  accountSettings: {
                    ...settings,
                    dialog: null,
                    emailChange: null,
                    error: "",
                  },
                },
                Dialog.Message.RequestedClose(),
              )
            : { model },
        GotDialogMessage: ({ message }) =>
          message._tag === "RequestedClose"
            ? update(
                model,
                toAccountSettingsMessage(AccountSettings.Message.CloseDialog()),
              )
            : foldAccountDialog(model, message),
        DialogUpdated: () => ({ model }),
        SubmitEmailChange: () =>
          settings.dialog?.kind === "email" && !settings.emailChange
            ? start(
                "send-email-change",
                Command.mapMessage(
                  AccountSettings.SubmitEmailChange({}),
                  toAccountSettingsMessage,
                ),
              )
            : { model },
        ConfirmEmailChange: () =>
          settings.dialog?.kind === "email" && settings.emailChange
            ? start(
                "confirm-email-change",
                Command.mapMessage(
                  AccountSettings.ConfirmEmailChange({
                    id: settings.emailChange.id,
                  }),
                  toAccountSettingsMessage,
                ),
              )
            : { model },
        EmailChangeStarted: ({ change }) => ({
          model: {
            ...model,
            accountSettings: {
              ...settings,
              pending: null,
              request: null,
              emailChange: change,
            },
          },
          commands: [focusAccountElement("#email-change-code")],
        }),
        EmailChanged: ({ oldAddressNotified }) =>
          signedOut(
            oldAddressNotified
              ? "Email changed. Sign in with your new address."
              : "Email changed. Sign in with your new address. Orumai could not send the notice to your old address.",
          ),
        SignedOut: () => signedOut(null),
        Failed: ({ error }) => ({
          model: {
            ...model,
            accountSettings: {
              ...settings,
              pending: null,
              request: null,
              error,
            },
          },
        }),
      });
      const feedback = AccountSettings.feedback(
        settings,
        message,
        model.settingsSection === "account",
      );
      if (!feedback) return result;
      const notified = applyNotification(result.model, feedback);
      return {
        model: notified.model,
        commands: [...(result.commands ?? []), ...(notified.commands ?? [])],
      };
    },
    GotCalendarMessage: ({ message }) => foldCalendar(model, message),
    GotTasksMessage: ({ message }) =>
      message._tag === "RefreshRequested" &&
      model.page !== "tasks" &&
      !showsHomeSource(model, "tasks") &&
      !model.tasks.creation
        ? { model }
        : foldTasks(model, message),
    GotFilesMessage: ({ message }) =>
      message._tag === "RefreshRequested" &&
      model.page !== "files" &&
      !showsHomeSource(model, "documents") &&
      !model.files.creation
        ? { model }
        : foldFiles(model, message),
    ItemViewsRefreshRequested: ({ source }) =>
      Update.combine(model, [
        refreshHome,
        (current) =>
          source === "files"
            ? { model: current }
            : update(current, toTasksMessage(Tasks.Message.RefreshRequested())),
        (current) =>
          source === "tasks"
            ? { model: current }
            : update(current, toFilesMessage(Files.Message.RefreshRequested())),
      ]),
    GotHomeMessage: ({ message }) => {
      if (
        message._tag === "SessionExpired" &&
        model.home.request === message.request
      )
        return update(model, Message.LoadedAccount({ account: null }));
      if (message._tag === "RefreshRequested") return refreshHome(model);
      const result = foldHome(model, message);
      if (
        message._tag === "Loaded" &&
        message.request === model.home.request &&
        model.page === "home" &&
        model.homeSelection &&
        Home.selectionMissing(model.homeSelection, message.feed)
      )
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({ href: workspacePath, mode: "replace" }),
          ],
        };
      return result;
    },
    OpenedCreationMenu: () =>
      model.account &&
      !isApproval(model) &&
      !model.creationMenu &&
      model.pendingCreateAction === null &&
      !creationEditor(model)
        ? foldCreationDialog(
            {
              ...model,
              creationMenu: CommandMenu.init({ id: "creation-command" }),
            },
            Dialog.Message.RequestedOpen(),
          )
        : { model },
    GotCreationDialogMessage: ({ message }) => {
      if (
        message._tag === "CompletedCloseDialog" &&
        model.pendingCreateAction
      ) {
        const next = { ...model, pendingCreateAction: null };
        return model.pendingCreateAction === "contact"
          ? foldPeople(next, People.Message.Created({ kind: "person" }))
          : foldInbox(next, Inbox.Message.OpenedCompose());
      }
      if (message._tag === "RequestedClose") {
        switch (creationEditor(model)) {
          case "task":
            return foldTasks(model, Tasks.Message.DismissedCreate());
          case "document":
            return foldFiles(model, Files.Message.DismissedCreate());
          case "event":
            return foldCalendar(model, Calendar.Message.ClosedEventEditor());
          case "link":
            return foldLinks(model, Links.Message.ClosedCreate());
          case null:
            return closeCreationMenu(model);
        }
      }
      const result = foldCreationDialog(model, message);
      return model.creationDialog.isOpen && !result.model.creationDialog.isOpen
        ? {
            ...result,
            model: {
              ...result.model,
              creationMenu: null,
              tasks: { ...result.model.tasks, creation: null },
              files: result.model.files.creation
                ? { ...result.model.files, creation: null, tagPicker: null }
                : result.model.files,
              links: { ...result.model.links, creation: null },
              calendar: Calendar.hasGlobalEventEditor(model.calendar)
                ? { ...result.model.calendar, editor: null }
                : result.model.calendar,
            },
          }
        : result;
    },
    FocusedCreationField: () => ({ model }),
    GotCreationMenuMessage: ({ message }) => foldCreationMenu(model, message),
    GotLinksMessage: ({ message }) =>
      model.pending &&
      ["SubmittedCreate", "RequestedDeletion", "Retried"].includes(message._tag)
        ? { model }
        : foldLinks(model, message),
    GotNotificationMessage: ({ message }) =>
      model.pending &&
      message._tag === "GotToast" &&
      message.message._tag === "ActivatedToastAction"
        ? { model }
        : foldNotifications(model, message),
    DeployedTask: ({ generation, deployment }) =>
      !model.account || generation !== model.notifications.generation
        ? { model }
        : applyNotification(model, {
            _tag: "Notify",
            notification: {
              key: "task-deployment",
              variant: "Success",
              title: `Deployed: ${deployment.title}`,
              action: Notifications.Action.ReloadApp(),
            },
          }),
    GotReloadDialogMessage: ({ message }) => foldReloadDialog(model, message),
    ConfirmedReload: () =>
      model.reloadDialog.isOpen
        ? { model, commands: [ReloadApp({})] }
        : { model },
    RequestFailed: ({ error }) => ({
      model: { ...model, pending: false, error },
    }),
    GotVaultSetupMessage: ({ message }) => foldVaultSetup(model, message),
    SelectedVaultAutoLock: ({ value }) => {
      if (!model.account || !isOwner(model) || !isVaultAutoLock(value))
        return { model };
      saveVaultAutoLock(model.account.id, value);
      if (value === "navigation") forgetVaultKey();
      return { model: { ...model, vaultAutoLock: value } };
    },
    GotPeopleMessage: ({ message }) => {
      const { selfRequest, loadRequest, saveRequest, directory } = model.people;
      if (
        message._tag === "SessionExpired" &&
        ([
          selfRequest,
          loadRequest,
          saveRequest,
          directory.listRequest,
          directory.editRequest,
          directory.deletion?.request,
        ].includes(message.request) ||
          Object.hasOwn(directory.restorations, message.request))
      )
        return update(model, Message.LoadedAccount({ account: null }));
      const result = foldPeople(model, message);
      const deleted =
        message._tag === "DeletedRecord" &&
        message.request === directory.deletion?.request
          ? directory.deletion
          : null;
      if (
        deleted &&
        model.page === "contacts" &&
        model.peopleRoute?.id === deleted.id
      )
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({ href: contactsListPath(deleted.kind), mode: "replace" }),
          ],
        };
      const saved =
        message._tag === "Saved" &&
        (message.request === saveRequest ||
          message.request === directory.editRequest);
      const restored =
        message._tag === "RestoredRecord" &&
        directory.restorations[message.request]?.id === message.person.id;
      if (
        (model.page !== "mail" && !showsHomeSource(model, "mail")) ||
        !(saved || deleted || restored)
      )
        return result;
      const inbox = foldInbox(result.model, Inbox.Message.UpdatedProfiles());
      return {
        model: inbox.model,
        commands: [...(result.commands ?? []), ...(inbox.commands ?? [])],
      };
    },
    GotInboxMessage: ({ message }) => {
      if (message._tag === "RequestedPerson")
        return foldPeople(
          model,
          People.Message.Opened({
            address: message.address,
            suggestedName: message.name,
            ...(message.canLinkSender ? { canLinkSender: true } : {}),
            ...(message.suggestedCompany
              ? { suggestedKind: "company" as const }
              : {}),
            ...(message.suggestedDomain
              ? { suggestedDomain: message.suggestedDomain }
              : {}),
          }),
        );
      if (message._tag === "LiveChanged" && model.page !== "mail")
        return Update.combine(model, [
          (next) =>
            foldInbox(
              next,
              Inbox.Message.LiveChanged({
                version: message.version,
                refreshView: showsHomeSource(next, "mail"),
              }),
            ),
          refreshHome,
        ]);
      if (
        message._tag === "RequestedBack" &&
        model.account &&
        model.mailRoute?.id
      ) {
        return {
          model,
          commands: [
            Navigate({
              href: selectedMailboxUrl(folderPath(model.mailRoute.folder)),
              mode: "push",
            }),
          ],
        };
      }
      const deleting = model.inbox.deleteRequest;
      const moving = model.inbox.archiveRequest;
      if (
        message._tag === "SessionExpired" &&
        (message.request === model.inbox.listRequest?.id ||
          message.request === model.inbox.filters.contactsRequest ||
          message.request === model.inbox.entryRequest ||
          message.request === model.inbox.imageRequest ||
          message.request === model.inbox.recovery.request ||
          message.request === model.inbox.threadRequest ||
          message.request === model.inbox.unreadRequest ||
          Object.values(model.inbox.readRequests).some(
            ({ request }) => request === message.request,
          ) ||
          message.request === model.inbox.compose.request ||
          message.request === model.inbox.quickReply.request ||
          message.request === model.inbox.senderRuleRequest?.request ||
          message.request === model.inbox.attachmentPreview.preview?.request ||
          message.request === model.inbox.emptyTrashRequest ||
          message.request === deleting?.request ||
          message.request === moving?.request)
      ) {
        return update(model, Message.LoadedAccount({ account: null }));
      }
      const result = foldInbox(model, message);
      if (
        message._tag === "ToggledSplitView" &&
        model.inbox.layout.split &&
        !result.model.inbox.layout.split &&
        model.mailRoute?.id
      )
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({
              href: selectedMailboxUrl(folderPath(model.mailRoute.folder)),
              mode: "push",
            }),
          ],
        };
      if (
        message._tag === "GotRecoveryMessage" &&
        message.message._tag === "Restored" &&
        model.inbox.recovery.request === message.message.request &&
        model.inbox.recovery.restoring === message.message.id &&
        model.mailRoute?.folder === "trash" &&
        model.mailRoute.id &&
        (message.message.members?.ids ?? [message.message.id]).includes(
          model.mailRoute.id,
        )
      )
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({
              href: selectedMailboxUrl(folderPath("trash")),
              mode: "replace",
            }),
          ],
        };
      if (
        message._tag === "ArchiveChanged" &&
        moving?.request === message.request &&
        moving.selected &&
        moving.folder === (moving.archived ? "inbox" : "archive") &&
        model.mailRoute?.folder === moving.folder &&
        model.mailRoute.id === moving.selected
      ) {
        const items = model.inbox.list?.messages ?? [];
        const index = items.findIndex(
          ({ id }) => id === moving.id || id === moving.selected,
        );
        const next =
          index === -1 ? undefined : (items[index + 1] ?? items[index - 1]);
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({
              href: selectedMailboxUrl(
                next
                  ? mailMessagePage(moving.folder, next.id)
                  : folderPath(moving.folder),
              ),
              mode: "replace",
            }),
          ],
        };
      }
      if (
        message._tag === "DeletedEntry" &&
        deleting?.request === message.request &&
        deleting.id === message.id &&
        Boolean(deleting.conversationView) === Boolean(message.conversation) &&
        model.mailRoute?.id &&
        model.mailRoute.folder !== "trash" &&
        (message.conversation?.ids ?? [message.id]).includes(model.mailRoute.id)
      ) {
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({
              href: selectedMailboxUrl(folderPath(model.mailRoute.folder)),
              mode: "replace",
            }),
          ],
        };
      }
      return result;
    },
    GotConnectedClientsMessage: ({ message }) =>
      foldConnectedClients(model, message),
    GotTagSettingsMessage: ({ message }) => foldTagSettings(model, message),
    GotCliLoginMessage: ({ message }) => foldCliLogin(model, message),
    GotExtensionAccessMessage: ({ message }) =>
      foldExtensionAccess(model, message),
  });

const accountSettingsView = (model: Model, h: HtmlBuilder<Message>) => [
  ...(isOwner(model)
    ? [
        h.section(
          [h.Class("settings-section"), h.AriaLabelledBy("settings-profile")],
          [
            h.h2([h.Id("settings-profile")], ["Profile"]),
            itemGroup(
              [
                item(
                  {
                    key: "settings-profile",
                    title: model.people.self?.name || "Your profile",
                    media: People.profileAvatar(
                      h,
                      model.people.self,
                      model.people.self?.managedAddresses[0] ??
                        model.account?.email ??
                        "",
                      {
                        imageMounted: toPeopleMessage(People.Message.Mounted()),
                      },
                    ),
                    action: button(
                      {
                        size: "sm",
                        variant: "outline",
                        dialogId: People.dialogId,
                        onClick: toPeopleMessage(
                          People.Message.Opened({ address: null }),
                        ),
                        children: ["Edit profile"],
                      },
                      h,
                    ),
                  },
                  h,
                ),
              ],
              h,
            ),
          ],
        ),
      ]
    : []),
  ...(model.account
    ? [
        AccountSettings.appearanceView(
          model.account.theme,
          model.appearance,
          model.pending,
          h,
          toAppearanceMessage,
        ),
        ...(isOwner(model)
          ? [
              h.section(
                [
                  h.Class("settings-section"),
                  h.AriaLabelledBy("settings-vault"),
                ],
                [
                  h.h2([h.Id("settings-vault")], ["Vault"]),
                  nativeSelect(
                    {
                      label: "Vault auto-lock",
                      value: model.vaultAutoLock,
                      options: [
                        { value: "navigation", label: "Lock on navigation" },
                        { value: "sign-out", label: "Lock on sign out" },
                      ],
                      attributes: [h.AriaDescribedBy("vault-auto-lock-help")],
                      onChange: (value) =>
                        Message.SelectedVaultAutoLock({ value }),
                    },
                    h,
                  ),
                  h.p(
                    [h.Id("vault-auto-lock-help")],
                    [
                      "This setting applies to this browser. Refreshing or closing the tab always locks the vault.",
                    ],
                  ),
                ],
              ),
            ]
          : []),
        h.section(
          [h.Class("settings-section"), h.AriaLabelledBy("settings-account")],
          [
            h.h2([h.Id("settings-account")], ["Sign-in and security"]),
            ...AccountSettings.view(
              model.account,
              model.accountSettings,
              model.pending,
              h,
              toAccountSettingsMessage,
              button(
                {
                  size: "sm",
                  variant: "ghost",
                  disabled:
                    model.pending ||
                    model.accountSettings.pending !== null ||
                    model.connectedClients.request !== null,
                  onClick: Message.ClickedSignOut(),
                  children: ["Sign out"],
                },
                h,
              ),
            ),
          ],
        ),
      ]
    : []),
];

const settingsView = (model: Model, h: HtmlBuilder<Message>) => {
  const owner = isOwner(model);
  const requestedSection = model.settingsSection ?? "account";
  const section = canAccessSettings(requestedSection, owner)
    ? requestedSection
    : "account";
  const navigation = settingsNavigation(section, owner, h);
  const content = {
    account: () => accountSettingsView(model, h),
    notifications: () => [
      PushSettings.view(model.pushSettings, toPushSettingsMessage, h),
    ],
    mail: () => [
      h.submodel({
        slotId: "mail-settings",
        view: MailSettings.view,
        model: model.mailSettings,
        toParentMessage: toMailSettingsMessage,
      }),
    ],
    clients: () => [
      h.submodel({
        slotId: "connected-clients",
        view: ConnectedClients.view,
        model: model.connectedClients,
        toParentMessage: toConnectedClientsMessage,
      }),
    ],
    tags: () => [
      h.submodel({
        slotId: "tag-settings",
        view: TagSettings.view,
        model: model.tagSettings,
        toParentMessage: toTagSettingsMessage,
      }),
    ],
    admin: () => [
      h.submodel({
        slotId: "admin-settings",
        view: AdminSettings.view,
        model: model.adminSettings,
        toParentMessage: toAdminSettingsMessage,
      }),
    ],
  }[section]();

  return workspace(
    {
      className: "workspace-stacked settings-workspace",
      header: screenHeader(
        {
          title: settingsSectionLabel(section),
          navigation: [
            h.div(
              [h.Class("workspace-drawer-trigger")],
              [
                button(
                  {
                    variant: "ghost",
                    size: "icon-sm",
                    ariaLabel: "Settings sections",
                    dialogId: model.settingsSheet.id,
                    onClick: toSettingsSheetMessage(
                      Sheet.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
        },
        h,
      ),
      sidebar: { title: "Settings", content: navigation },
      hasSelection: false,
      list: h.div(
        [h.Class("workspace-list")],
        [
          h.div(
            [h.Key(section), h.Class("workspace-results")],
            [h.div([h.Class("settings-content")], content)],
          ),
        ],
      ),
      sheet: Sheet.sheet(
        {
          model: model.settingsSheet,
          title: "Settings sections",
          content: navigation,
          toParentMessage: toSettingsSheetMessage,
        },
        h,
      ),
    },
    h,
  );
};

const signInView = (model: Model, h: HtmlBuilder<Message>) =>
  h.form(
    [h.Id("sign-in"), h.Method("post"), h.OnSubmit(Message.SubmittedSignIn())],
    [
      ...(model.cliLogin
        ? [h.p([], ["Sign in to connect the Orumai CLI."])]
        : model.extensionAccess.approvalId
          ? [h.p([], ["Sign in to connect the Orumai extension."])]
          : []),
      field(
        "Email",
        input(
          [
            h.Id("email"),
            h.Name("email"),
            h.Type("email"),
            h.Autocomplete("username"),
            h.Required(true),
          ],
          h,
        ),
        h,
      ),
      field(
        "Password",
        input(
          [
            h.Id("password"),
            h.Name("password"),
            h.Type("password"),
            h.Autocomplete("current-password"),
            h.Required(true),
          ],
          h,
        ),
        h,
      ),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      button(
        {
          type: "submit",
          disabled: model.pending,
          focusableWhenDisabled: true,
          children: [model.pending ? "Signing in…" : "Sign in"],
        },
        h,
      ),
      h.a([h.Href(forgotPasswordPage)], ["Forgot password?"]),
    ],
  );

const approvalView = (model: Model, h: HtmlBuilder<Message>) => {
  if (connectingBitwarden && !isOwner(model))
    return h.p([], ["Bitwarden access is unavailable for this account."]);
  if (connectingMcp)
    return h.a([h.Href(mcpAuthorizePath)], ["Continue to MCP approval"]);
  if (model.cliLogin)
    return h.submodel({
      slotId: "cli-login",
      view: CliLogin.view,
      model: model.cliLogin,
      toParentMessage: toCliLoginMessage,
    });
  return h.submodel({
    slotId: "extension-access",
    view: ExtensionAccess.view,
    model: model.extensionAccess,
    toParentMessage: toExtensionAccessMessage,
  });
};

const pageView = (model: Model, h: HtmlBuilder<Message>): Document => {
  if (model.sessionCheck === "checking") {
    return {
      title: appName,
      body: h.main(
        [h.Class("session-check-loading")],
        [spinner("Checking your session…", h)],
      ),
    };
  }
  if (model.sessionCheck === "failed") {
    return {
      title: appName,
      body: h.main(
        [h.Class("standalone")],
        [
          h.h1([], [appName]),
          h.p([h.Role("alert")], ["Could not check your session."]),
          h.button(
            [h.Type("button"), h.OnClick(Message.RetriedSessionCheck())],
            ["Retry"],
          ),
        ],
      ),
    };
  }
  const error = h.p([h.Role("alert")], [model.error ?? ""]);
  if (!model.account || isApproval(model)) {
    return {
      title: appName,
      body: h.main(
        [h.Class("standalone")],
        [
          h.h1([], [appName]),
          ...(connectingBitwarden && !model.account
            ? [h.p([], ["Sign in to connect Bitwarden to Orumai."])]
            : []),
          ...(connectingMcp && !model.account
            ? [h.p([], ["Sign in to connect Codex to Orumai."])]
            : []),
          ...(model.signInNotice
            ? [h.p([h.Role("status")], [model.signInNotice])]
            : []),
          model.account ? approvalView(model, h) : signInView(model, h),
          ...(model.account ? [error] : []),
        ],
      ),
    };
  }
  const title = {
    home: "Home",
    links: "Links",
    mail: "Mail",
    calendar: "Calendar",
    tasks: "Tasks",
    files: "Files",
    vault: "Vault",
    contacts: "Contacts",
    settings: "Settings",
  }[model.page];
  const menu = model.creationMenu;
  const editor = creationEditor(model);
  return {
    title: `${title} · ${appName}`,
    body: h.div(
      [h.Class("app-shell")],
      [
        AppNavigation.navigationView(
          model.page,
          Inbox.visibleUnreadCount(model.inbox),
          isOwner(model),
          model.navigation,
          {
            dialogId: model.creationDialog.id,
            onClick: Message.OpenedCreationMenu(),
          },
          toNavigationMessage,
          h,
        ),
        h.main(
          [h.Class("page"), h.AriaLabel(title)],
          [
            {
              home: () =>
                Home.view(
                  model.home,
                  model.homeSelection,
                  homeDetail(model, h),
                  toHomeMessage,
                  h,
                ),
              links: () =>
                h.submodel({
                  slotId: "links",
                  view: Links.view,
                  model: model.links,
                  viewInputs: {
                    disabled: model.pending,
                  },
                  toParentMessage: toLinksMessage,
                }),
              mail: () =>
                h.submodel({
                  slotId: "inbox",
                  view: Inbox.view,
                  model: model.inbox,
                  viewInputs: {
                    mailboxes: model.mailSettings.mailboxes,
                    mailboxesError:
                      model.mailSettings.mailboxes === null
                        ? model.mailSettings.error
                        : "",
                  },
                  toParentMessage: toInboxMessage,
                }),
              calendar: () =>
                h.submodel({
                  slotId: "calendar",
                  view: Calendar.view,
                  model: model.calendar,
                  toParentMessage: toCalendarMessage,
                }),
              tasks: () =>
                h.submodel({
                  slotId: "tasks",
                  view: tasksView,
                  model: model.tasks,
                  viewInputs: {
                    owner: model.people.self,
                    ownerEmail: model.account?.email ?? "",
                  },
                  toParentMessage: toTasksMessage,
                }),
              files: () =>
                h.submodel({
                  slotId: "files",
                  view: filesView,
                  model: model.files,
                  toParentMessage: toFilesMessage,
                }),
              vault: () =>
                h.submodel({
                  slotId: "vault-setup",
                  view: VaultSetup.view,
                  model: model.vaultSetup,
                  viewInputs: { autoLock: model.vaultAutoLock },
                  toParentMessage: toVaultSetupMessage,
                }),
              contacts: () =>
                h.submodel({
                  slotId: "people-directory",
                  view: PeopleDirectory.view,
                  model: model.people.directory,
                  viewInputs: {
                    section: model.peopleRoute?.section ?? "person",
                  },
                  toParentMessage: toPeopleMessage,
                }),
              settings: () => settingsView(model, h),
            }[model.page](),
            error,
          ],
        ),
        h.submodel({
          slotId: "person-editor",
          view: People.view,
          model: model.people,
          toParentMessage: toPeopleMessage,
        }),
        h.submodel({
          slotId: "mail-composer",
          view: Inbox.composeView,
          model: model.inbox,
          toParentMessage: toInboxMessage,
        }),
        // The native picker can finish after the Create menu closes.
        h.input([
          h.Type("file"),
          h.Id(Files.createUploadInputId),
          h.Hidden(true),
          h.Disabled(model.pending || model.files.request !== null),
          h.OnChange((value) =>
            toFilesMessage(
              Files.Message.PickedFile({
                selected: value !== "",
              }),
            ),
          ),
        ]),
        Dialog.view(
          {
            model: model.creationDialog,
            title: menu || !editor ? "Create" : creationEditors[editor].title,
            size:
              editor === "task" || editor === "document"
                ? "extra-wide"
                : undefined,
            padded: menu === null && editor !== "task" && editor !== "document",
            showHeader:
              menu === null && editor !== "task" && editor !== "document",
            showCloseButton: false,
            content: (initialFocus) => {
              if (menu)
                return creationMenu.view(
                  {
                    model: menu,
                    items: creationItems.filter(
                      ({ value }) =>
                        (isOwner(model) || pilotCreation.has(value)) &&
                        (value !== "email" ||
                          Inbox.composeSender(model.inbox)) &&
                        (value !== "upload" ||
                          (!model.pending && model.files.request === null)),
                    ),
                    searchLabel: "Search create options",
                    initialFocus,
                    toParentMessage: toCreationMenu,
                  },
                  h,
                );
              switch (editor) {
                case "event":
                  return h.submodel({
                    slotId: "event-creation",
                    view: Calendar.createView,
                    model: model.calendar,
                    viewInputs: initialFocus,
                    toParentMessage: toCalendarMessage,
                  });
                case "task":
                  return h.submodel({
                    slotId: "task-creation",
                    view: taskCreateView,
                    model: model.tasks,
                    viewInputs: {
                      initialFocus,
                      owner: model.people.self,
                      ownerEmail: model.account?.email ?? "",
                    },
                    toParentMessage: toTasksMessage,
                  });
                case "document":
                  return h.submodel({
                    slotId: "document-creation",
                    view: documentCreateView,
                    model: model.files,
                    viewInputs: initialFocus,
                    toParentMessage: toFilesMessage,
                  });
                case "link":
                  return h.submodel({
                    slotId: "link-creation",
                    view: Links.createView,
                    model: model.links,
                    viewInputs: { initialFocus, disabled: model.pending },
                    toParentMessage: toLinksMessage,
                  });
                case null:
                  return h.empty;
              }
            },
            toParentMessage: toCreationDialogMessage,
          },
          h,
        ),
      ],
    ),
  };
};

const homeDetail = (model: Model, h: HtmlBuilder<Message>) => {
  if (
    !model.homeSelection ||
    Home.selectionMissing(model.homeSelection, model.home.feed)
  )
    return h.empty;
  switch (model.homeSelection.source) {
    case "tasks":
      return h.submodel({
        slotId: "home-task-detail",
        view: taskDetailView,
        model: model.tasks,
        viewInputs: {
          owner: model.people.self,
          ownerEmail: model.account?.email ?? "",
        },
        toParentMessage: toTasksMessage,
      });
    case "documents":
      return h.submodel({
        slotId: "home-document-detail",
        view: fileDetailView,
        model: model.files,
        toParentMessage: toFilesMessage,
      });
    case "mail":
      return h.submodel({
        slotId: "home-mail-detail",
        view: Inbox.detailView,
        model: model.inbox,
        toParentMessage: toInboxMessage,
      });
  }
};

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const page = pageView(model, h);
  return {
    ...page,
    body: h.div(
      [],
      [
        page.body,
        notificationView(model.notifications, toNotificationMessage, h),
        ...(model.account
          ? [
              Dialog.view(
                {
                  model: model.reloadDialog,
                  title: "Reload app?",
                  alertDescription: "Reloading will discard unsaved changes.",
                  toParentMessage: toReloadDialogMessage,
                  content: (initialFocus) =>
                    Dialog.footer(
                      [
                        button(
                          {
                            variant: "outline",
                            attributes: initialFocus,
                            onClick: toReloadDialogMessage(
                              Dialog.Message.RequestedClose(),
                            ),
                            children: ["Cancel"],
                          },
                          h,
                        ),
                        button(
                          {
                            variant: "destructive",
                            onClick: Message.ConfirmedReload(),
                            children: ["Reload and discard changes"],
                          },
                          h,
                        ),
                      ],
                      h,
                    ),
                },
                h,
              ),
            ]
          : []),
      ],
    ),
  };
};

const themeFor = (model: Model) =>
  model.account
    ? AccountSettings.displayedTheme(model.account.theme, model.appearance)
    : "system";

const updateWithTheme = (model: Model, message: Message) => {
  const result = update(model, message);
  const theme = themeFor(result.model);
  // Project the preference before Foldkit renders the next workspace frame.
  if (theme !== themeFor(model)) AccountSettings.applyDocumentTheme(theme);
  return result;
};

// Extension and Bitwarden approvals can arrive in fragments that the Worker never sees.
const rootHandoff =
  initialUrl.pathname === "/" &&
  (connectingBitwarden ||
    connectingMcp ||
    CliLogin.initial() !== null ||
    ExtensionAccess.initial().approvalId !== null);

const showPageNotFound = () => {
  document.title = `Page not found · ${appName}`;
  const main = document.createElement("main");
  main.className = "standalone";
  const heading = document.createElement("h1");
  heading.textContent = "Page not found";
  const link = document.createElement("a");
  link.href = workspacePath;
  link.textContent = "Open Orumai";
  main.append(heading, link);
  document.getElementById("root")?.append(main);
};

if (bitwardenAuthorization && !connectingBitwarden) {
  window.location.replace(bitwardenAuthorization);
} else if (PasswordRecovery.isRecoveryPage(initialUrl.pathname)) {
  PasswordRecovery.run(initialUrl.pathname);
} else if (pageFor(initialUrl.pathname) || rootHandoff) {
  // Page history can restore this document and its JavaScript heap.
  window.addEventListener("pagehide", forgetVaultKey);
  if (window.isSecureContext && "serviceWorker" in navigator)
    void registerServiceWorker().catch(() => {
      /* Settings exposes registration failures. */
    });

  Runtime.run(
    Runtime.makeApplication({
      Model,
      init,
      update: updateWithTheme,
      view,
      subscriptions,
      routing: {
        onUrlRequest: (request) => Message.RequestedUrl({ request }),
        onUrlChange: (url) => Message.ChangedUrl({ url }),
      },
      container: document.getElementById("root"),
    }),
  );
} else if (initialUrl.pathname === "/" && initialUrl.hash === "#cli-access") {
  initialUrl.pathname = settingsSectionPath("clients");
  window.location.replace(initialUrl);
} else if (initialUrl.pathname === "/") {
  void Effect.runPromise(
    readAccount.pipe(Effect.orElseSucceed(() => null)),
  ).then((account) => {
    if (account) window.location.replace(workspacePath);
    else showPageNotFound();
  });
} else {
  showPageNotFound();
}
