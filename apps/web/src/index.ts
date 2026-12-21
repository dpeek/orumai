import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import {
  attribute,
  applyAttributes,
  key,
  booleanAttribute,
  property,
  listen,
} from "@orumai/ui/view-attributes";
import { renderSection } from "./render-section.ts";
import * as CreationDraft from "./creation-draft.ts";
import { view as creationDraftView } from "./creation-draft-view.ts";
import {
  CreationWorkspaces,
  creationProblems,
} from "./creation-destination.ts";
import { mailSettings } from "./mail-settings.ts";
import {
  sameItemReference,
  type WorkspaceItemRef,
} from "./item-reference-contract.ts";
import {
  mailboxFromSearch,
  selectedMailbox,
  selectedMailboxUrl,
} from "./mailbox-client.ts";
import "./mail-editor.ts";
import "./markdown-editor.ts";
import { PushSettings } from "./push-settings.ts";
import { registerServiceWorker } from "./push-browser.ts";
import { appName, workspacePath } from "@orumai/core";
import {
  button,
  calendarIconPaths,
  createCommandMenu,
  Dialog,
  linkIconPaths,
  mailIconPaths,
  navigationDrawer,
  outlineIcon,
  peopleIconPaths,
  sidebarGroup,
  taskIconPaths,
  uploadIconPaths,
  AlertDialog,
  ToastStack,
  spinner,
} from "@orumai/ui";
import { Effect, Layer, Option, Schedule, Schema, Stream } from "effect";
import * as UI from "effect/ui";
import { defaultToastLimit } from "@orumai/ui/toast-entry";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { routeSubscriptions } from "./route-subscriptions.ts";
import { focus } from "./route-dom.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { ThemePreference } from "./account-contract.ts";
import * as AccountPreferences from "./account-preferences.ts";
import * as AccountProfile from "./account-profile.ts";
import * as AccountSecurity from "./account-security.ts";
import * as AccountSettings from "./account-settings.ts";
import { invitationSettings } from "./invitation-settings.ts";
import * as UserDirectory from "./user-directory.ts";
import * as UserSettings from "./user-settings.ts";
import { Account, instanceOwnerId } from "./auth-contract.ts";
import { clearReplicaCaches } from "./browser-replica-caches.ts";
import { checkBrowserSession, signIn, signOut } from "./browser-session.ts";
import {
  changeLocation,
  locationChanged,
  requestedHref,
} from "./browser-history.ts";
import { signInForm } from "./sign-in-form.ts";
import { viewDispatch, withViewDispatch } from "@orumai/ui/view-attributes";
import {
  markBrowserSessionChanged,
  sessionChangeKey,
} from "./browser-session-change.ts";
import * as Calendar from "./calendar.ts";
import * as CalendarView from "./calendar-view.ts";
import {
  calendarAccessDuration,
  readCalendarAccess,
} from "./calendar-cache.ts";
import { calendarReplica } from "./calendar-replica.ts";
import { Chat, Events as ChatEvents } from "./chat.ts";
import * as Decisions from "./decisions.ts";
import { decisionsChanged } from "./decisions-contract.ts";
import { decisionsHref } from "./decisions-route.ts";
import { view as decisionsView } from "./decisions-view.ts";
import { chatConversationPath } from "./chat-route.ts";
import {
  changedChatChannel,
  chatHistoryInvalidated,
  chatMembershipsChanged,
  chatPath,
  ChatConversationId,
  isChatChannelChange,
} from "./chat-contract.ts";
import {
  collectionHref,
  collectionReturnFor,
  sameCollectionLocation,
  searchSelectionHref,
  searchSelectionFor,
  searchSelectionHash,
  taskSelectionHash,
} from "./collection-location.ts";
import { ComponentGallery } from "./component-gallery.ts";
import * as ConnectedClients from "./connected-clients.ts";
import * as InboxView from "./inbox-view.ts";
import * as Inbox from "./inbox.ts";
import {
  folderPath,
  mailMessagePage,
  mailPath,
  ReadableMailboxes,
} from "./inbox-contract.ts";
import * as LinksView from "./links-view.ts";
import * as Links from "./links.ts";
import { fileIndexFallback, needsFileFallback } from "./file-index-fallback.ts";
import { filesFromItems } from "./item-files.ts";
import { isShortcut } from "./keyboard-shortcut.ts";
import * as Notifications from "./notifications.ts";
import * as AppNavigation from "./navigation.ts";
import {
  includesWorkspace,
  readSelection,
  reconcileSelection,
  saveSelection,
  toggleWorkspace,
} from "./active-workspaces.ts";
import * as PasswordRecovery from "./password-recovery.ts";
import * as Search from "./search.ts";
import * as SearchView from "./search-view.ts";
import { rememberSearchScroll } from "./search-scroll.ts";
import * as SearchMail from "./search-mail-detail.ts";
import * as MessageTools from "./inbox-message-tools.ts";
import * as WorkspaceItem from "./workspace-item-detail.ts";
import {
  SearchFilters,
  mailResultsOnly,
  searchIncludesMail,
  workspaceItemPath,
  searchPath,
} from "./search-contract.ts";
import * as SavedViews from "./saved-views.ts";
import { readViews } from "./saved-view-client.ts";
import {
  control as savedViewsControl,
  searchNavigation,
} from "./saved-views-view.ts";
import {
  SavedView,
  isPersonalSavedView,
  personalViewsApi,
  personalViewsChanged,
  savedViewHref,
  savedViewPath,
  workspaceViewPath,
  sameDefinition,
  viewsChanged,
} from "./saved-views-contract.ts";
import {
  reconcileSavedView,
  reconcileViewChanges,
  recordViewChange,
  savedViewCatalog,
  taskViewCatalog,
  ViewChanges,
  viewsWithChanges,
} from "./saved-view-selection.ts";
import * as RelationFilter from "./relation-filter.ts";
import {
  control as relationFilterControl,
  privateControl as privateRelationFilterControl,
} from "./relation-filter-view.ts";
import { taskRelationMembers } from "./item-membership.ts";
import * as Dependencies from "./task-dependencies.ts";
import { view as dependencyView } from "./task-dependencies-view.ts";
import * as Related from "./related-items.ts";
import { view as relatedItemsView } from "./related-items-view.ts";
import * as WorkspaceEditor from "./workspace-editor.ts";
import { EmbeddedDetail, embeddedDetailFor } from "./item-selection.ts";
import { tagLinkDetail, tagLinkDetailPane } from "./tag-link-detail.ts";
import {
  itemSourcesChanged,
  linksChanged,
} from "./workspace-change-contract.ts";
import {
  itemDetail,
  itemDetailNavigation,
  itemDetailToolbar,
  itemLabel,
  type DetailChrome,
  type ItemDetailInputs,
} from "./item-detail.ts";
import {
  itemRelationsChanged,
  privateMailRelationsChanged,
  taskDependenciesChanged,
} from "./item-relations-contract.ts";
import {
  ItemIndex,
  ItemSource,
  ItemSourceInventory,
  WorkspaceItemSync,
  sameItemSource,
} from "./item-sync-contract.ts";
import {
  WorkspaceItemActivity,
  workspaceItemReplica,
} from "./workspace-item-replica.ts";
import { refreshItems } from "./item-replica.ts";
import { contactDirectorySource } from "./item-contacts.ts";
import { routeItems } from "./signed-in-route.ts";
import * as Soup from "./soup.ts";
import * as BackgroundRefresh from "./background-refresh.ts";
import * as People from "./people.ts";
import { contactPath, contactsListPath } from "./people-contract.ts";
import * as PeopleDirectory from "./people-directory.ts";
import {
  canAccessSettings,
  settingsNavigation,
  settingsSectionLabel,
} from "./settings-navigation.ts";
import {
  isLegacyAdminPath,
  legacyWorkspaceRedirect,
  settingsSectionPath,
  usersSettingsPath,
} from "./settings-route.ts";
import * as TagSettingsHost from "./tag-settings-host.ts";
import { catalogFrom } from "./tag-settings.ts";
import * as Name from "./settings-name.ts";
import * as WorkspaceOverviewHost from "./workspace-overview-host.ts";
import * as WorkspaceSettingsHost from "./workspace-settings-host.ts";
import {
  Events as WorkspaceDetailEvents,
  hasUnsavedChanges as hasUnsavedWorkspaceNames,
  NameDrafts,
} from "./workspace-settings.ts";
import * as Files from "./files.ts";
import * as FilesBrowse from "./files-browse.ts";
import { fileListScope, reconcileFileFilters } from "./file-list-workspaces.ts";
import {
  FileIndex,
  filesChanged,
  fileListPath,
  filePath,
} from "./files-contract.ts";
import { FileSelection } from "./files-route.ts";
import {
  createView as documentCreateView,
  detailView as fileDetailView,
  uploadView as fileUploadView,
} from "./files-view.ts";
import * as TaskViews from "./task-views.ts";
import { projectsChanged } from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import {
  createProjectButton,
  projectDialog,
  projectNavigation,
} from "./task-projects-view.ts";
import { needsTaskFallback, taskIndexFallback } from "./task-index-fallback.ts";
import { tasksFromItems } from "./item-tasks.ts";
import * as Tasks from "./tasks.ts";
import { TaskDeployment, TaskRunLeases } from "./task-run-contract.ts";
import {
  taskListPath,
  taskViewPath,
  tasksChanged,
  tasksPath,
  TaskSnapshot,
} from "./tasks-contract.ts";
import { taskListWorkspaces } from "./task-list-workspaces.ts";
import * as TaskBrowse from "./task-browse-view.ts";
import * as TaskEditor from "./task-editor-view.ts";
import {
  type NativeListInputs,
  nativeTaskFeedback,
  detailView as taskDetailView,
  projectDetailView,
  view as tasksView,
} from "./tasks-view.ts";
import { vaultSetup } from "./vault-setup.ts";
import {
  forgetVaultKey,
  readVaultAutoLock,
  saveVaultAutoLock,
  VaultAutoLock,
} from "./vault-session.ts";
import {
  creationDialogId,
  isWorkspaceSplit,
  screenHeader,
  screenHeaderBack,
  type ScreenSwitcherSlot,
  workspace,
  workspaceDrawerMedia,
  workspaceLayoutButton,
  workspaceSourceLabel,
} from "./workspace.ts";
import { changes as workspaceChanges } from "./workspace-changes.ts";
import {
  type Page,
  sameFileList,
  sameSearchList,
  sameTaskList,
  sameWorkspaceRoute,
  workspaceDetailSelection,
  searchCollectionFor,
  searchRoute,
  WorkspaceRoute,
  workspaceRouteFor,
} from "./workspace-route.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const settingsSheetId = "settings-sections";
const reloadDialogId = "reload-app-dialog";
const creationItems = [
  { value: "task", label: "Task", iconPaths: taskIconPaths },
  {
    value: "document",
    label: "Document",
    iconPaths: ["M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"],
  },
  { value: "event", label: "Event", iconPaths: calendarIconPaths },
  { value: "email", label: "New email", iconPaths: mailIconPaths },
  { value: "link", label: "Link", iconPaths: linkIconPaths },
  {
    value: "contact",
    label: "Contact",
    iconPaths: peopleIconPaths,
  },
  {
    value: "upload",
    label: "Upload",
    iconPaths: uploadIconPaths,
  },
] as const;
const CreationOption = Schema.Literals(creationItems.map(({ value }) => value));
const creationMenu = createCommandMenu();
const Model = Schema.Struct({
  ...WorkspaceRoute.fields,
  navigation: AppNavigation.Model,
  backgroundRefresh: BackgroundRefresh.Model,
  account: Schema.NullOr(Account),
  appearance: AccountSettings.Appearance,
  taskFieldSettings: AccountSettings.TaskFieldSettings,
  sessionCheck: Schema.Literals(["checking", "failed", "resolved"]),
  offlineUntil: Schema.NullOr(Schema.Number),
  sessionRequest: Schema.NullOr(Schema.String),
  accountSettings: AccountSettings.Model,
  userSettings: UserSettings.Model,
  settingsSheet: Dialog.Model,
  workspaceNames: NameDrafts,
  workspaceDetailRevision: Schema.Natural,
  workspaceOverviewRevision: Schema.Natural,
  workspaceInvitationCount: Schema.Natural,
  pausedNames: Schema.NullOr(
    Schema.Struct({
      accountId: Account.fields.id,
      profile: Schema.NullOr(Name.Draft),
      workspaces: NameDrafts,
    }),
  ),
  sharedMailboxes: Schema.NullOr(ReadableMailboxes.fields.mailboxes),
  vaultAutoLock: VaultAutoLock,
  inbox: Inbox.Model,
  search: Search.Model,
  decisions: Decisions.Model,
  embeddedDetail: Schema.NullOr(EmbeddedDetail),
  workspaceEditors: Schema.Record(Schema.String, WorkspaceEditor.Model),
  workspaceItem: Schema.NullOr(WorkspaceItem.Model),
  searchMail: Schema.NullOr(SearchMail.Model),
  savedViews: SavedViews.Model,
  viewChanges: ViewChanges,
  personalViews: Schema.NullOr(Schema.Array(SavedView)),
  personalViewsRequest: Schema.NullOr(Schema.String),
  relationFilter: RelationFilter.Model,
  privateFilter: RelationFilter.PrivateModel,
  activeView: Schema.NullOr(SavedView),
  soup: Soup.Model,
  related: Schema.NullOr(Related.Model),
  dependencies: Schema.NullOr(Dependencies.Model),
  people: People.Model,
  calendar: Calendar.Model,
  chatRefreshRevision: Schema.Int,
  chatHistoryRevision: Schema.Int,
  tasks: Tasks.Model,
  files: Files.Model,
  fallbackFileIndex: Schema.NullOr(FileIndex),
  creationDialog: Dialog.Model,
  creationDraft: Schema.NullOr(CreationDraft.Draft),
  creationMenuOpen: Schema.Boolean,
  pendingCreateAction: Schema.NullOr(Schema.Literals(["email", "contact"])),
  signInNotice: Schema.NullOr(Schema.String),
  links: Links.Model,
  notifications: Notifications.Model,
  reloadDialogOpen: Schema.Boolean,
  clientsBusy: Schema.Boolean,
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Message = MessageSchema.TaggedEnum({
  RequestedUrl: { href: Schema.String },
  ChangedUrl: { href: Schema.String },
  GotNavigationMessage: { message: AppNavigation.Message },
  BackgroundRefreshDelayed: { revision: Schema.Int },
  ToggledWorkspace: { id: Schema.String },
  NavigationFinished: {},
  RequestedFolderSheetClose: {},
  RetriedSessionCheck: {},
  SessionCheckFailed: { request: Schema.String },
  SessionChecked: {
    request: Schema.String,
    account: Schema.NullOr(Account),
    searchReturn: Schema.optionalKey(Search.MailReturn),
  },
  OpenedOfflineCalendar: {
    request: Schema.String,
    accountId: Schema.String,
    until: Schema.Number,
  },
  OfflineCalendarExpired: {},
  LostCalendarConnection: {},
  RestoredCalendarConnection: {},
  RecheckOfflineCalendar: {},
  CalendarReplicaCoverage: {
    accountId: Schema.String,
    coverage: Calendar.Coverage,
  },
  CalendarReplicaAccount: {
    previous: Schema.String,
    account: Schema.NullOr(Account),
  },
  SubmittedSignIn: {},
  ClickedSignOut: {},
  BrowserSessionChanged: {},
  SessionDenied: {},
  ClearedReplicaCaches: {},
  LoadedAccount: {
    account: Schema.NullOr(Account),
    searchReturn: Schema.optionalKey(Search.MailReturn),
  },
  GotAppearanceMessage: { message: AccountSettings.AppearanceMessage },
  GotTaskFieldMessage: { message: AccountSettings.TaskFieldMessage },
  GotAccountSettingsMessage: { message: AccountSettings.Message },
  GotUserSettingsMessage: { message: UserSettings.Message },
  GotSettingsSheetMessage: { message: Dialog.Message },
  LoadedSharedMailboxes: {
    generation: Schema.Int,
    ...ReadableMailboxes.fields,
  },
  CompletedAccountSettingsRequest: {
    request: Schema.String,
    message: AccountSettings.Message,
  },
  SelectedVaultAutoLock: { value: Schema.String },
  GotInboxMessage: { message: Inbox.Message },
  GotSearchMessage: { message: Search.Message },
  GotDecisionsMessage: { message: Decisions.Message },
  GotWorkspaceItemMessage: { message: WorkspaceItem.Message },
  GotWorkspaceEditor: { source: ItemSource, message: WorkspaceEditor.Message },
  GotSearchMailMessage: { message: SearchMail.Message },
  GotSavedViewsMessage: { message: SavedViews.Message },
  CanceledSearchViewChanges: {},
  LoadedPersonalViews: {
    request: Schema.String,
    views: Schema.NullOr(Schema.Array(SavedView)),
  },
  GotRelationFilterMessage: { message: RelationFilter.Message },
  GotItemReplicaMessage: {
    accountId: Schema.String,
    generation: Schema.Int,
    change: Schema.Union([
      ItemIndex,
      ItemSourceInventory,
      WorkspaceItemSync,
      WorkspaceItemActivity,
      Schema.Literals(["session-expired", "unavailable"]),
    ]),
  },
  GotRelatedMessage: { message: Related.Message },
  GotPrivateFilterMessage: { message: RelationFilter.PrivateMessage },
  PrivateMailRelationsRefreshed: {},
  RecheckedMailSearch: {},
  ReturnedToSearchDetail: {},
  ReturnedFromSearchMail: { href: Schema.String },
  GotDependenciesMessage: { message: Dependencies.Message },
  GotPeopleMessage: { message: People.Message },
  GotCalendarMessage: { message: Calendar.Message },
  ChatChanged: { id: Schema.NullOr(ChatConversationId) },
  ChatHistoryInvalidated: {},
  ChatOutcome: { generation: Schema.Int, outcome: ChatEvents },
  GotTasksMessage: { message: Tasks.Message },
  GotTaskFallback: {
    accountId: Schema.String,
    generation: Schema.Int,
    change: Schema.Union([
      TaskSnapshot,
      Schema.Literals(["session-expired", "unavailable"]),
    ]),
  },
  GotFilesMessage: { message: Files.Message },
  GotFileFallback: {
    generation: Schema.Int,
    accountId: Schema.String,
    source: Schema.NullOr(ItemSource),
    change: Schema.Union([
      FileIndex,
      Schema.Literals(["session-expired", "unavailable"]),
    ]),
  },
  PersonalViewsRefreshRequested: {},
  ItemViewsRefreshRequested: {
    source: Schema.optionalKey(
      Schema.Literals(["tasks", "files", "items", "projects", "links"]),
    ),
  },
  OpenedCreationMenu: {},
  GotCreationDialogMessage: { message: Dialog.Message },
  FocusedCreationField: {},
  FocusUpdated: {},
  PickedCreationOption: { value: Schema.String },
  LoadedCreationWorkspaces: {
    id: Schema.String,
    workspaces: Schema.NullOr(CreationWorkspaces),
  },
  PickedCreationWorkspace: { id: Schema.String },
  PickedCreationTag: { id: Schema.String },
  ReviewedCreationDestination: {},
  SelectedCreationFile: { selected: Schema.Boolean },
  SubmittedCreationUpload: {},
  ClosedCreationUpload: {},
  GotLinksMessage: { message: Links.Message },
  GotNotificationMessage: { message: Notifications.Message },
  DeployedTask: { generation: Schema.Int, deployment: TaskDeployment },
  ReceivedTaskRunLeases: {
    accountId: Schema.String,
    generation: Schema.Int,
    leases: TaskRunLeases,
  },
  DismissedReloadDialog: {},
  ConfirmedReload: {},
  ConnectedClientsOutcome: {
    generation: Schema.Int,
    outcome: ConnectedClients.Outcome,
  },
  WorkspaceDetailEvent: {
    generation: Schema.Int,
    event: WorkspaceDetailEvents,
  },
  WorkspaceSettingsRefreshed: {},
  WorkspaceInvitationCountChanged: {
    generation: Schema.Int,
    count: Schema.Natural,
  },
  RequestFailed: { error: Schema.String },
});
type Message = typeof Message.Type;

const initialUrl = new URL(window.location.href);
// Preserve filters and selections in bookmarks from before Search moved.
if (initialUrl.pathname.replace(/\/$/u, "") === `${searchPath}/search`) {
  initialUrl.pathname = searchPath;
  history.replaceState(history.state, "", initialUrl);
}
const routeForUrl = (url: URL, historyEntry = false) => {
  const route = workspaceRouteFor(
    url.pathname,
    url.hash.slice(1) || undefined,
    url.search.slice(1) || undefined,
  );
  return historyEntry && route?.scopedItem
    ? {
        ...route,
        collectionReturn: collectionReturnFor(history.state?.collectionReturn),
      }
    : route;
};

const toAccountSettingsMessage = (
  message: typeof AccountSettings.Message.Type,
) => Message.GotAccountSettingsMessage({ message });

const toUserSettingsMessage = (message: typeof UserSettings.Message.Type) =>
  Message.GotUserSettingsMessage({ message });
const foldUserSettings = Update.foldChild({
  update: UserSettings.update,
  read: (model: Model) =>
    isOwner(model) && model.settingsSection === "users"
      ? Option.some(model.userSettings)
      : Option.none(),
  write: (model, userSettings) => ({ ...model, userSettings }),
  toParentMessage: toUserSettingsMessage,
});

const toAppearanceMessage = (
  message: typeof AccountSettings.AppearanceMessage.Type,
) => Message.GotAppearanceMessage({ message });
const toTaskFieldMessage = (
  message: typeof AccountSettings.TaskFieldMessage.Type,
) => Message.GotTaskFieldMessage({ message });
const isThemePreference = Schema.is(ThemePreference);
const isVaultAutoLock = Schema.is(VaultAutoLock);
const toSettingsSheetMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotSettingsSheetMessage({ message });
const foldSettingsSheet = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.settingsSheet),
  write: (model, settingsSheet) => ({ ...model, settingsSheet }),
  toParentMessage: toSettingsSheetMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const refreshWorkspaceOverview = (model: Model): Model => ({
  ...model,
  workspaceOverviewRevision: model.workspaceOverviewRevision + 1,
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
const scopedContact = (model: Model) => {
  const selected = model.embeddedDetail;
  const item = model.workspaceItem;
  const person = item?.detail?.contact;
  return selected?.kind === "contact" &&
    selected.source &&
    sameItemSource(item?.source, selected.source) &&
    person?.id === selected.id
    ? { person, source: selected.source }
    : undefined;
};
const foldPeople = (parent: Model, message: typeof People.Message.Type) =>
  Update.foldChild({
    update: (
      model: typeof People.Model.Type,
      message: typeof People.Message.Type,
    ) =>
      People.update(
        model,
        message,
        parent.page === "contacts",
        parent.account?.id,
        scopedContact(parent),
      ),
    read: (model: Model) =>
      model.account ? Option.some(model.people) : Option.none(),
    write: (model, people) => ({ ...model, people }),
    toParentMessage: toPeopleMessage,
    foldOutMessage: (out: People.OutMessage) => (model) => {
      if (out._tag === "SelfSessionExpired")
        return update(model, Message.SessionDenied());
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
const applyNotification = (
  model: Model,
  outcome: Inbox.OutMessage,
): Update.Return<Model, Message> => {
  const notifications =
    outcome._tag === "Notify"
      ? Notifications.show(model.notifications, outcome.notification)
      : Notifications.dismiss(model.notifications, outcome.key);
  return { model: { ...model, notifications } };
};
const toNotificationMessage = (message: Notifications.Message) =>
  Message.GotNotificationMessage({ message });
const ReloadApp = Command.define("ReloadApp", {
  args: {},
  messages: [Message.NavigationFinished],
  execute: () =>
    Effect.sync(() => {
      window.removeEventListener("beforeunload", warnBeforeReload);
      window.location.reload();
      return Message.NavigationFinished();
    }),
});
const hasUnsavedNames = (model: Model) =>
  model.pausedNames !== null ||
  People.hasUnsavedName(model.people) ||
  hasUnsavedWorkspaceNames(model.workspaceNames);

const warnBeforeReload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = true;
};

const sharedSource = (model: Model) => {
  const source = model.embeddedDetail?.source;
  return source?.initial === false ? source : undefined;
};

const selectedEditor = (model: Model) => {
  const source = sharedSource(model);
  return source ? model.workspaceEditors[source.workspaceId] : model;
};

const hasUnsavedEditor = (model: Model) => {
  if (model.page === "decisions") return Decisions.dirty(model.decisions);
  const editor = selectedEditor(model);
  if (!editor) return false;
  switch (model.embeddedDetail?.kind) {
    case "contact":
      return model.people.directory.edit !== null;
    case "task":
      return Tasks.hasUnsavedSelectedTask(editor.tasks);
    case "file":
      return Files.hasUnsavedSelectedFile(editor.files);
    case "project":
      return Tasks.hasUnsavedProject(editor.tasks);
    default:
      return Boolean(
        (model.taskRoute?.id && Tasks.hasUnsavedChanges(model.tasks)) ||
        (model.page === "tasks" && Tasks.hasUnsavedProject(model.tasks)) ||
        (model.fileRoute?.id && Files.hasUnsavedSelectedFile(model.files)) ||
        (model.page === "contacts" && model.people.directory.edit !== null),
      );
  }
};

const confirmLeaveEditor = () =>
  window.confirm("Leave this item with unsaved changes?");

const signOutDisabled = (model: Model) =>
  model.pending ||
  model.accountSettings.pending !== null ||
  model.people.selfEditor.saving !== null ||
  model.clientsBusy;

// Back and Forward bypass RequestedUrl. Keep the editor mounted on cancel,
// returning to its original history entry where the browser exposes it.
const editorEntry = () => ({
  href: window.location.href,
  state: history.state,
  index: window.navigation?.currentEntry?.index,
});
let dirtyEntry: ReturnType<typeof editorEntry> | undefined;
const guardEditorHistory = (event: PopStateEvent) => {
  if (
    !dirtyEntry ||
    window.location.href === dirtyEntry.href ||
    confirmLeaveEditor()
  )
    return false;
  event.stopImmediatePropagation();
  const current = window.navigation?.currentEntry?.index;
  const { index, state, href } = dirtyEntry;
  if (current !== undefined && index !== undefined && index !== current)
    history.go(index - current);
  else history.pushState(state, "", href);
  return true;
};

const hasUnsavedChanges = (model: Model) => {
  const { compose, quickReply } = model.inbox;
  return (
    Tasks.hasUnsavedChanges(model.tasks) ||
    (model.creationDraft?.kind === "task" &&
      (model.creationDraft.tagIds.length > 0 ||
        model.creationDraft.projectId !==
          model.tasks.creation?.initialProjectId)) ||
    Files.hasUnsavedSelectedFile(model.files) ||
    hasUnsavedEditor(model) ||
    hasUnsavedNames(model) ||
    Links.hasPendingEdits(model.links) ||
    Boolean(quickReply.text || quickReply.html || quickReply.request) ||
    (compose.open &&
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
    model.calendar.subscriptionForm !== null ||
    model.calendar.preview !== null ||
    model.people.dialog.isOpen ||
    model.people.directory.edit !== null ||
    TagSettingsHost.hasUnsavedChanges() ||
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
      case "RetryBackgroundRefresh":
        return retryBackgroundRefresh(model);
      case "RetryMailSearch":
        return mailSearchFailed(model)
          ? foldSearch(model, Search.Message.RetriedSearch())
          : { model };
      case "ReloadApp":
        if (model.reloadDialogOpen) return { model };
        return hasUnsavedChanges(model)
          ? { model: { ...model, reloadDialogOpen: true } }
          : { model, commands: [ReloadApp({})] };
      case "RestoreContact":
        return foldPeople(
          model,
          People.Message.RequestedRestore({
            id: action.id,
            receipt: action.receipt,
            name: action.name,
            ...(action.source ? { source: action.source } : {}),
          }),
        );
      case "RestoreTaskView":
        return foldTasks(
          model,
          Tasks.toViewMessage(
            TaskViews.Message.Restore({
              id: action.id,
              receipt: action.receipt,
            }),
          ),
        );
      case "RestoreMail":
        if (action.mailboxId) {
          const access = searchMailAccess(model, action.mailboxId);
          if (!access.allowed || !access.manage || access.readOnly)
            return { model };
        }
        return foldInbox(
          model,
          Inbox.Message.ActivatedNotification({ action }),
        );
    }
  },
});
const toLinksMessage = (message: Links.Message) =>
  Message.GotLinksMessage({ message });
const toSearchMessage = (message: typeof Search.Message.Type) =>
  Message.GotSearchMessage({ message });
const toDecisionsMessage = (message: Decisions.Message) =>
  Message.GotDecisionsMessage({ message });
const toSearchMailMessage = (message: SearchMail.Message) =>
  Message.GotSearchMailMessage({ message });
const sameSearchFilters = Schema.toEquivalence(SearchFilters);
const toWorkspaceItemMessage = (message: typeof WorkspaceItem.Message.Type) =>
  Message.GotWorkspaceItemMessage({ message });
const toSavedViewsMessage = (message: SavedViews.Message) =>
  Message.GotSavedViewsMessage({ message });
const searchContext = ({ search, soup }: Model) =>
  Search.withSoup(search, soup);

const collectionType = (model: Model) =>
  searchCollectionFor(
    model,
    model.soup.sources,
    model.search.activeWorkspaceIds,
  );

const showsNativeLinks = (model: Model) =>
  model.page === "links" && !model.itemRoute && collectionType(model) === null;

const showsSearchCollection = (model: Model) =>
  !model.itemRoute &&
  !model.scopedItem &&
  (collectionType(model) !== null ||
    (model.page === "search" && (!model.savedRoute || !!model.activeView)));

const activeSources = (model: Model) =>
  Soup.selectableSources(model.soup).filter(({ workspaceId }) =>
    includesWorkspace(model.search.activeWorkspaceIds, workspaceId),
  );

const showWorkspaceName = (model: Model, workspaceId: string) => {
  const active = activeSources(model);
  return active.length !== 1 || active[0]?.workspaceId !== workspaceId;
};

const fileListSources = (model: Model) =>
  fileListScope(
    model.files,
    model.soup,
    model.search.activeWorkspaceIds,
    (Boolean(model.savedRoute) || model.files.category === "all") &&
      model.files.tagSource?.initial !== false &&
      model.files.relationSource?.initial !== false,
  );

const toggleActiveWorkspace = (
  model: Model,
  id: string,
): Update.Return<Model, Message> => {
  const { account, search, searchSelection } = model;
  if (!account || !model.soup.sources || model.creationDraft) return { model };
  const ids = toggleWorkspace(
    search.activeWorkspaceIds,
    Soup.selectableSources(model.soup),
    id,
  );
  if (ids === search.activeWorkspaceIds) return { model };
  const browsing = showsSearchCollection(model);
  // A direct link remains open even outside the selection. Only close a
  // detail when its row is being removed from the current list.
  const personalTask =
    model.page === "tasks" &&
    !browsing &&
    model.taskRoute?.id &&
    !model.taskRoute.projectId;
  const selectedWorkspace =
    model.fileSelection?.workspaceId ??
    model.taskSelection?.workspaceId ??
    (browsing && searchSelection && "workspaceId" in searchSelection
      ? searchSelection.workspaceId
      : personalTask
        ? Search.initialWorkspaceId(model.soup)
        : undefined);
  const close = selectedWorkspace === id && !includesWorkspace(ids, id);
  if (close && hasUnsavedEditor(model) && !confirmLeaveEditor())
    return { model };

  const selected = Search.selectWorkspaces(searchContext(model), ids, browsing);
  saveSelection(account.id, ids);
  const resetPage = browsing && !!model.collectionLocation?.offset;
  const collectionLocation = resetPage
    ? Search.location(selected.model)
    : model.collectionLocation;
  const next = {
    ...model,
    search: Search.withoutSoup(selected.model),
    collectionLocation,
  };
  if (close && personalTask) {
    return {
      model: next,
      commands: [
        ...Command.mapMessages(selected.commands ?? [], toSearchMessage),
        Navigate({ href: Tasks.currentListPath(model.tasks), mode: "replace" }),
      ],
    };
  }
  if (close || resetPage) {
    const { pathname, search: query, hash } = window.location;
    const href = pathname + query + (close ? "" : hash);
    history.replaceState(
      history.state,
      "",
      resetPage && collectionLocation
        ? collectionHref(href, collectionLocation)
        : href,
    );
  }
  return {
    model: close
      ? {
          ...next,
          searchSelection: null,
          taskSelection: null,
          fileSelection: null,
          workspaceItem: null,
        }
      : next,
    commands: Command.mapMessages(selected.commands ?? [], toSearchMessage),
  };
};

const openCollection = (
  model: Model,
  resumeMail = false,
): Update.Return<Model, Message> => {
  const search = Search.openCollection(
    searchContext(model),
    collectionType(model),
    model.collectionLocation,
    resumeMail,
    !!model.savedRoute,
  );
  return {
    model: { ...model, search: Search.withoutSoup(search.model) },
    commands: Command.mapMessages(search.commands ?? [], toSearchMessage),
  };
};

const foldSavedViews = Update.foldChild({
  update: SavedViews.update,
  read: (model: Model) =>
    model.account && (showsSearchCollection(model) || model.page === "files")
      ? Option.some(model.savedViews)
      : Option.none(),
  write: (model, savedViews) => ({ ...model, savedViews }),
  toParentMessage: toSavedViewsMessage,
  foldOutMessage:
    (out: SavedViews.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      switch (out._tag) {
        case "SessionExpired":
          return expireReplicaSession(model);
        case "Saved": {
          const select =
            out.created ||
            (model.activeView &&
              savedViewHref(model.activeView) === savedViewHref(out.view));
          const next = {
            ...model,
            viewChanges: recordViewChange(model.viewChanges, out.view),
            personalViewsRequest: isPersonalSavedView(out.view)
              ? null
              : model.personalViewsRequest,
          };
          if (!select) return { model: next };
          if (
            !viewCatalog(next, true).some(
              (view) => savedViewHref(view) === savedViewHref(out.view),
            )
          )
            return syncSavedView(next, out.view);
          if (!out.created)
            return syncSavedView({ ...next, activeView: out.view }, undefined);
          return {
            model: { ...next, activeView: out.view },
            commands: [
              Navigate({ href: savedViewHref(out.view), mode: "push" }),
            ],
          };
        }
        case "Deleted": {
          const current =
            model.activeView &&
            savedViewHref(model.activeView) === savedViewHref(out.view);
          const next = {
            ...model,
            viewChanges: recordViewChange(model.viewChanges, out.view, true),
            personalViewsRequest: isPersonalSavedView(out.view)
              ? null
              : model.personalViewsRequest,
          };
          if (!current) return { model: next };
          return {
            model: { ...next, activeView: null },
            commands: [
              Navigate({
                href:
                  model.page === "files"
                    ? fileListPath(model.files.category)
                    : searchPath,
                mode: "replace",
              }),
            ],
          };
        }
      }
    },
});
const toRelationFilterMessage = (message: RelationFilter.Message) =>
  Message.GotRelationFilterMessage({ message });
// One picker searches both sources. Only ordinary workspace relationships
// can enter saved filters and URLs.
const combinedRelations = (model: Model) =>
  model.page === "tasks" || model.page === "search" || model.page === "files";
const relationPicker = (model: Model) =>
  combinedRelations(model) ? model.privateFilter.picker : model.relationFilter;

const clearPrivateFilter = (model: Model): Model => ({
  ...model,
  privateFilter: RelationFilter.clearPrivateSelection(model.privateFilter),
});

const selectRelation = (
  model: Model,
  id: string | null,
  workspaceId?: string,
): Update.Return<Model, Message> => {
  const target = { id, ...(workspaceId && { workspaceId }) };
  return showsSearchCollection(model)
    ? update(model, toSearchMessage(Search.Message.SelectedRelation(target)))
    : foldTasks(model, Tasks.Message.SelectedRelation(target));
};

const foldRelationFilter = Update.foldChild({
  update: RelationFilter.update,
  read: (model: Model) =>
    model.account && combinedRelations(model)
      ? Option.some(relationPicker(model))
      : Option.none(),
  write: (model, picker) =>
    combinedRelations(model)
      ? {
          ...model,
          privateFilter: RelationFilter.withPicker(model.privateFilter, picker),
        }
      : { ...model, relationFilter: picker },
  toParentMessage: toRelationFilterMessage,
  foldOutMessage:
    ({
      id,
      workspaceId,
    }: RelationFilter.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (model.page === "files" && !showsSearchCollection(model)) {
        const workspace = fileListSources(model).workspaces.find((row) =>
          workspaceId ? row.id === workspaceId : row.initial,
        );
        if (id && !workspace?.items?.items.some((item) => item.id === id))
          return { model };
        const source = workspace?.source;
        return foldFiles(
          clearPrivateFilter(model),
          Files.Message.SelectedRelation({ id, ...(source && { source }) }),
        );
      }
      return selectRelation(clearPrivateFilter(model), id, workspaceId);
    },
});
const toRelatedMessage = (message: Related.Message) =>
  Message.GotRelatedMessage({ message });
const foldRelated = Update.foldChild({
  update: Related.update,
  read: (model: Model) => Option.fromNullishOr(model.related),
  write: (model, related) => ({ ...model, related }),
  toParentMessage: toRelatedMessage,
  foldOutMessage: () => (model) => expireReplicaSession(model),
});
const toDependenciesMessage = (message: Dependencies.Message) =>
  Message.GotDependenciesMessage({ message });
const foldDependencies = Update.foldChild({
  update: Dependencies.update,
  read: (model: Model) => Option.fromNullishOr(model.dependencies),
  write: (model, dependencies) => ({ ...model, dependencies }),
  toParentMessage: toDependenciesMessage,
  foldOutMessage: () => (model) => expireReplicaSession(model),
});
const foldDecisions = Update.foldChild({
  update: Decisions.update,
  read: (model: Model) =>
    isOwner(model) && model.page === "decisions"
      ? Option.some(model.decisions)
      : Option.none(),
  write: (model, decisions) => ({ ...model, decisions }),
  toParentMessage: toDecisionsMessage,
  foldOutMessage: () => (model) => expireReplicaSession(model),
});
const foldSearch = Update.foldChild({
  update: Search.update,
  read: (model: Model) =>
    model.account ? Option.some(searchContext(model)) : Option.none(),
  write: (model, search) => ({ ...model, search: Search.withoutSoup(search) }),
  toParentMessage: toSearchMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const foldLinksFeature = (index: ItemIndex | null) =>
  Update.foldChild({
    update: (model: Links.Model, message: Links.Message) =>
      Links.update(model, message, index),
    read: (model: Model) =>
      model.account ? Option.some(model.links) : Option.none(),
    write: (model, links) => ({ ...model, links }),
    toParentMessage: toLinksMessage,
    foldOutMessage:
      (out: Links.OutMessage): Update.Step<Model, Message> =>
      (model) => {
        if (out._tag === "SessionExpired") return expireReplicaSession(model);
        if (out._tag === "Created")
          return showsNativeLinks(model) &&
            Links.linksFor(model.links, routeItems(model.soup).index) !== null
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
    model.account || model.calendar.offlineAccount
      ? Option.some(model.calendar)
      : Option.none(),
  write: (model, calendar) => ({ ...model, calendar }),
  toParentMessage: toCalendarMessage,
  foldOutMessage:
    (out: Calendar.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "Notify") return applyNotification(model, out);
      return update(
        model,
        out._tag === "OfflineAccessExpired"
          ? Message.OfflineCalendarExpired()
          : Message.SessionDenied(),
      );
    },
});

const foldTaskViewOutcome = (
  model: Model,
  outcome: TaskViews.OutMessage,
): Update.Return<Model, Message> => {
  switch (outcome._tag) {
    case "Created": {
      const dismissed = applyNotification(model, {
        _tag: "DismissNotification",
        key: TaskViews.creationErrorKey,
      });
      return model.page === "tasks"
        ? {
            ...dismissed,
            commands: [
              ...(dismissed.commands ?? []),
              Navigate({ href: taskViewPath(outcome.id), mode: "push" }),
            ],
          }
        : dismissed;
    }
    case "Deleted": {
      const { id, receipt } = outcome;
      const notified = applyNotification(model, {
        _tag: "Notify",
        notification: {
          key: TaskViews.notificationKey(id),
          variant: "Success",
          title: "View deleted",
          durationMs: 8000,
          action: Notifications.Action.RestoreTaskView({ id, receipt }),
        },
      });
      return model.page === "tasks" && model.tasks.viewId === id
        ? {
            ...notified,
            commands: [
              ...(notified.commands ?? []),
              Navigate({ href: taskListPath("all"), mode: "replace" }),
            ],
          }
        : notified;
    }
    case "Notify":
    case "DismissNotification":
      return applyNotification(model, outcome);
    case "SessionExpired":
      return update(model, Message.SessionDenied());
  }
};

const toTasksMessage = (message: Tasks.Message) =>
  Message.GotTasksMessage({ message });
const toProjectMessage = (message: Projects.Message) =>
  toTasksMessage(Tasks.toProjectMessage(message));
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
    { ...model, creationMenuOpen: false },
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
const returnFromDetail = (model: Model, mode: "push" | "replace") => {
  const href = model.scopedItem
    ? (model.collectionReturn ?? searchPath)
    : window.location.pathname + window.location.search;
  return { model, commands: [Navigate({ href, mode })] };
};

const foldTaskFeature = Update.foldChild({
  update: Tasks.update,
  read: (model: Model) =>
    model.account ? Option.some(model.tasks) : Option.none(),
  write: (model, tasks) => ({ ...model, tasks }),
  toParentMessage: toTasksMessage,
  foldOutMessage:
    (out: Tasks.OutMessage): Update.Step<Model, Message> =>
    (model) => {
      if (out._tag === "SessionExpired") return expireReplicaSession(model);
      if (out._tag === "ProjectSaved")
        return update(model, Message.ChatChanged({ id: null }));
      if (out._tag === "ViewOutcome")
        return foldTaskViewOutcome(model, out.outcome);
      if (out._tag === "OpenList" && model.embeddedDetail?.kind === "task")
        return returnFromDetail(model, out.mode);
      return model.page === "tasks"
        ? {
            model,
            commands: [
              Navigate({
                href:
                  out._tag === "MissingView"
                    ? taskListPath("all")
                    : Tasks.currentListPath(model.tasks),
                mode: out._tag === "MissingView" ? "replace" : out.mode,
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
  upload: { title: "Upload file", focusId: Files.createUploadInputId },
};

const creationEditor = (model: Model): keyof typeof creationEditors | null => {
  if (model.creationDraft?.kind === "upload") return "upload";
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
        return foldCreationDialog(
          { ...next, creationDraft: null },
          Dialog.Message.RequestedClose(),
        );
      if (next.creationMenuOpen)
        return {
          model: { ...next, creationMenuOpen: false },
          commands: [
            FocusCreationField({ id: creationEditors[editor].focusId }),
          ],
        };
      return foldCreationDialog(next, Dialog.Message.RequestedOpen());
    },
  ]);

const foldTasks = (model: Model, message: Tasks.Message) =>
  foldCreationEditor(model, (next) => foldTaskFeature(next, message));

const receiveTaskIndex = (
  model: Model,
  snapshot: typeof TaskSnapshot.Type,
): Update.Return<Model, Message> =>
  (model.tasks.index?.version ?? -1) >= snapshot.version
    ? { model }
    : foldTasks(model, Tasks.Message.IndexChanged({ index: snapshot }));

const receiveItemTasks: Update.Step<Model, Message> = (model) => {
  const snapshot = tasksFromItems(Soup.snapshot(model.soup));
  return snapshot ? receiveTaskIndex(model, snapshot) : { model };
};

const foldCalendar = (model: Model, message: typeof Calendar.Message.Type) =>
  foldCreationEditor(model, (next) => foldCalendarFeature(next, message));

const foldLinks = (model: Model, message: Links.Message) =>
  foldCreationEditor(model, (next) =>
    foldLinksFeature(routeItems(next.soup).index)(next, message),
  );

const receiveLinks: Update.Step<Model, Message> = (model) => {
  if (!showsNativeLinks(model)) return { model };
  const { readable, failed } = routeItems(model.soup);
  return readable
    ? foldLinks(model, Links.Message.Source({ failed }))
    : { model };
};

const toFilesMessage = (message: Files.Message) =>
  Message.GotFilesMessage({ message });
const fileUploadNotificationKey = "files-upload";
const expireReplicaSession = (model: Model) =>
  update(model, Message.SessionDenied());
const foldFilesFeature = (confirmed: typeof FileIndex.Type | null) =>
  Update.foldChild({
    update: (model: Files.Model, message: Files.Message) =>
      Files.update(model, message, confirmed),
    read: (model: Model) =>
      model.account ? Option.some(model.files) : Option.none(),
    write: (model, files) => ({ ...model, files }),
    toParentMessage: toFilesMessage,
    foldOutMessage:
      (out: Files.OutMessage): Update.Step<Model, Message> =>
      (model) => {
        if (out._tag === "SessionExpired") return expireReplicaSession(model);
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
        if (out._tag === "OpenList" && model.embeddedDetail?.kind === "file")
          return returnFromDetail(model, out.mode);
        if (out._tag === "OpenList")
          return model.page === "files"
            ? {
                model,
                commands: [
                  Navigate({
                    href: model.savedRoute
                      ? selectedSavedViewHref(model.savedRoute)
                      : fileListPath(model.files.category),
                    mode: out.mode,
                  }),
                ],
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
            commands: [
              Navigate({
                href:
                  current.savedRoute &&
                  current.page === "files" &&
                  current.files.category === out.category
                    ? selectedSavedViewHref(current.savedRoute, out.id)
                    : filePath(
                        out.id,
                        current.page === "files" ? out.category : "all",
                      ),
                mode: "push",
              }),
            ],
          }),
        ]);
      },
  });

const confirmedFiles = (model: Model) => {
  const snapshot = filesFromItems(Soup.snapshot(model.soup));
  const fallback = model.fallbackFileIndex;
  return fallback && (!snapshot || fallback.version > snapshot.version)
    ? fallback
    : snapshot;
};

const foldFiles = (model: Model, message: Files.Message) =>
  foldCreationEditor(model, (next) =>
    foldFilesFeature(
      "request" in message && message.request === next.files.request?.id
        ? confirmedFiles(next)
        : null,
    )(next, message),
  );

const receiveItemFiles: Update.Step<Model, Message> = (model) => {
  const accountId = model.account?.id;
  const index = confirmedFiles(model);
  if (!accountId || !index) return { model };
  const next =
    model.fallbackFileIndex && index !== model.fallbackFileIndex
      ? { ...model, fallbackFileIndex: null }
      : model;
  return foldFiles(next, Files.Message.IndexChanged({ accountId, index }));
};

const Navigate = Command.define("Navigate", {
  args: {
    href: Schema.String,
    mode: Schema.Literals(["push", "replace", "load"]),
    searchReturn: Schema.optionalKey(Search.MailReturn),
    collectionReturn: Schema.optionalKey(Schema.String),
    searchDetailBack: Schema.optionalKey(Schema.Boolean),
    searchMailListBack: Schema.optionalKey(Schema.Boolean),
    mailListDistance: Schema.optionalKey(Schema.Natural),
  },
  messages: [Message.NavigationFinished],
  execute: ({
    href,
    mode,
    searchReturn,
    collectionReturn,
    searchDetailBack,
    searchMailListBack,
    mailListDistance,
  }) =>
    Effect.sync(() => {
      if (mode === "load") {
        if (searchReturn)
          history.replaceState({ ...history.state, searchReturn }, "");
        window.location.assign(href);
      } else {
        changeLocation(mode, href, {
          ...(collectionReturn ? { collectionReturn } : {}),
          ...(searchDetailBack ? { searchDetailBack } : {}),
          ...(searchMailListBack ? { searchMailListBack } : {}),
          ...(mailListDistance ? { mailListDistance } : {}),
        });
      }
      return Message.NavigationFinished();
    }),
});

const LoadCreationWorkspaces = Command.define("LoadCreationWorkspaces", {
  args: { accountId: Schema.String, id: Schema.String },
  messages: [Message.LoadedCreationWorkspaces],
  execute: ({ accountId, id }) =>
    Effect.tryPromise((signal) =>
      CreationDraft.loadWorkspaces(accountId, signal),
    ).pipe(
      Effect.map((workspaces) =>
        Message.LoadedCreationWorkspaces({ id, workspaces }),
      ),
      Effect.catch(() =>
        Effect.succeed(
          Message.LoadedCreationWorkspaces({ id, workspaces: null }),
        ),
      ),
    ),
});

const startCreation = (
  model: Model,
  kind: CreationDraft.Draft["kind"],
  parent: CreationDraft.Draft["parent"] = null,
): Update.Return<Model, Message> => {
  if (
    !model.account ||
    model.creationDraft ||
    (kind === "task" && model.tasks.deletion) ||
    (kind === "document" && model.files.deletion)
  )
    return { model };
  const filters = showsSearchCollection(model)
    ? Search.queryFilters(model.search)
    : null;
  const destinations = CreationDraft.destinations(
    filters,
    model.search.activeWorkspaceIds,
    Search.initialWorkspaceId(model.soup),
  );
  const projectContext =
    model.embeddedDetail?.kind === "project" && model.embeddedDetail.source
      ? {
          workspaceId: model.embeddedDetail.source.workspaceId,
          id: model.embeddedDetail.id,
        }
      : model.workspaceItem?.detail?.item.kind === "project"
        ? model.workspaceItem.item
        : filters?.workspaceProjects?.length === 1 &&
            includesWorkspace(
              destinations,
              filters.workspaceProjects[0]!.workspaceId,
            )
          ? filters.workspaceProjects[0]
          : null;
  const project = !parent
    ? ((model.page === "tasks" ? model.taskRoute?.projectId : null) ??
      projectContext?.id ??
      null)
    : null;
  const creationDraft = {
    ...CreationDraft.opened(kind, destinations, project, parent),
    projectWorkspace:
      project && projectContext?.id === project
        ? projectContext.workspaceId
        : null,
  };
  const next = { ...model, creationDraft };
  const editor = {
    task: () =>
      foldTasks(
        next,
        Tasks.Message.OpenedCreate(project ? { projectId: project } : {}),
      ),
    document: () => foldFiles(next, Files.Message.OpenedCreate()),
    link: () => foldLinks(next, Links.Message.OpenedCreate()),
    upload: () =>
      foldCreationEditor(model, () => ({
        model: { ...next, files: { ...next.files, error: null } },
      })),
  }[kind]();
  return {
    model: editor.model,
    commands: [
      ...(editor.commands ?? []),
      LoadCreationWorkspaces({
        id: creationDraft.id,
        accountId: model.account.id,
      }),
    ],
  };
};

const writableCreationWorkspace = (model: Model, workspaceId: string) => {
  if (!model.soup.sources) return true;
  const source = model.soup.sources.find(
    (source) => source.workspaceId === workspaceId,
  );
  return (
    source && source.writable !== false && Soup.readable(model.soup, source)
  );
};

const saveCreation = (model: Model): Update.Return<Model, Message> => {
  const draft = model.creationDraft;
  const destination = CreationDraft.binding(draft);
  if (!draft || !destination || model.pending) return { model };
  if (!writableCreationWorkspace(model, destination.workspaceId))
    return { model };
  const next = {
    ...model,
    creationDraft: { ...draft, notice: null, locked: true },
  };
  const result = {
    task: () =>
      foldTasks(
        next,
        Tasks.Message.SubmittedToWorkspace({
          destination,
          projectId: draft.projectId,
          tagIds: draft.tagIds,
          ...(draft.parent ? { prerequisiteFor: draft.parent.id } : {}),
        }),
      ),
    document: () =>
      foldFiles(
        next,
        Files.Message.SubmittedToWorkspace({
          destination,
          tagIds: draft.tagIds,
        }),
      ),
    link: () =>
      foldLinks(
        next,
        Links.Message.SubmittedToWorkspace({
          destination,
          requestId: draft.id,
        }),
      ),
    upload: () =>
      draft.uploadId
        ? foldFiles(
            next,
            Files.Message.SubmittedUpload({
              destination,
              requestId: draft.uploadId,
            }),
          )
        : { model: next },
  }[draft.kind]();
  const pending = Boolean(
    result.model.tasks.request ||
    result.model.files.request ||
    result.model.links.request,
  );
  return pending || draft.locked
    ? result
    : { ...result, model: { ...result.model, creationDraft: draft } };
};

const finishScopedCreation = (
  model: Model,
  id: string,
): Update.Return<Model, Message> => {
  const draft = model.creationDraft;
  if (!draft?.workspaceId) return { model };
  const next = foldCreationDialog(
    {
      ...model,
      creationDraft: null,
      tasks:
        draft.kind === "task"
          ? { ...model.tasks, creation: null, request: null }
          : model.tasks,
      files:
        draft.kind === "document" || draft.kind === "upload"
          ? { ...model.files, creation: null, request: null, error: null }
          : model.files,
      links:
        draft.kind === "link"
          ? { ...model.links, creation: null, request: null }
          : model.links,
    },
    Dialog.Message.RequestedClose(),
  );
  return {
    model: next.model,
    commands: [
      ...(next.commands ?? []),
      Navigate({
        href:
          draft.kind === "task" &&
          model.page === "tasks" &&
          !showsSearchCollection(model) &&
          !model.tasks.projectId
            ? Tasks.currentListPath(model.tasks) +
              taskSelectionHash({ workspaceId: draft.workspaceId, id })
            : workspaceItemPath(draft.workspaceId, id),
        mode: "push",
      }),
    ],
  };
};

const isScopedCreation = (model: Model) =>
  model.creationDraft &&
  CreationDraft.selected(model.creationDraft)?.initial === false;

const withoutCreationWorkspace = (model: Model, workspaceId: string): Model => {
  const draft = model.creationDraft;
  if (!draft) return model;
  const creationDraft = CreationDraft.withoutWorkspace(draft, workspaceId);
  const affected = creationDraft.id !== draft.id;
  return {
    ...model,
    creationDraft,
    tasks:
      affected &&
      draft.kind === "task" &&
      model.tasks.request?.operation._tag === "Create"
        ? { ...model.tasks, request: null }
        : model.tasks,
    files:
      affected &&
      (draft.kind === "document" || draft.kind === "upload") &&
      (model.files.request?.operation._tag === "CreateDocument" ||
        model.files.request?.operation._tag === "Upload")
        ? { ...model.files, request: null }
        : model.files,
    links:
      affected &&
      draft.kind === "link" &&
      model.links.request?.kind === "create"
        ? { ...model.links, request: null }
        : model.links,
  };
};

const pickCreationOption = (
  model: Model,
  value: string,
): Update.Return<Model, Message> => {
  if (
    !model.creationMenuOpen ||
    !Schema.is(CreationOption)(value) ||
    !canCreate(model, value)
  )
    return { model };
  switch (value) {
    case "event":
      return foldCalendar(
        model,
        Calendar.Message.OpenedCreate({
          useCalendarContext: model.page === "calendar",
        }),
      );
    case "task":
    case "document":
    case "link":
    case "upload":
      return startCreation(model, value);
    case "email":
      return closeCreationMenu({ ...model, pendingCreateAction: "email" });
    case "contact":
      return closeCreationMenu({ ...model, pendingCreateAction: "contact" });
  }
};

const LoadAccount = Command.define("LoadAccount", {
  args: { request: Schema.String, calendar: Schema.Boolean },
  messages: [
    Message.SessionChecked,
    Message.SessionCheckFailed,
    Message.OpenedOfflineCalendar,
  ],
  execute: ({ request, calendar }) =>
    checkBrowserSession.pipe(
      Effect.flatMap((account) =>
        Effect.try(Search.takeMailReturn).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((searchReturn) =>
            Message.SessionChecked({
              request,
              account,
              ...(searchReturn && { searchReturn }),
            }),
          ),
        ),
      ),
      Effect.catch(() =>
        Effect.promise(async () => {
          const access = calendar
            ? await readCalendarAccess().catch(() => null)
            : null;
          return access
            ? Message.OpenedOfflineCalendar({
                request,
                accountId: access.accountId,
                until: access.authorizedAt + calendarAccessDuration,
              })
            : Message.SessionCheckFailed({ request });
        }),
      ),
    ),
});

const loadAccount = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, sessionRequest: request },
    commands: [LoadAccount({ request, calendar: model.page === "calendar" })],
  };
};

const ClearReplicaCaches = Command.define("ClearReplicaCaches", {
  args: {},
  messages: [Message.ClearedReplicaCaches],
  execute: () =>
    clearReplicaCaches().pipe(Effect.as(Message.ClearedReplicaCaches())),
});

const SignIn = Command.define("SignIn", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    signIn.pipe(
      Effect.map((account) => Message.LoadedAccount({ account })),
      Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
    ),
});

const SignOut = Command.define("SignOut", {
  args: {},
  messages: [Message.LoadedAccount, Message.RequestFailed],
  execute: () =>
    signOut.pipe(
      Effect.as(Message.LoadedAccount({ account: null })),
      Effect.catch((error) => Effect.succeed(Message.RequestFailed({ error }))),
    ),
});

const RetryWorkspaceRefresh = Command.define("RetryWorkspaceRefresh", {
  args: { accountId: Schema.String },
  messages: [Message.NavigationFinished],
  execute: ({ accountId }) =>
    Effect.sync(() => {
      refreshItems(accountId);
      return Message.NavigationFinished();
    }),
});

const closeFolderSheet = (model: Model): Update.Return<Model, Message> => {
  if (model.page === "search")
    return foldSavedViews(
      model,
      SavedViews.toSheet(Dialog.Message.RequestedClose()),
    );
  if (model.page === "settings")
    return foldSettingsSheet(model, Dialog.Message.RequestedClose());
  if (model.page === "calendar")
    return foldCalendar(model, Calendar.closeFolderSheet());
  if (model.page === "tasks") return foldTasks(model, Tasks.closeFolderSheet());
  if (model.page === "files")
    return model.files.categorySheet.isOpen
      ? foldFiles(model, Files.closeCategorySheet())
      : { model };
  return model.page === "contacts"
    ? foldPeople(model, People.closeFolderSheet())
    : foldInbox(model, Inbox.closeFolderSheet());
};

const closeNavigationOverflow = (model: Model) =>
  model.navigation.overflowOpen
    ? foldNavigation(model, AppNavigation.closeOverflow())
    : { model };

const closeScreenSwitcher = (model: Model) =>
  model.navigation.switcherOpen
    ? foldNavigation(model, AppNavigation.closeSwitcher())
    : { model };

const closeProjectEditor: Update.Step<Model, Message> = (model) =>
  model.tasks.projects.dialog.isOpen
    ? foldTasks(
        model,
        Tasks.toProjectMessage(
          Projects.Message.GotDialog({
            message: Dialog.Message.RequestedClose(),
          }),
        ),
      )
    : { model };

const detailProjectId = (model: Model) =>
  !sharedSource(model) && model.embeddedDetail?.kind === "project"
    ? model.embeddedDetail.id
    : (model.taskRoute?.projectId ?? null);

const needsFiles = (model: Model) =>
  (!sharedSource(model) && model.embeddedDetail?.kind === "file") ||
  model.page === "files" ||
  model.files.creation !== null;

const needsTasks = (model: Model) =>
  (!sharedSource(model) &&
    (model.embeddedDetail?.kind === "task" ||
      model.embeddedDetail?.kind === "project")) ||
  model.page === "tasks" ||
  model.tasks.creation !== null;

const needsProjects = (model: Model) =>
  model.page === "tasks" ||
  model.tasks.creation !== null ||
  (!sharedSource(model) &&
    (model.embeddedDetail?.kind === "task" ||
      model.embeddedDetail?.kind === "project")) ||
  (model.page === "chat" && isOwner(model));

const mayUseInitialFallback = ({ soup }: Model) => {
  const source = Soup.initialSource(soup);
  return source ? Soup.readable(soup, source) : soup.sources === null;
};

const usesFileFallback = (model: Model) =>
  needsFiles(model) &&
  mayUseInitialFallback(model) &&
  needsFileFallback(
    Soup.snapshot(model.soup),
    Soup.initialUnavailable(model.soup),
  );

const usesTaskFallback = (model: Model) =>
  needsTasks(model) &&
  mayUseInitialFallback(model) &&
  needsTaskFallback(
    Soup.snapshot(model.soup),
    Soup.initialUnavailable(model.soup),
  );

const subscriptions = routeSubscriptions<Model, Message>((entry) => ({
  backgroundRefresh: entry({ active: Schema.Boolean, revision: Schema.Int }, {
    modelToDependencies: ({ backgroundRefresh: { active, revision } }) => ({
      active,
      revision,
    }),
    dependenciesToStream: ({ active, revision }) =>
      BackgroundRefresh.delay(active, revision).pipe(
        Stream.map((revision) => Message.BackgroundRefreshDelayed({ revision })),
      ),
  }),
  itemReplicas: entry(
    { accountId: Schema.NullOr(Schema.String), generation: Schema.Int },
    {
      modelToDependencies: (model) => ({
        accountId: model.account?.id ?? null,
        generation: model.notifications.generation,
      }),
      dependenciesToStream: ({ accountId, generation }) =>
        accountId
          ? workspaceItemReplica(accountId).pipe(
              Stream.map((change) =>
                Message.GotItemReplicaMessage({
                  accountId,
                  generation,
                  change,
                }),
              ),
            )
          : Stream.empty,
    },
  ),
  itemPicker: entry(Related.queryDependencies, {
    modelToDependencies: (model) => {
      const active = model.related?.search ? model.related : null;
      return {
        accountId: active?.accountId ?? "",
        search: active?.search ?? null,
        query: active?.query ?? "",
        sourceId: active?.id ?? "",
        kind: active?.kind ?? null,
        ...(active?.source ? { source: active.source } : {}),
        excludeIds: active?.items?.map(({ id }) => id) ?? [],
        index: active ? Soup.snapshot(model.soup, active.source) : null,
      };
    },
    dependenciesToStream: (args) =>
      Related.searchItems(args).pipe(Stream.map(toRelatedMessage)),
  }),
  browserSession: entry(
    {},
    {
      modelToDependencies: () => ({}),
      dependenciesToStream: () =>
        Stream.fromEventListener<StorageEvent>(window, "storage").pipe(
          Stream.filter((event) => event.key === sessionChangeKey),
          Stream.map(() => Message.BrowserSessionChanged()),
        ),
    },
  ),
  calendarReplica: entry(
    { accountId: Schema.NullOr(Schema.String), zone: Schema.String },
    {
      modelToDependencies: (model) => ({
        accountId: model.account?.id ?? null,
        zone: model.calendar.zone,
      }),
      dependenciesToStream: ({ accountId, zone }) =>
        accountId
          ? calendarReplica(accountId, zone).pipe(
              Stream.map((change) =>
                change.kind === "coverage"
                  ? Message.CalendarReplicaCoverage({
                      accountId,
                      coverage: change.coverage,
                    })
                  : change.kind === "account"
                    ? Message.CalendarReplicaAccount({
                        previous: accountId,
                        account: change.account,
                      })
                    : Message.LostCalendarConnection(),
              ),
            )
          : Stream.empty,
    },
  ),
  calendarConnection: entry(
    {},
    {
      modelToDependencies: () => ({}),
      dependenciesToStream: () =>
        Stream.merge(
          Stream.fromEventListener(window, "offline").pipe(
            Stream.map(() => Message.LostCalendarConnection()),
          ),
          Stream.fromEventListener(window, "online").pipe(
            Stream.map(() => Message.RestoredCalendarConnection()),
          ),
        ),
    },
  ),
  offlineCalendarConnection: entry(
    { enabled: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        enabled:
          model.page === "calendar" &&
          !model.account &&
          (model.offlineUntil !== null || model.sessionCheck === "failed"),
      }),
      dependenciesToStream: ({ enabled }) =>
        enabled
          ? Stream.merge(
              Stream.fromEventListener(window, "focus"),
              Stream.fromEventListener<PageTransitionEvent>(
                window,
                "pageshow",
              ).pipe(Stream.filter((event) => event.persisted)),
            ).pipe(
              Stream.merge(Stream.tick("15 seconds").pipe(Stream.drop(1))),
              Stream.map(() => Message.RecheckOfflineCalendar()),
            )
          : Stream.empty,
    },
  ),
  calendarExpiry: entry(
    { until: Schema.NullOr(Schema.Number) },
    {
      modelToDependencies: (model) => ({ until: model.offlineUntil }),
      dependenciesToStream: ({ until }) =>
        until === null
          ? Stream.empty
          : Stream.fromEffect(
              Effect.sleep(Math.max(0, until - Date.now())).pipe(
                Effect.as(Message.OfflineCalendarExpired()),
              ),
            ),
    },
  ),
  taskFallback: entry(
    { accountId: Schema.NullOr(Schema.String), generation: Schema.Int },
    {
      modelToDependencies: (model) => ({
        accountId: usesTaskFallback(model) ? (model.account?.id ?? null) : null,
        generation: model.notifications.generation,
      }),
      dependenciesToStream: ({ accountId, generation }) =>
        accountId
          ? taskIndexFallback(accountId).pipe(
              Stream.map((change) =>
                Message.GotTaskFallback({ accountId, generation, change }),
              ),
            )
          : Stream.empty,
    },
  ),
  fileFallback: entry(
    {
      accountId: Schema.NullOr(Schema.String),
      generation: Schema.Int,
      source: Schema.NullOr(ItemSource),
    },
    {
      modelToDependencies: (model) => ({
        accountId: usesFileFallback(model) ? (model.account?.id ?? null) : null,
        generation: model.notifications.generation,
        source: Soup.initialSource(model.soup) ?? null,
      }),
      dependenciesToStream: ({ accountId, generation, source }) =>
        accountId
          ? fileIndexFallback(accountId).pipe(
              Stream.map((change) =>
                Message.GotFileFallback({
                  accountId,
                  generation,
                  source,
                  change,
                }),
              ),
            )
          : Stream.empty,
    },
  ),
  creationShortcut: entry(
    { active: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        active: model.account !== null,
      }),
      dependenciesToStream: ({ active }) =>
        active
          ? Stream.fromEventListener<KeyboardEvent>(document, "keydown").pipe(
              Stream.filter((event) =>
                isShortcut(event, AppNavigation.creationShortcut),
              ),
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
          model.savedViews.sheet.isOpen ||
          model.files.categorySheet.isOpen ||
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
    {
      accountId: Schema.NullOr(Schema.String),
      generation: Schema.Int,
      isOwner: Schema.Boolean,
    },
    {
      modelToDependencies: (model) => ({
        isOwner: isOwner(model),
        accountId: model.account?.id ?? null,
        generation: model.notifications.generation,
      }),
      dependenciesToStream: ({ accountId, generation, isOwner }) =>
        accountId !== null
          ? workspaceChanges(accountId, isOwner).pipe(
              Stream.map((change) => {
                if (change === "session-expired")
                  return Message.SessionDenied();
                if (typeof change !== "string" && "mailboxes" in change)
                  return Message.LoadedSharedMailboxes({
                    generation,
                    ...change,
                  });
                if (typeof change !== "string" && "inboxVersion" in change)
                  return toInboxMessage(
                    Inbox.Message.LiveChanged({
                      version: change.inboxVersion,
                      refreshView: true,
                    }),
                  );
                if (typeof change !== "string" && "taskRunLeases" in change)
                  return Message.ReceivedTaskRunLeases({
                    accountId,
                    generation,
                    leases: change.taskRunLeases,
                  });
                if (typeof change !== "string")
                  return Message.DeployedTask({
                    generation,
                    deployment: change,
                  });
                if (change === chatHistoryInvalidated)
                  return Message.ChatHistoryInvalidated();
                if (
                  change === chatMembershipsChanged ||
                  isChatChannelChange(change)
                )
                  return Message.ChatChanged({
                    id:
                      change === chatMembershipsChanged
                        ? null
                        : changedChatChannel(change),
                  });
                switch (change) {
                  case decisionsChanged:
                    return toDecisionsMessage(Decisions.Message.LiveChanged());
                  case "mail-search-changed":
                    return Message.RecheckedMailSearch();
                  case privateMailRelationsChanged:
                    return Message.PrivateMailRelationsRefreshed();
                  case itemSourcesChanged:
                    return Message.WorkspaceSettingsRefreshed();
                  case tasksChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "tasks",
                    });
                  case filesChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "files",
                    });
                  case projectsChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "projects",
                    });
                  case linksChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "links",
                    });
                  case personalViewsChanged:
                    return Message.PersonalViewsRefreshRequested();
                  case viewsChanged:
                  case itemRelationsChanged:
                  case taskDependenciesChanged:
                    return Message.ItemViewsRefreshRequested({
                      source: "items",
                    });
                  default:
                    return Message.ItemViewsRefreshRequested({});
                }
              }),
            )
          : Stream.empty,
    },
  ),
  decisionUpdates: entry(
    { active: Schema.Boolean, waiting: Schema.Boolean },
    {
      modelToDependencies: (model) => ({
        active: model.page === "decisions" && isOwner(model),
        waiting: !!model.decisions.data?.planning.some(
          (job) => job.status !== "failed",
        ),
      }),
      dependenciesToStream: ({ active, waiting }) =>
        active
          ? Stream.fromSchedule(
              Schedule.spaced(waiting ? "5 seconds" : "30 seconds"),
            ).pipe(
              Stream.filter(() => document.visibilityState === "visible"),
              Stream.map(() => toDecisionsMessage(Decisions.Message.Poll())),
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
          ((model.page === "links" && model.links.fallback !== null) ||
            model.related !== null),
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
          (model.page === "tasks" ||
            model.embeddedDetail?.kind === "task" ||
            model.embeddedDetail?.kind === "project") &&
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

const canReadMail = (model: Model) =>
  isOwner(model) || Boolean(model.sharedMailboxes?.length);

const searchMailAccess = (model: Model, mailboxId: string) => ({
  allowed:
    model.sharedMailboxes?.some(({ id }) => id === mailboxId) ?? isOwner(model),
  manage: model.inbox.manageableMailboxIds.includes(mailboxId),
  readOnly: !isOwner(model),
});

const applySearchMail = (
  model: Model,
  result: ReturnType<typeof SearchMail.update>,
): Update.Return<Model, Message> => ({
  model: { ...model, searchMail: result.model },
  commands: Command.mapMessages(result.commands ?? [], toSearchMailMessage),
});

const selectSearchMailAccess: Update.Step<Model, Message> = (model) => {
  const detail = model.searchMail;
  return detail
    ? applySearchMail(
        model,
        SearchMail.setAccess(detail, searchMailAccess(model, detail.mailboxId)),
      )
    : { model };
};

const refreshSearchMail: Update.Step<Model, Message> = (model) =>
  model.searchMail
    ? applySearchMail(model, SearchMail.refresh(model.searchMail))
    : loadFallbackDetail(model);

const removeDeletedSearchResults = (
  model: Model,
  mailboxId: string,
  ids: readonly string[],
): Update.Return<Model, Message> => {
  const removed = new Set(
    ids.map((id) => searchSelectionHash({ mailboxId, id })),
  );
  const selected = model.searchSelection;
  const response = model.search.serverResponse;
  const filtered = {
    ...model.search,
    request: null,
    serverResponse: response && {
      ...response,
      results: response.results.filter(
        (row) =>
          row.kind !== "mail" ||
          row.mailboxId !== mailboxId ||
          !ids.includes(row.id),
      ),
    },
  };
  if (selected && !removed.has(searchSelectionHash(selected)))
    return { model: { ...model, search: filtered } };
  const rows = Array.from(
    document.querySelectorAll<HTMLAnchorElement>(
      ".search-workspace .workspace-results a[href]",
    ),
    (row) => row.hash,
  );
  const index = selected ? rows.indexOf(searchSelectionHash(selected)) : -1;
  const neighbor =
    index === -1
      ? undefined
      : (rows.slice(index + 1).find((hash) => hash && !removed.has(hash)) ??
        rows.slice(0, index).findLast((hash) => hash && !removed.has(hash)));
  const focus = (neighbor && searchSelectionFor(neighbor.slice(1))) || selected;
  const { pathname, search } = window.location;
  const {
    searchDetailBack: _detail,
    searchMailListBack: _list,
    ...state
  } = history.state ?? {};
  history.replaceState(state, "", pathname + search);
  const next: Model = {
    ...model,
    searchMail: null,
    searchSelection: null,
    search: filtered,
  };
  return focus
    ? foldSearch(next, Search.Message.ReturnedToList({ selection: focus }))
    : { model: next };
};

const canCreate = (model: Model, action: string) =>
  AppNavigation.canCreate(
    action,
    isOwner(model),
    Boolean(Inbox.composeSender(model.inbox)),
  );
const sameMailboxes = Schema.toEquivalence(ReadableMailboxes.fields.mailboxes);

const sharedViewSources = (soup: Soup.Model) =>
  (soup.sources ?? []).filter(
    (source) => !source.initial && Soup.readable(soup, source),
  );

const viewsFor = (
  model: Model,
  catalog: readonly SavedView[],
  matches: (view: SavedView) => boolean,
) =>
  viewsWithChanges(
    catalog,
    model.viewChanges.filter(({ view }) => matches(view)),
  );

const initialView = (view: SavedView) =>
  !view.workspaceId && !isPersonalSavedView(view);

const viewCatalog = (model: Model, projected = false) => {
  const read = (
    catalog: readonly SavedView[],
    matches: (view: SavedView) => boolean,
  ) => (projected ? viewsFor(model, catalog, matches) : catalog);
  return [
    ...read(savedViewCatalog(Soup.snapshot(model.soup)), initialView),
    ...read(model.personalViews ?? [], isPersonalSavedView),
    ...sharedViewSources(model.soup).flatMap((source) =>
      read(
        savedViewCatalog(Soup.snapshot(model.soup, source)),
        (view) => view.workspaceId === source.workspaceId,
      ),
    ),
  ];
};

const pendingView = (model: Model, view: SavedView) => {
  const draft = model.savedViews.draft;
  return (
    !!draft &&
    (draft._tag === "Create"
      ? view.id === draft.id && view.workspaceId === draft.source?.workspaceId
      : savedViewHref(view) === savedViewHref(draft.view))
  );
};

const selectedSavedView = (model: Model) => {
  const route = model.savedRoute;
  if (!route) return undefined;
  const { soup } = model;
  if (route.personal)
    return viewsFor(model, model.personalViews ?? [], isPersonalSavedView).find(
      ({ id }) => id === route.id,
    );
  if (
    !route.workspaceId ||
    route.workspaceId === Soup.initialSource(soup)?.workspaceId
  )
    return viewsFor(
      model,
      savedViewCatalog(Soup.snapshot(soup)),
      initialView,
    ).find(({ id }) => id === route.id);
  const source = sharedViewSources(soup).find(
    ({ workspaceId }) => workspaceId === route.workspaceId,
  );
  return (
    source &&
    viewsFor(
      model,
      savedViewCatalog(Soup.snapshot(soup, source)),
      (view) => view.workspaceId === source.workspaceId,
    ).find(({ id }) => id === route.id)
  );
};

const selectedSavedViewHref = (
  route: NonNullable<Model["savedRoute"]>,
  fileId?: string,
) =>
  route.workspaceId
    ? workspaceViewPath(route.workspaceId, route.id, fileId)
    : savedViewPath(route.id, fileId);

const currentDefinition = (model: Model) =>
  model.page === "files" && !collectionType(model)
    ? Files.definition(model.files)
    : Search.definition(model.search);

const LoadPersonalViews = Command.define("LoadPersonalViews", {
  args: { request: Schema.String, accountId: Schema.String },
  messages: [Message.LoadedPersonalViews],
  execute: ({ request, accountId }) =>
    Effect.tryPromise(async (signal) => {
      const views = await readViews(personalViewsApi, accountId, signal);
      return Message.LoadedPersonalViews({
        request,
        views: views === "session-expired" ? null : views,
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.LoadedPersonalViews({ request, views: null }),
      ),
    ),
});

const loadPersonalViews: Update.Step<Model, Message> = (model) => {
  if (!model.account) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, personalViewsRequest: request },
    commands: [LoadPersonalViews({ request, accountId: model.account.id })],
  };
};

const receiveTaskViews: Update.Step<Model, Message> = (model) => {
  if (model.page !== "tasks" || !mayUseInitialFallback(model)) return { model };
  if (Soup.initialUnavailable(model.soup))
    return foldTasks(model, Tasks.toViewMessage(TaskViews.Message.Load()));
  const index = Soup.snapshot(model.soup);
  return index
    ? foldTasks(
        model,
        Tasks.toViewMessage(
          TaskViews.Message.Synced({ views: taskViewCatalog(index) }),
        ),
      )
    : { model };
};

const loadFallbackDetail: Update.Step<Model, Message> = (model) => {
  if (!model.account) return { model };
  const selection = workspaceDetailSelection(model);
  if (!selection) return { model };
  if ("mailboxId" in selection) {
    return applySearchMail(
      model,
      SearchMail.open(selection, searchMailAccess(model, selection.mailboxId)),
    );
  }
  const item = selection;
  const source = model.soup.sources?.find(
    ({ workspaceId }) => workspaceId === item.workspaceId,
  );
  if (!source || !Soup.readable(model.soup, source)) {
    const waiting = WorkspaceItem.waiting(model.account.id, item, source);
    const workspaceItem =
      !model.soup.sources ||
      (source && Soup.syncFor(model.soup, source)?.status === "checking-access")
        ? WorkspaceItem.checkingAccess(waiting)
        : WorkspaceItem.unavailable(waiting);
    return { model: { ...model, workspaceItem } };
  }
  const opened = WorkspaceItem.open(model.account.id, item, source);
  return {
    model: { ...model, workspaceItem: opened.model },
    commands: Command.mapMessages(
      opened.commands ?? [],
      toWorkspaceItemMessage,
    ),
  };
};

const refreshWorkspaceItem: Update.Step<Model, Message> = (model) => {
  if (!model.workspaceItem) return { model };
  const refreshed = WorkspaceItem.refresh(model.workspaceItem);
  return {
    model: { ...model, workspaceItem: refreshed.model },
    commands: Command.mapMessages(
      refreshed.commands ?? [],
      toWorkspaceItemMessage,
    ),
  };
};

const workspaceMessage =
  (source: ItemSource) => (message: WorkspaceEditor.Message) =>
    Message.GotWorkspaceEditor({ source, message });

const foldWorkspaceEditor = (
  model: Model,
  source: ItemSource,
  message?: WorkspaceEditor.Message,
): Update.Return<Model, Message> => {
  const { workspaceId } = source;
  const current = model.workspaceEditors[workspaceId];
  const index = Soup.snapshot(model.soup, source);
  const session = model.files.session;
  if (
    !session ||
    !index ||
    (message && !sameItemSource(current?.source, source))
  )
    return { model };
  const editor =
    current && sameItemSource(current.source, source)
      ? current
      : WorkspaceEditor.init(session, source);
  const result = message
    ? WorkspaceEditor.update(editor, message, index)
    : WorkspaceEditor.receive(editor, index);
  if (result.model === current && !result.commands?.length) return { model };
  const next = {
    ...model,
    workspaceEditors: {
      ...model.workspaceEditors,
      [workspaceId]: result.model,
    },
  };
  const commands = Command.mapMessages(
    result.commands ?? [],
    workspaceMessage(source),
  );
  const out = result.outMessage;
  if (out?._tag === "SessionExpired") return expireReplicaSession(next);
  if (
    out?._tag === "OpenList" &&
    sameItemSource(sharedSource(next), source) &&
    ((message?._tag === "Task" && next.embeddedDetail?.kind === "task") ||
      (message?._tag === "File" && next.embeddedDetail?.kind === "file"))
  )
    return {
      model: next,
      commands: [...commands, ...returnFromDetail(next, out.mode).commands],
    };
  return { model: next, commands };
};

// A grant change retires all its drafts and late callbacks. Other workspaces
// can finish saving independently while the user moves between results.
const pruneWorkspaceEditors: Update.Step<Model, Message> = (model) => {
  const entries = Object.entries(model.workspaceEditors);
  if (!entries.length) return { model };
  const kept = entries.filter(([id, editor]) => {
    const source = model.soup.sources?.find((row) => row.workspaceId === id);
    return (
      source?.writable &&
      !source.initial &&
      sameItemSource(editor.source, source) &&
      Soup.syncFor(model.soup, source)?.status !== "access-lost" &&
      editor.files.session?.id === model.files.session?.id
    );
  });
  return kept.length === entries.length
    ? { model }
    : { model: { ...model, workspaceEditors: Object.fromEntries(kept) } };
};

// Editable row controls must have an editor before the first click, even
// when no task is open in the detail pane.
const selectTaskEditors: Update.Step<Model, Message> = (model) => {
  if (
    !model.account ||
    model.page !== "tasks" ||
    showsSearchCollection(model) ||
    model.tasks.projectId
  )
    return { model };
  const sources = activeSources(model).filter(
    (source) => !source.initial && source.writable,
  );
  return Update.combine(
    model,
    sources.map((source) => (current) => foldWorkspaceEditor(current, source)),
  );
};

const detailTask = (model: Model, message: Tasks.Message) => {
  const source = sharedSource(model);
  return source
    ? foldWorkspaceEditor(model, source, WorkspaceEditor.task(message))
    : foldTasks(model, message);
};

const detailFile = (model: Model, message: Files.Message) => {
  const source = sharedSource(model);
  return source
    ? foldWorkspaceEditor(model, source, WorkspaceEditor.file(message))
    : foldFiles(model, message);
};

const leaveEmbeddedDetail: Update.Step<Model, Message> = (model) => {
  const detail = model.embeddedDetail;
  if (!detail) return { model };
  const result =
    detail.kind === "task"
      ? detailTask(model, Tasks.Message.LeftDetail())
      : detail.kind === "file"
        ? detailFile(model, Files.Message.LeftDetail())
        : detail.kind === "contact"
          ? foldPeople(model, People.Message.LeftScopedDetail())
          : { model };
  return { ...result, model: { ...result.model, embeddedDetail: null } };
};

// Reconcile after both navigation and replica updates. Cold links can resolve
// their kind later, once the workspace and its access revision are known.
const selectEmbeddedDetail: Update.Step<Model, Message> = (model) => {
  if (!model.account) return { model };
  const scoped =
    model.scopedItem ||
    model.taskSelection ||
    model.fileSelection ||
    (model.searchSelection && showsSearchCollection(model));
  const detail = scoped ? embeddedDetailFor(model) : null;
  const source = detail?.source?.initial === false ? detail.source : undefined;
  if (
    detail === model.embeddedDetail &&
    (!source || model.workspaceEditors[source.workspaceId])
  ) {
    if (scoped && !detail && !model.workspaceItem && !model.searchMail)
      return loadFallbackDetail(model);
    return source ? foldWorkspaceEditor(model, source) : { model };
  }
  return Update.combine(model, [
    leaveEmbeddedDetail,
    (next) => {
      if (!detail)
        return scoped && !next.workspaceItem && !next.searchMail
          ? loadFallbackDetail(next)
          : { model: next };
      const selected: Model = {
        ...next,
        embeddedDetail: detail,
        workspaceItem: detail.kind === "contact" ? next.workspaceItem : null,
      };
      return source
        ? foldWorkspaceEditor(selected, source)
        : { model: selected };
    },
    (selected) => {
      if (!detail) return { model: selected };
      const { id } = detail;
      switch (detail.kind) {
        case "task":
          return Update.combine(selected, [
            (current) =>
              detailTask(current, Tasks.Message.OpenedDetail({ id })),
            (current) =>
              isOwner(current)
                ? foldPeople(current, People.Message.RequestedSelf())
                : { model: current },
          ]);
        case "file":
          return detailFile(selected, Files.Message.OpenedDetail({ id }));
        default:
          return { model: selected };
      }
    },
  ]);
};

const openSavedView = (
  model: Model,
  view: SavedView | null,
  previousPage?: Page,
): Update.Return<Model, Message> => {
  const fileId = model.savedRoute?.fileId ?? null;
  const unavailable = {
    model: {
      ...model,
      page: "search" as const,
      fileRoute: null,
      activeView: null,
    },
  };
  if (!view || (fileId && view.definition.source !== "files"))
    return unavailable;
  const { definition } = view;
  if (definition.source === "tasks")
    return {
      ...unavailable,
      commands: [Navigate({ href: taskViewPath(view.id), mode: "replace" })],
    };
  const sameView =
    model.activeView?.revision === view.revision &&
    savedViewHref(model.activeView) === savedViewHref(view);
  if (definition.source === "files") {
    const fileRoute = { id: fileId, category: definition.query.category };
    const opened = foldFiles(
      { ...model, activeView: view, page: "files", fileRoute },
      Files.Message.Opened({ ...fileRoute, refresh: previousPage !== "files" }),
    );
    return sameView
      ? opened
      : {
          ...opened,
          model: {
            ...opened.model,
            files: Files.applyView(opened.model.files, definition),
          },
        };
  }
  if (definition.query.type === "mail" && !canReadMail(model))
    return unavailable;
  const next: Model = {
    ...model,
    activeView: view,
    page: "search",
    fileRoute: null,
    collectionLocation: view.workspaceId ? null : model.collectionLocation,
  };
  if (next.collectionLocation && !view.workspaceId) return openCollection(next);
  if (
    sameView &&
    (view.workspaceId ?? null) === next.search.viewWorkspaceId &&
    sameDefinition(definition, Search.definition(next.search))
  )
    return foldSearch(next, Search.Message.Opened());
  const search = Search.applyView(
    searchContext(next),
    definition,
    view.workspaceId,
  );
  return {
    model: { ...next, search: Search.withoutSoup(search.model) },
    commands: Command.mapMessages(search.commands ?? [], toSearchMessage),
  };
};

const syncSavedView = (
  model: Model,
  previous: SavedView | undefined,
): Update.Return<Model, Message> => {
  const { savedRoute, savedViews, activeView } = model;
  if (
    !savedRoute ||
    savedViews.draft ||
    (activeView && activeView.id !== savedRoute.id)
  )
    return { model };
  const view = reconcileSavedView(
    activeView,
    currentDefinition(model),
    previous,
    selectedSavedView(model),
  );
  if (view === activeView) return { model };
  if (
    view &&
    activeView &&
    sameDefinition(view.definition, activeView.definition)
  )
    return { model: { ...model, activeView: view } };
  return openSavedView(model, view, model.page);
};

const reconcileWorkspaceViews =
  (previous: Model): Update.Step<Model, Message> =>
  (model) => {
    const sources = sharedViewSources(model.soup);
    const draftSource = model.savedViews.draft?.source;
    const next =
      draftSource &&
      !sources.some(
        (source) => source.writable && sameItemSource(draftSource, source),
      )
        ? { ...model, savedViews: SavedViews.initial }
        : model;
    const workspaceId =
      next.activeView?.workspaceId ?? next.savedRoute?.workspaceId;
    if (!workspaceId) return { model: next };
    const source = sources.find((source) => source.workspaceId === workspaceId);
    const oldSource = previous.soup.sources?.find(
      (source) => source.workspaceId === workspaceId,
    );
    const oldView = selectedSavedView(previous);
    if (
      next.activeView?.workspaceId &&
      (!source || !sameItemSource(oldSource, source))
    )
      return {
        model: {
          ...next,
          activeView: null,
          savedViews: SavedViews.initial,
          search: Search.forgetWorkspaceView(next.search),
          collectionLocation: null,
        },
      };
    return source ? syncSavedView(next, oldView) : { model: next };
  };

const loadPage = (
  model: Model,
  previousPage?: Page,
): Update.Return<Model, Message> => {
  if (model.calendar.offlineAccount) {
    if (!model.calendarRoute) return { model };
    return foldCalendar(
      model,
      Calendar.Message.Opened({
        ...model.calendarRoute,
        refresh: previousPage !== "calendar",
      }),
    );
  }
  if (!model.account) return { model };
  const mailboxId = model.mailRoute?.mailboxId ?? null;
  if (
    model.page === "mail" &&
    model.sharedMailboxes &&
    mailboxId !== null &&
    !model.sharedMailboxes.some(({ id }) => id === mailboxId)
  )
    return { model, commands: [Navigate({ href: mailPath, mode: "replace" })] };
  if (!isOwner(model)) {
    let redirect: string | null = null;
    if (model.page === "mail") {
      if (model.sharedMailboxes === null) return { model };
      if (!canReadMail(model)) redirect = tasksPath;
      else if (model.mailRoute?.folder === "trash") redirect = mailPath;
    } else if (!AppNavigation.pilotPages.has(model.page)) {
      redirect = tasksPath;
    } else if (
      model.settingsSection &&
      !canAccessSettings(model.settingsSection, false)
    ) {
      redirect = settingsSectionPath("account");
    }
    if (redirect)
      return {
        model,
        commands: [
          Navigate({
            href: redirect,
            mode: "replace",
          }),
        ],
      };
  }
  if (model.itemRoute || model.scopedItem) return { model };
  if (model.decisionsRoute)
    return foldDecisions(
      model,
      Decisions.Message.Opened({
        accountId: model.account.id,
        route: model.decisionsRoute,
      }),
    );
  if (model.savedRoute)
    return model.savedRoute.personal
      ? Update.combine(model, [
          (next) =>
            openSavedView(next, selectedSavedView(next) ?? null, previousPage),
          loadPersonalViews,
        ])
      : Update.combine(model, [
          (next) =>
            openSavedView(
              next,
              next.activeView ?? selectedSavedView(next) ?? null,
              previousPage,
            ),
          (next) =>
            next.page === "search" ? loadPersonalViews(next) : { model: next },
        ]);
  if (model.page === "search" || collectionType(model))
    return Update.combine(model, [
      (next) =>
        openCollection(
          next,
          previousPage === undefined && next.page === "search",
        ),
      loadPersonalViews,
    ]);
  if (model.page === "links") return receiveLinks(model);
  if (model.calendarRoute)
    return foldCalendar(
      model,
      Calendar.Message.Opened({
        ...model.calendarRoute,
        refresh: previousPage !== "calendar",
      }),
    );
  if (model.taskRoute) {
    const refresh = previousPage !== "tasks";
    const opened = Tasks.Message.Opened({ ...model.taskRoute, refresh });
    return Update.combine(model, [
      (next) => foldTasks(next, opened),
      receiveTaskViews,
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
        ...model.fileRoute,
        refresh: previousPage !== "files",
      }),
    );
  const mail = model.mailRoute;
  if (mail)
    return Update.combine(model, [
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
        (next) => foldPeople(next, People.Message.RequestedSelf()),
      ]);
    case "clients":
    case "tags":
      return { model };
    case "workspaces": {
      const { pathname, search, hash } = window.location;
      const redirect = legacyWorkspaceRedirect(pathname);
      return redirect
        ? {
            model,
            commands: [
              Navigate({ href: redirect + search + hash, mode: "replace" }),
            ],
          }
        : { model };
    }
    case "users":
      return Update.combine<Model, Message>(model, [
        (next) =>
          isLegacyAdminPath(window.location.pathname)
            ? {
                model: next,
                commands: [
                  Navigate({
                    href: usersSettingsPath(),
                    mode: "replace",
                  }),
                ],
              }
            : { model: next },
        (next) =>
          foldUserSettings(
            next,
            UserSettings.Message.Opened({ id: next.settingsUserId }),
          ),
      ]);
    case "mail":
    case "notifications":
    case "invitations":
    case null:
      return { model };
  }
};

const init = (url: URL): Update.Return<Model, Message> => {
  const model: Model = {
    ...(routeForUrl(url, true) ?? searchRoute),
    navigation: AppNavigation.init(),
    backgroundRefresh: BackgroundRefresh.initial,
    account: null,
    appearance: AccountSettings.initialAppearance,
    taskFieldSettings: AccountSettings.initialTaskFieldSettings,
    sessionCheck: "checking",
    offlineUntil: null,
    sessionRequest: null,
    accountSettings: AccountSettings.initial,
    userSettings: UserSettings.initial,
    settingsSheet: Dialog.init({ id: settingsSheetId }),
    workspaceNames: {},
    workspaceDetailRevision: 0,
    workspaceOverviewRevision: 0,
    workspaceInvitationCount: 0,
    pausedNames: null,
    sharedMailboxes: null,
    vaultAutoLock: "navigation",
    inbox: Inbox.initial,
    search: Search.init(),
    decisions: Decisions.initial,
    embeddedDetail: null,
    workspaceEditors: {},
    workspaceItem: null,
    searchMail: null,
    savedViews: SavedViews.initial,
    viewChanges: [],
    personalViews: null,
    personalViewsRequest: null,
    relationFilter: RelationFilter.initial,
    privateFilter: RelationFilter.initialPrivate,
    activeView: null,
    soup: Soup.initial,
    related: null,
    dependencies: null,
    people: People.initial,
    calendar: Calendar.initial(),
    chatRefreshRevision: 0,
    chatHistoryRevision: 0,
    tasks: Tasks.initial,
    files: Files.initial,
    fallbackFileIndex: null,
    creationDialog: Dialog.init({ id: creationDialogId }),
    creationMenuOpen: false,
    creationDraft: null,
    pendingCreateAction: null,
    signInNotice: null,
    links: Links.initial,
    notifications: Notifications.init(),
    reloadDialogOpen: false,
    clientsBusy: false,
    pending: false,
    error: null,
  };
  return loadAccount(model);
};

const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  matchMessage<Update.Return<Model, Message>>()(message, {
    RequestedUrl: ({ href }) => {
      const url = new URL(href);
      const route =
        url.origin === window.location.origin ? routeForUrl(url) : null;
      if (
        href !== window.location.href &&
        hasUnsavedEditor(model) &&
        !confirmLeaveEditor()
      )
        return { model };
      if (model.searchMail && route?.page === "mail") rememberSearchScroll();
      if (
        route &&
        mailboxFromSearch(url.search.slice(1)) === selectedMailbox()
      ) {
        const from = Update.combine(model, [
          closeNavigationOverflow,
          closeScreenSwitcher,
          closeFolderSheet,
        ]);
        if (href === window.location.href) {
          if (!route.savedRoute || route.searchSelection) return from;
          // Selecting the current view again explicitly discards local filters.
          return Update.combine(from.model, [
            () => from,
            (next) =>
              loadPage(
                { ...next, activeView: null, savedViews: SavedViews.initial },
                model.page,
              ),
          ]);
        }
        const collectionReturn = route.scopedItem
          ? (model.collectionReturn ??
            collectionReturnFor(
              window.location.pathname + window.location.search,
            ))
          : null;
        const searchDetailBack =
          Boolean(model.searchSelection && route.searchSelection) &&
          sameSearchList(route, model);
        const searchMailListBack =
          !model.searchSelection &&
          route.searchSelection &&
          "mailboxId" in route.searchSelection &&
          sameSearchList(route, model);
        const mail = route.mailRoute;
        const previousMail = model.mailRoute;
        const mailListDistance =
          mail?.id &&
          previousMail &&
          previousMail.folder === mail.folder &&
          previousMail.mailboxId === mail.mailboxId
            ? previousMail.id
              ? (history.state?.mailListDistance ?? 0) > 0
                ? history.state.mailListDistance + 1
                : undefined
              : 1
            : undefined;
        return {
          model: from.model,
          commands: [
            ...(from.commands ?? []),
            Navigate({
              href,
              mode: "push",
              ...(collectionReturn ? { collectionReturn } : {}),
              ...(searchDetailBack ? { searchDetailBack } : {}),
              ...(searchMailListBack ? { searchMailListBack } : {}),
              ...(mailListDistance ? { mailListDistance } : {}),
            }),
          ],
        };
      }
      const searchReturn =
        model.page === "search" && route?.page === "mail"
          ? Search.mailReturn(model.search)
          : undefined;
      return {
        model,
        commands: [
          Navigate({
            href,
            mode: "load",
            ...(searchReturn && { searchReturn }),
          }),
        ],
      };
    },
    ChangedUrl: ({ href }) => {
      const url = new URL(href);
      const requested = routeForUrl(url, true) ?? searchRoute;
      const activeView =
        requested.savedRoute?.id === model.activeView?.id &&
        (model.activeView?.workspaceId
          ? requested.savedRoute?.workspaceId === model.activeView.workspaceId
          : requested.savedRoute?.workspaceId ===
              model.savedRoute?.workspaceId ||
            requested.savedRoute?.workspaceId ===
              Soup.snapshot(model.soup)?.source?.workspaceId) &&
        Boolean(requested.savedRoute?.personal) ===
          Boolean(model.activeView && isPersonalSavedView(model.activeView))
          ? model.activeView
          : null;
      const route =
        requested.savedRoute && activeView?.definition.source === "files"
          ? {
              ...requested,
              page: "files" as const,
              fileRoute: {
                id: requested.savedRoute.fileId,
                category: activeView.definition.query.category,
              },
            }
          : requested;
      if (model.calendar.offlineAccount && route.page !== "calendar")
        return {
          model,
          commands: [Navigate({ href, mode: "load" })],
        };
      if (sameWorkspaceRoute(route, model))
        return isLegacyAdminPath(url.pathname) ||
          legacyWorkspaceRedirect(url.pathname) ||
          (model.page === "mail" &&
            !model.inbox.list &&
            !model.inbox.listRequest)
          ? loadPage(model)
          : { model };
      if (model.page === "tasks" && sameTaskList(route, model)) {
        const previous = model.taskSelection;
        return Update.combine(
          { ...model, taskSelection: route.taskSelection, workspaceItem: null },
          [
            closeProjectEditor,
            closeNavigationOverflow,
            closeScreenSwitcher,
            closeFolderSheet,
            (next) =>
              previous && !route.taskSelection
                ? {
                    model: next,
                    commands: [
                      Command.mapMessage(
                        Tasks.FocusList(previous),
                        toTasksMessage,
                      ),
                    ],
                  }
                : { model: next },
          ],
        );
      }
      if (model.page === "files" && sameFileList(route, model)) {
        const previous = model.fileSelection;
        return Update.combine(
          { ...model, fileSelection: route.fileSelection, workspaceItem: null },
          [
            closeNavigationOverflow,
            closeScreenSwitcher,
            closeFolderSheet,
            (next) => ({
              model: next,
              commands:
                previous && !route.fileSelection
                  ? [
                      Command.mapMessage(
                        Files.FocusList(previous),
                        toFilesMessage,
                      ),
                    ]
                  : [],
            }),
          ],
        );
      }
      // A selection change must not restart the current query or unmount its results.
      if (
        showsSearchCollection(model) &&
        (sameSearchList(route, model) ||
          (!model.collectionLocation &&
            collectionType(model) &&
            sameSearchList(route, {
              ...model,
              collectionLocation: Search.location(model.search),
            })))
      )
        return Update.combine(
          {
            ...model,
            collectionLocation: route.collectionLocation,
            searchSelection: route.searchSelection,
            workspaceItem: null,
            searchMail: null,
          },
          [
            closeNavigationOverflow,
            closeScreenSwitcher,
            closeFolderSheet,
            (next) =>
              !route.searchSelection && model.searchSelection
                ? foldSearch(
                    next,
                    Search.Message.ReturnedToList({
                      selection: model.searchSelection,
                    }),
                  )
                : { model: next },
          ],
        );
      return Update.combine(model, [
        leaveEmbeddedDetail,
        (next) =>
          next.page === "mail" && route.page !== "mail"
            ? foldInbox(next, Inbox.Message.LeftReader())
            : { model: next },
        closeProjectEditor,
        (next) =>
          next.page === "tasks" && !showsSearchCollection(next)
            ? foldTasks(next, Tasks.Message.LeftTaskView())
            : { model: next },
        closeNavigationOverflow,
        closeScreenSwitcher,
        closeFolderSheet,
        (next) =>
          next.page === "files" &&
          !showsSearchCollection(next) &&
          (route.page !== "files" ||
            searchCollectionFor(
              route,
              next.soup.sources,
              next.search.activeWorkspaceIds,
            ) !== null)
            ? foldFiles(next, Files.Message.Left())
            : { model: next },
        (next) =>
          showsSearchCollection(next)
            ? foldSearch(next, Search.Message.Left())
            : { model: next },
        (next) =>
          next.creationMenuOpen ? closeCreationMenu(next) : { model: next },
        (next) =>
          next.settingsSection === "account" &&
          route.settingsSection !== "account"
            ? foldPeople(next, People.Message.LeftSelfEditor())
            : { model: next },
        (next) =>
          next.settingsSection === "users" && route.settingsSection !== "users"
            ? foldUserSettings(next, UserSettings.Message.Left())
            : { model: next },
        (next) =>
          loadPage(
            {
              ...next,
              ...route,
              workspaceItem: null,
              searchMail: null,
              activeView,
              savedViews: SavedViews.initial,
              relationFilter: RelationFilter.initial,
              privateFilter:
                route.page === "files" &&
                next.page === "files" &&
                route.fileRoute?.category === next.fileRoute?.category &&
                route.savedRoute?.id === next.savedRoute?.id
                  ? next.privateFilter
                  : RelationFilter.initialPrivate,
              pendingCreateAction: null,
              error: null,
            },
            model.page,
          ),
        (next) =>
          model.itemRoute?.kind === "link" && showsNativeLinks(next)
            ? {
                model: next,
                commands: [
                  Command.mapMessage(
                    Links.FocusList({ id: model.itemRoute.id }),
                    toLinksMessage,
                  ),
                ],
              }
            : { model: next },
      ]);
    },
    RequestedFolderSheetClose: () => closeFolderSheet(model),
    GotSettingsSheetMessage: ({ message }) => foldSettingsSheet(model, message),
    GotNavigationMessage: ({ message }) => foldNavigation(model, message),
    ToggledWorkspace: ({ id }) => toggleActiveWorkspace(model, id),
    NavigationFinished: () => ({ model }),
    RetriedSessionCheck: () =>
      model.sessionRequest === null && model.sessionCheck === "failed"
        ? loadAccount({ ...model, sessionCheck: "checking" })
        : { model },
    SessionCheckFailed: ({ request }) =>
      model.sessionRequest !== request
        ? { model }
        : {
            model:
              model.offlineUntil !== null
                ? { ...model, sessionRequest: null }
                : {
                    ...update(model, Message.LoadedAccount({ account: null }))
                      .model,
                    sessionCheck: "failed",
                  },
          },
    SessionChecked: ({ request, account, searchReturn }) =>
      model.sessionRequest !== request
        ? { model }
        : update(
            model,
            Message.LoadedAccount({
              account,
              ...(searchReturn && { searchReturn }),
            }),
          ),
    OpenedOfflineCalendar: ({ request, accountId, until }) => {
      if (request !== model.sessionRequest) return { model };
      if (model.page !== "calendar" || Date.now() >= until)
        return update(model, Message.SessionCheckFailed({ request }));
      const reset = update(model, Message.LoadedAccount({ account: null }));
      return loadPage({
        ...reset.model,
        offlineUntil: until,
        calendar: {
          ...Calendar.initial(accountId),
          offlineAccount: accountId,
          date: model.calendar.date,
        },
      });
    },
    OfflineCalendarExpired: () =>
      model.offlineUntil === null
        ? { model }
        : {
            model: {
              ...model,
              calendar: Calendar.initial(),
              offlineUntil: null,
              sessionCheck: "failed",
            },
          },
    LostCalendarConnection: () =>
      model.page === "calendar" &&
      model.account &&
      model.sessionRequest === null
        ? loadAccount(model)
        : { model },
    RecheckOfflineCalendar: () =>
      model.offlineUntil !== null && Date.now() >= model.offlineUntil
        ? update(model, Message.OfflineCalendarExpired())
        : navigator.onLine
          ? update(model, Message.RestoredCalendarConnection())
          : { model },
    RestoredCalendarConnection: () =>
      model.page === "calendar" &&
      !model.account &&
      model.sessionRequest === null
        ? loadAccount(model)
        : { model },
    CalendarReplicaCoverage: ({ accountId, coverage }) =>
      model.account?.id === accountId
        ? { model: { ...model, calendar: { ...model.calendar, coverage } } }
        : { model },
    CalendarReplicaAccount: ({ previous, account }) =>
      previous === model.account?.id
        ? update(model, Message.LoadedAccount({ account }))
        : { model },
    SubmittedSignIn: () =>
      model.sessionCheck !== "resolved" || model.pending
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignIn({})],
          },
    ClickedSignOut: () =>
      signOutDisabled(model) ||
      (hasUnsavedChanges(model) &&
        !window.confirm("Sign out with unsaved changes?"))
        ? { model }
        : {
            model: { ...model, pending: true, error: null },
            commands: [SignOut({})],
          },
    BrowserSessionChanged: () => {
      const reset = update(model, Message.LoadedAccount({ account: null }));
      return loadAccount({ ...reset.model, sessionCheck: "checking" });
    },
    SessionDenied: () => {
      if (!model.account && !model.calendar.offlineAccount) return { model };
      markBrowserSessionChanged();
      const reset = update(model, Message.LoadedAccount({ account: null }));
      const { account, people, workspaceNames } = model;
      const draft = people.selfEditor.draft;
      const pausedNames =
        account && hasUnsavedNames(model)
          ? {
              accountId: account.id,
              profile:
                draft && People.hasUnsavedName(people)
                  ? Name.pauseForSignIn(draft)
                  : null,
              workspaces: Object.fromEntries(
                Object.entries(workspaceNames)
                  .filter(([id, draft]) =>
                    Name.hasUnsavedChanges(draft, Name.workspace(id)),
                  )
                  .map(([id, draft]) => [id, Name.pauseForSignIn(draft)]),
              ),
            }
          : null;
      return {
        model: { ...reset.model, pausedNames },
        commands: [ClearReplicaCaches({})],
      };
    },
    ClearedReplicaCaches: () => ({ model }),
    BackgroundRefreshDelayed: ({ revision }) => {
      const backgroundRefresh = BackgroundRefresh.reveal(
        model.backgroundRefresh,
        revision,
      );
      return backgroundRefresh === model.backgroundRefresh
        ? { model }
        : { model: { ...model, backgroundRefresh } };
    },
    LoadedAccount: ({ account, searchReturn }) => {
      if (account?.id !== model.account?.id) forgetVaultKey();
      const restored =
        model.pausedNames?.accountId === account?.id ? model.pausedNames : null;
      const people = People.init();
      const next: Model = {
        page: model.savedRoute ? "search" : model.page,
        savedRoute: model.savedRoute,
        scopedItem: model.scopedItem,
        embeddedDetail: null,
        workspaceEditors: {},
        searchSelection: model.searchSelection,
        decisionsRoute: model.decisionsRoute,
        decisions: Decisions.initial,
        taskSelection: model.taskSelection,
        fileSelection: model.fileSelection,
        collectionLocation: model.collectionLocation,
        collectionReturn: model.collectionReturn,
        itemRoute: model.itemRoute,
        activeView: null,
        savedViews: SavedViews.initial,
        workspaceItem: null,
        searchMail: null,
        viewChanges: [],
        personalViews: null,
        personalViewsRequest: null,
        relationFilter: RelationFilter.initial,
        privateFilter: RelationFilter.initialPrivate,
        navigation: AppNavigation.init(),
        backgroundRefresh: BackgroundRefresh.initial,
        account,
        appearance: AccountSettings.initialAppearance,
        taskFieldSettings: AccountSettings.initialTaskFieldSettings,
        sessionCheck: "resolved",
        offlineUntil: null,
        sessionRequest: null,
        accountSettings: AccountSettings.initial,
        userSettings:
          account?.id === instanceOwnerId
            ? UserSettings.init()
            : UserSettings.initial,
        settingsSection: model.settingsSection,
        workspaceSettingsRoute: model.workspaceSettingsRoute,
        settingsUserId: model.settingsUserId,
        settingsSheet: Dialog.init({ id: settingsSheetId }),
        workspaceNames: restored?.workspaces ?? {},
        workspaceDetailRevision: 0,
        workspaceOverviewRevision: 0,
        workspaceInvitationCount: 0,
        pausedNames: null,
        sharedMailboxes: null,
        vaultAutoLock: account ? readVaultAutoLock(account.id) : "navigation",
        inbox: Inbox.init(account !== null && account.id !== instanceOwnerId),
        related: null,
        dependencies: null,
        soup: Soup.initial,
        search: {
          ...Search.init(
            account?.id,
            model.page === "search" ? searchReturn : undefined,
            true,
          ),
          activeWorkspaceIds: account ? readSelection(account.id) : null,
        },
        people: {
          ...people,
          selfEditor: {
            ...people.selfEditor,
            draft: restored?.profile ?? null,
          },
        },
        calendar: {
          ...Calendar.initial(account?.id),
          ...(model.calendar.offlineAccount
            ? { date: model.calendar.date }
            : {}),
        },
        calendarRoute: model.calendarRoute,
        chatRefreshRevision: 0,
        chatHistoryRevision: 0,
        chatRoute: model.chatRoute,
        tasks: Tasks.init(account?.id),
        files: Files.init(account?.id),
        fallbackFileIndex: null,
        fileRoute: model.savedRoute ? null : model.fileRoute,
        creationDialog: Dialog.init({ id: creationDialogId }),
        creationMenuOpen: false,
        creationDraft: null,
        pendingCreateAction: null,
        taskRoute: model.taskRoute,
        mailRoute: model.mailRoute,
        peopleRoute: model.peopleRoute,
        signInNotice: null,
        links: { ...Links.initial, accountId: account?.id ?? "" },
        notifications: Notifications.clear(model.notifications),
        reloadDialogOpen: false,
        clientsBusy: false,
        pending: false,
        error: null,
      };
      return Update.combine(next, [
        (current) => loadPage(current),
        (current) =>
          account
            ? foldPeople(current, People.Message.RequestedSelf())
            : { model: current },
        (current) =>
          account && isOwner(current)
            ? foldInbox(current, Inbox.Message.RefreshedUnread())
            : { model: current },
      ]);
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
            return update(model, Message.SessionDenied());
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
    GotTaskFieldMessage: ({ message }) => {
      const { account, taskFieldSettings } = model;
      if (!account) return { model };
      if (message._tag === "Changed") {
        const { field, hidden } = message;
        if (
          model.pending ||
          taskFieldSettings._tag === "Saving" ||
          account.hiddenTaskFields[field] === hidden
        )
          return { model };
        const request = crypto.randomUUID();
        const change = { field, hidden };
        return {
          model: {
            ...model,
            taskFieldSettings: { _tag: "Saving", request, change },
          },
          commands: [
            Command.mapMessage(
              AccountSettings.SaveTaskField({ requestId: request, change }),
              toTaskFieldMessage,
            ),
          ],
        };
      }
      if (
        taskFieldSettings._tag !== "Saving" ||
        taskFieldSettings.request !== message.request
      )
        return { model };
      if (message.outcome === "signed-out")
        return update(model, Message.SessionDenied());
      if (message.outcome === "failed")
        return { model: { ...model, taskFieldSettings: { _tag: "Failed" } } };
      const { field, hidden } = taskFieldSettings.change;
      return {
        model: {
          ...model,
          account: {
            ...account,
            hiddenTaskFields: { ...account.hiddenTaskFields, [field]: hidden },
          },
          taskFieldSettings: AccountSettings.initialTaskFieldSettings,
        },
      };
    },
    CompletedAccountSettingsRequest: ({ request, message }) =>
      model.accountSettings.request === request &&
      model.accountSettings.pending !== null
        ? update(model, Message.GotAccountSettingsMessage({ message }))
        : { model },
    GotUserSettingsMessage: ({ message }) => foldUserSettings(model, message),
    LoadedSharedMailboxes: ({
      generation,
      mailboxes,
      manageableMailboxIds = [],
      senders,
      senderIdentities,
    }) => {
      if (!model.account || generation !== model.notifications.generation)
        return { model };
      const refreshed = Inbox.Message.RefreshedComposeSenders({
        senders: senders ?? [],
        ...(senderIdentities ? { senderIdentities } : {}),
      });
      if (
        model.sharedMailboxes &&
        sameMailboxes(model.sharedMailboxes, mailboxes)
      )
        return Update.combine(
          {
            ...model,
            inbox: Inbox.setManageableMailboxes(
              model.inbox,
              manageableMailboxIds,
            ),
          },
          [(current) => foldInbox(current, refreshed), selectSearchMailAccess],
        );
      const next: Model = {
        ...model,
        sharedMailboxes: mailboxes,
        inbox: {
          ...Inbox.init(!isOwner(model)),
          compose: model.inbox.compose,
          manageableMailboxIds,
        },
        search: {
          ...model.search,
          mailAvailable: mailboxes.length > 0,
        },
      };
      return Update.combine(next, [
        (current) => foldInbox(current, refreshed),
        selectSearchMailAccess,
        (current) =>
          current.page === "mail" || (current.savedRoute && !current.activeView)
            ? loadPage(current)
            : update(current, Message.RecheckedMailSearch()),
        (current) =>
          canReadMail(current)
            ? foldInbox(current, Inbox.Message.RefreshedUnread())
            : { model: current },
      ]);
    },
    GotAccountSettingsMessage: ({ message }) => {
      const account = model.account;
      if (!account) return { model };
      const settings = model.accountSettings;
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
        const result = update(model, Message.SessionDenied());
        return { ...result, model: { ...result.model, signInNotice: notice } };
      };
      const result = matchMessage<Update.Return<Model, Message>>()(message, {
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
          return {
            model: {
              ...model,
              accountSettings: {
                ...settings,
                dialog: { kind: dialog, key: crypto.randomUUID() },
                emailChange: null,
                error: "",
              },
            },
          };
        },
        CloseDialog: () =>
          settings.dialog && !model.pending && !settings.pending
            ? {
                model: {
                  ...model,
                  accountSettings: {
                    ...settings,
                    dialog: null,
                    emailChange: null,
                    error: "",
                  },
                },
              }
            : { model },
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
    ChatChanged: ({ id }) =>
      model.chatRoute && (id === null || id === model.chatRoute.id)
        ? {
            model: {
              ...model,
              chatRefreshRevision: model.chatRefreshRevision + 1,
            },
          }
        : { model },
    ChatHistoryInvalidated: () =>
      model.chatRoute
        ? {
            model: {
              ...model,
              chatHistoryRevision: model.chatHistoryRevision + 1,
            },
          }
        : { model },
    ChatOutcome: ({ generation, outcome }) => {
      if (generation !== model.notifications.generation) return { model };
      if (outcome._tag === "SessionExpired") return expireReplicaSession(model);
      if (!model.chatRoute || model.chatRoute.id !== outcome.from)
        return { model };
      const { id, mode } = outcome;
      return {
        model,
        commands: [
          Navigate({
            href: id === null ? chatPath : chatConversationPath(id),
            mode,
          }),
        ],
      };
    },
    GotTasksMessage: ({ message }) => {
      if (model.page === "tasks" && model.privateFilter.selection) {
        if (message._tag === "SavedViewFilters") return { model };
        if (
          message._tag === "ClearedFilters" ||
          message._tag === "CanceledViewFilters"
        )
          return foldTasks(clearPrivateFilter(model), message);
      }
      if (
        message._tag === "ToggledSplitView" &&
        model.taskSelection &&
        isWorkspaceSplit(model.tasks.layout)
      ) {
        if (hasUnsavedEditor(model) && !confirmLeaveEditor()) return { model };
        const result = foldTasks(model, message);
        return {
          model: result.model,
          commands: [
            ...(result.commands ?? []),
            ...returnFromDetail(result.model, "push").commands,
          ],
        };
      }
      if (message._tag === "Created") return saveCreation(model);
      if (
        message._tag === "TaskCreated" &&
        isScopedCreation(model) &&
        model.tasks.request?.id === message.request
      )
        return finishScopedCreation(model, message.task.id);
      const draft = model.creationDraft;
      if (draft?.kind === "task") {
        const task = model.tasks.creation;
        if (
          (message._tag === "PickedPropertyOption" ||
            message._tag === "PickedTagOption") &&
          message.target.surface === "creation" &&
          message.target.id === task?.draft.id &&
          !Tasks.creationFieldsLocked(model.tasks)
        ) {
          if (
            message._tag === "PickedPropertyOption" &&
            message.target.field === "projectId"
          ) {
            const creationDraft = CreationDraft.pickProject(
              draft,
              message.value,
            );
            return { model: { ...model, creationDraft } };
          }
          if (
            message._tag === "PickedTagOption" &&
            message.target.field === "tagIds"
          ) {
            const picker = model.tasks.picker;
            if (
              !picker?.open ||
              picker.id !== task.draft.id ||
              picker.field !== "tagIds" ||
              picker.surface !== "creation"
            )
              return { model };
            const creationDraft = CreationDraft.pickTaskTag(
              draft,
              message.value,
            );
            return { model: { ...model, creationDraft } };
          }
        }
        if (message._tag === "RetriedDraftScreenshots") {
          const destination = CreationDraft.binding(draft);
          if (
            !destination ||
            !writableCreationWorkspace(model, destination.workspaceId)
          )
            return { model };
        }
        if (
          message._tag === "Failed" &&
          model.tasks.request?.id === message.request &&
          model.tasks.request.operation._tag === "Create" &&
          (message.error === creationProblems.changed ||
            message.error === creationProblems.unavailable ||
            message.error === creationProblems.conflict)
        )
          return foldTasks(
            { ...model, creationDraft: { ...draft, error: message.error } },
            message,
          );
      }
      if (
        draft?.kind === "task" &&
        !model.tasks.creation?.saved &&
        message._tag === "GotDraftScreenshot" &&
        message.message._tag === "Picked"
      ) {
        const destination = CreationDraft.binding(draft);
        if (!destination?.initial)
          return {
            model: {
              ...model,
              creationDraft: {
                ...draft,
                notice: destination
                  ? "Task screenshots are available in the initial workspace."
                  : "Choose a workspace before adding a screenshot.",
              },
            },
          };
        return foldTasks(
          { ...model, creationDraft: { ...draft, locked: true } },
          message,
        );
      }
      return foldTasks(model, message);
    },
    ReceivedTaskRunLeases: ({ accountId, generation, leases }) =>
      accountId === model.account?.id &&
      generation === model.notifications.generation
        ? foldTasks(model, Tasks.Message.RunLeasesRenewed({ leases }))
        : { model },
    GotTaskFallback: ({ accountId, generation, change }) => {
      if (
        accountId !== model.account?.id ||
        generation !== model.notifications.generation ||
        !usesTaskFallback(model)
      )
        return { model };
      if (change === "session-expired") return expireReplicaSession(model);
      if (change === "unavailable")
        return foldTasks(model, Tasks.Message.IndexUnavailable());
      return receiveTaskIndex(model, change);
    },
    GotFileFallback: ({ generation, accountId, source, change }) => {
      const current = Soup.initialSource(model.soup);
      if (
        generation !== model.notifications.generation ||
        accountId !== model.account?.id ||
        !usesFileFallback(model) ||
        (current ? !sameItemSource(source ?? undefined, current) : !!source)
      )
        return { model };
      if (change === "session-expired") return expireReplicaSession(model);
      if (change === "unavailable")
        return foldFiles(model, Files.Message.IndexUnavailable({ accountId }));
      return receiveItemFiles(
        !model.fallbackFileIndex ||
          change.version > model.fallbackFileIndex.version
          ? { ...model, fallbackFileIndex: change }
          : model,
      );
    },
    GotFilesMessage: ({ message }) => {
      if (message._tag === "CreatedDocument") return saveCreation(model);
      if (message._tag === "SelectedTagFilter" && message.value) {
        const workspace = fileListSources(model).workspaces.find((row) =>
          Files.matchesFileSource(row, message.source ?? null),
        );
        if (!workspace?.index?.tags.some(({ id }) => id === message.value))
          return { model };
      }
      if (
        message._tag === "ToggledSplitView" &&
        model.fileSelection &&
        isWorkspaceSplit(model.files.layout)
      ) {
        if (hasUnsavedEditor(model) && !confirmLeaveEditor()) return { model };
        return Update.combine(model, [
          (next) => foldFiles(next, message),
          (next) => returnFromDetail(next, "push"),
        ]);
      }
      if (
        model.files.request?.id ===
        ("request" in message ? message.request : null)
      ) {
        if (
          message._tag === "DocumentLoaded" &&
          model.files.request.operation._tag === "CreateDocument" &&
          isScopedCreation(model)
        )
          return finishScopedCreation(model, message.document.file.id);
        if (
          message._tag === "Uploaded" &&
          model.creationDraft?.kind === "upload"
        ) {
          if (isScopedCreation(model))
            return finishScopedCreation(model, message.file.id);
          const result = foldFiles(model, message);
          const closed = foldCreationDialog(
            { ...result.model, creationDraft: null },
            Dialog.Message.RequestedClose(),
          );
          return {
            model: closed.model,
            commands: [...(result.commands ?? []), ...(closed.commands ?? [])],
          };
        }
      }
      return foldFiles(model, message);
    },
    PersonalViewsRefreshRequested: () =>
      showsSearchCollection(model) || model.savedRoute?.personal
        ? loadPersonalViews(model)
        : { model },
    ItemViewsRefreshRequested: ({ source }) => {
      return Update.combine(model, [
        // Older keys can change without advancing the item cursor.
        (next) =>
          (source === "links" || !source) && next.links.fallback
            ? receiveLinks(next)
            : { model: next },
        (current) =>
          current.related &&
          !current.related.load &&
          Soup.initialUnavailable(current.soup)
            ? foldRelated(current, Related.Message.Refresh())
            : { model: current },
      ]);
    },
    GotRelationFilterMessage: ({ message }) =>
      foldRelationFilter(model, message),
    CanceledSearchViewChanges: () => {
      const view = model.activeView;
      if (view?.definition.source !== "search" || model.savedViews.pending)
        return { model };
      return {
        model,
        commands: [
          Navigate({
            href: savedViewHref(
              view,
              Soup.snapshot(model.soup)?.source?.workspaceId,
            ),
            mode: "replace",
          }),
        ],
      };
    },
    GotSavedViewsMessage: ({ message }) => {
      if (
        (model.search.privateRelation || model.privateFilter.selection) &&
        (message._tag === "Create" ||
          message._tag === "Save" ||
          (message._tag === "Submit" &&
            model.savedViews.draft?._tag === "Create"))
      )
        return { model };
      const result = foldSavedViews(model, message);
      // A dialog owns its original revision. On cancel, pick up any sync
      // event that arrived while it was open, preserving local query edits.
      if (
        (message._tag === "GotDialog" || message._tag === "Submit") &&
        model.savedViews.draft &&
        !result.model.savedViews.draft &&
        model.activeView
      )
        return Update.combine(model, [
          () => result,
          (next) => syncSavedView(next, model.activeView ?? undefined),
        ]);
      return result;
    },
    LoadedPersonalViews: ({ request, views }) => {
      if (request !== model.personalViewsRequest) return { model };
      const previous = selectedSavedView(model);
      const next = {
        ...model,
        personalViews: views ?? model.personalViews,
        personalViewsRequest: null,
        viewChanges: views
          ? reconcileViewChanges(
              model.viewChanges,
              viewCatalog(model),
              [
                ...viewCatalog(model).filter(
                  (view) => !isPersonalSavedView(view),
                ),
                ...views,
              ],
              isPersonalSavedView,
              (view) => pendingView(model, view),
            )
          : model.viewChanges,
      };
      return model.savedRoute?.personal
        ? syncSavedView(next, previous)
        : { model: next };
    },
    GotItemReplicaMessage: ({ accountId, generation, change }) => {
      if (
        accountId !== model.account?.id ||
        generation !== model.notifications.generation
      )
        return { model };
      if (change === "session-expired") return expireReplicaSession(model);
      const soup = Soup.receive(model.soup, change);
      if (soup === model.soup) return { model };
      if (typeof change !== "string" && "_tag" in change)
        return { model: { ...model, soup } };

      const inventory = typeof change !== "string" && "sources" in change;
      const sync =
        typeof change !== "string" && "status" in change ? change : undefined;
      const search = searchContext(model);
      const ids = inventory
        ? reconcileSelection(search.activeWorkspaceIds, change.sources)
        : search.activeWorkspaceIds;
      if (ids && ids !== search.activeWorkspaceIds)
        saveSelection(accountId, ids);
      const received = Search.receiveSoup(
        Search.selectWorkspaces(search, ids, false).model,
        soup,
        showsSearchCollection(model),
        sync,
      );
      let next = { ...model, soup, search: Search.withoutSoup(received.model) };
      const commands = Command.mapMessages(
        received.commands ?? [],
        toSearchMessage,
      );

      const oldInitial = Soup.initialSource(model.soup);
      const initial = Soup.initialSource(soup);
      const retiredInitial =
        (inventory &&
          (!initial || (oldInitial && !sameItemSource(oldInitial, initial)))) ||
        (sync?.source.initial && sync.status === "access-lost");
      if (retiredInitial) {
        next = {
          ...next,
          files: {
            ...Files.init(accountId),
            category: model.files.category,
            layout: model.files.layout,
            collectionView: model.files.collectionView,
            creation: model.files.creation,
            ...(model.files.tagSource?.initial === false && {
              tagFilter: model.files.tagFilter,
              tagSource: model.files.tagSource,
            }),
            ...(model.files.relationSource?.initial === false && {
              relatedTo: model.files.relatedTo,
              relationSource: model.files.relationSource,
            }),
          },
          tasks: { ...Tasks.init(accountId), creation: model.tasks.creation },
          links: {
            ...Links.initial,
            accountId,
            creation: model.links.creation,
          },
          creationDraft: model.creationDraft && {
            ...model.creationDraft,
            error: creationProblems.changed,
          },
          fallbackFileIndex: null,
          viewChanges: next.viewChanges.filter(
            ({ view }) => view.workspaceId || isPersonalSavedView(view),
          ),
          activeView:
            model.savedRoute?.personal || model.activeView?.workspaceId
              ? model.activeView
              : null,
          related: null,
        };
      }

      if (inventory) {
        for (const previous of model.soup.sources ?? []) {
          if (
            previous.writable !== false &&
            !change.sources.some(
              (source) =>
                sameItemSource(previous, source) && source.writable !== false,
            )
          )
            next = withoutCreationWorkspace(next, previous.workspaceId);
        }
        if (collectionType(model) !== collectionType(next))
          return loadPage(next);
      }
      if (sync?.status === "access-lost")
        next = withoutCreationWorkspace(next, sync.source.workspaceId);

      const index = Soup.snapshot(soup);
      const initialChanged = index !== Soup.snapshot(model.soup);
      const confirmedSources = [
        ...(index && initialChanged ? [undefined] : []),
        ...(sync &&
        !sync.source.initial &&
        Soup.snapshot(soup, sync.source) &&
        Soup.snapshot(soup, sync.source) !==
          Soup.snapshot(model.soup, sync.source)
          ? [sync.source.workspaceId]
          : []),
      ];
      const changes = next.viewChanges.filter(({ view }) => {
        if (!view.workspaceId) return true;
        const source = sharedViewSources(soup).find(
          ({ workspaceId }) => workspaceId === view.workspaceId,
        );
        const old = sharedViewSources(model.soup).find(
          ({ workspaceId }) => workspaceId === view.workspaceId,
        );
        return source && sameItemSource(old, source);
      });
      next = {
        ...next,
        viewChanges: reconcileViewChanges(
          changes,
          viewCatalog(model),
          viewCatalog(next),
          (view) =>
            !isPersonalSavedView(view) &&
            confirmedSources.includes(view.workspaceId),
          (view) => pendingView(model, view),
        ),
      };
      return Update.combine(next, [
        (current) => ({ model: current, commands }),
        (current) => {
          if (!index || !initialChanged) return { model: current };
          return {
            model: {
              ...current,
              files: Files.bindSource(current.files, accountId, index.source),
              tasks: Tasks.bindSource(current.tasks, accountId, index.source),
              related:
                current.related && !current.related.source
                  ? Related.receiveItemIndex(current.related, index)
                  : current.related,
            },
          };
        },
        ...(index && initialChanged
          ? [receiveItemFiles, receiveItemTasks]
          : []),
        ...(initialChanged ||
        Soup.initialUnavailable(model.soup) !== Soup.initialUnavailable(soup)
          ? [receiveLinks, receiveTaskViews]
          : []),
        (current) =>
          Soup.initialUnavailable(soup) &&
          !Soup.initialUnavailable(model.soup) &&
          current.related &&
          !current.related.source &&
          mayUseInitialFallback(current)
            ? foldRelated(current, Related.Message.Refresh())
            : { model: current },
        (current) =>
          initialChanged &&
          current.savedRoute &&
          !current.activeView?.workspaceId
            ? syncSavedView(current, selectedSavedView(model))
            : { model: current },
        (current) => {
          if (
            sync &&
            current.related?.source &&
            sameItemSource(current.related.source, sync.source)
          ) {
            const snapshot = Soup.snapshot(soup, sync.source);
            if (snapshot && snapshot !== Soup.snapshot(model.soup, sync.source))
              return {
                model: {
                  ...current,
                  related: Related.receiveItemIndex(current.related, snapshot),
                },
              };
          }
          return { model: current };
        },
        (current) => {
          const detail = current.workspaceItem;
          if (!detail) return { model: current };
          const workspaceId = detail.item.workspaceId;
          if (inventory) {
            const source = change.sources.find(
              (row) => row.workspaceId === workspaceId,
            );
            if (!source)
              return {
                model: {
                  ...current,
                  workspaceItem: WorkspaceItem.unavailable(detail),
                },
              };
            return sameItemSource(detail.source, source)
              ? { model: current }
              : loadFallbackDetail(current);
          }
          if (!sync || sync.source.workspaceId !== workspaceId)
            return { model: current };
          if (sync.status === "access-lost")
            return {
              model: {
                ...current,
                workspaceItem: WorkspaceItem.unavailable(detail),
              },
            };
          if (sync.status === "checking-access")
            return {
              model: {
                ...current,
                workspaceItem: WorkspaceItem.checkingAccess(detail),
              },
            };
          const previous = Soup.syncFor(model.soup, sync.source);
          if (
            sameItemSource(detail.source, sync.source) &&
            previous?.status !== "checking-access" &&
            (sync.status !== "ready" ||
              detail.request ||
              sync.snapshot === previous?.snapshot)
          )
            return { model: current };
          if (!soup.sources) return { model: current };
          const opened =
            (detail.detail?.item.kind === "task" || detail.detail?.contact) &&
            sameItemSource(detail.source, sync.source)
              ? WorkspaceItem.refresh(detail)
              : WorkspaceItem.open(accountId, detail.item, sync.source);
          return {
            model: { ...current, workspaceItem: opened.model },
            commands: Command.mapMessages(
              opened.commands ?? [],
              toWorkspaceItemMessage,
            ),
          };
        },
      ]);
    },
    GotRelatedMessage: ({ message }) => foldRelated(model, message),
    GotPrivateFilterMessage: ({ message }) => {
      if (!model.account) return { model };
      if (
        message._tag === "SessionExpired" &&
        (message.request === model.privateFilter.memberRequest ||
          message.request === model.privateFilter.choiceRequest)
      )
        return expireReplicaSession(model);
      const result = bindPrivateFilter(
        RelationFilter.updatePrivate(
          model.privateFilter,
          message,
          model.account.id,
          privateFilterKind(model),
        ),
      )(model);
      if (
        (model.page === "tasks" || model.page === "files") &&
        !showsSearchCollection(model) &&
        message._tag === "Picked" &&
        result.model.privateFilter.selection !== model.privateFilter.selection
      )
        return Update.combine(model, [
          () => result,
          (next) =>
            next.page === "files"
              ? foldFiles(next, Files.Message.SelectedRelation({ id: null }))
              : selectRelation(next, null),
        ]);
      return result;
    },
    PrivateMailRelationsRefreshed: () => ({ model }),
    RecheckedMailSearch: () =>
      !model.account || !showsSearchCollection(model)
        ? { model }
        : Update.combine(model, [
            (current) =>
              current.searchSelection && "mailboxId" in current.searchSelection
                ? refreshSearchMail(current)
                : { model: current },
            (current) =>
              !current.search.privateRelation &&
              searchIncludesMail(current.search.filters)
                ? foldSearch(current, Search.Message.RefreshedResults())
                : { model: current },
          ]),
    ReturnedToSearchDetail: () => {
      if (model.searchSelection && history.state?.searchDetailBack === true)
        history.back();
      return { model };
    },
    ReturnedFromSearchMail: ({ href }) => {
      if (!model.searchMail) return { model };
      if (
        history.state?.searchDetailBack === true ||
        history.state?.searchMailListBack === true
      ) {
        history.back();
        return { model };
      }
      return { model, commands: [Navigate({ href, mode: "replace" })] };
    },
    GotDependenciesMessage: ({ message }) => {
      const dependency = model.dependencies;
      if (!dependency) return { model };
      if (message._tag === "CreatedPrerequisite") {
        if (!Dependencies.canChange(dependency, message.id)) return { model };
        const created = startCreation(model, "task", {
          id: message.id,
          workspaceId: dependency.source?.workspaceId ?? null,
        });
        if (created.model === model) return created;
        const closed = foldDependencies(created.model, message);
        return {
          model: closed.model,
          commands: [...(created.commands ?? []), ...(closed.commands ?? [])],
        };
      }
      if (
        dependency.remote &&
        model.workspaceItem &&
        (message._tag === "Retry" ||
          (message._tag === "Saved" &&
            message.request === dependency.write?.request &&
            message.error === null))
      )
        return Update.combine(model, [
          (current) => foldDependencies(current, message),
          refreshWorkspaceItem,
        ]);
      return foldDependencies(model, message);
    },
    GotDecisionsMessage: ({ message }) => {
      if (model.page !== "decisions" || !isOwner(model)) return { model };
      if (
        Decisions.discardsDraft(model.decisions, message) &&
        !confirmLeaveEditor()
      )
        return { model };
      const result = foldDecisions(model, message);
      const next = result.model.decisions;
      if (!next.data || model.decisions === next) return result;
      const route = Decisions.location(next);
      const href = decisionsHref(route);
      if (
        model.decisionsRoute &&
        href !== decisionsHref(model.decisionsRoute)
      ) {
        history.replaceState(history.state, "", href);
        return { ...result, model: { ...result.model, decisionsRoute: route } };
      }
      return result;
    },
    GotSearchMessage: ({ message }) => {
      if (!showsSearchCollection(model)) return { model };
      if (
        message._tag === "SessionExpired" &&
        Search.matchesRequest(model.search, message.request)
      )
        return update(model, Message.SessionDenied());
      const result = foldSearch(model, message);
      const before = Search.location(model.search);
      const after = Search.location(result.model.search);
      const changed = !sameCollectionLocation(before, after);
      const closeDetail =
        model.searchSelection &&
        (!sameSearchFilters(before.filters, after.filters) ||
          (message._tag === "ToggledSplitView" &&
            !result.model.search.layout.split));
      if (!changed && !closeDetail) return result;
      if (closeDetail && hasUnsavedEditor(model) && !confirmLeaveEditor())
        return { model };
      const { pathname, search, hash } = window.location;
      const href = pathname + search + (closeDetail ? "" : hash);
      const {
        searchDetailBack: _searchDetailBack,
        searchMailListBack: _searchMailListBack,
        ...state
      } = history.state ?? {};
      // Filtering replaces this entry. Loading another page keeps its selection.
      history.replaceState(
        closeDetail ? state : history.state,
        "",
        changed && !model.activeView?.workspaceId
          ? collectionHref(href, after)
          : href,
      );
      return {
        ...result,
        model: {
          ...result.model,
          ...(changed && !model.activeView?.workspaceId
            ? { collectionLocation: after }
            : {}),
          ...(closeDetail
            ? { searchSelection: null, workspaceItem: null, searchMail: null }
            : {}),
        },
      };
    },
    GotSearchMailMessage: ({ message }) => {
      const detail = model.searchMail;
      if (!detail) return { model };
      const expired =
        message._tag === "Tools"
          ? MessageTools.expiredRequest(message.message)
          : message._tag === "SessionExpired" ||
              (message._tag === "Mutated" &&
                message.completion._tag === "SessionExpired")
            ? message.request
            : null;
      if (expired && SearchMail.sessionExpired(detail, expired))
        return update(model, Message.SessionDenied());
      const result = SearchMail.update(
        detail,
        message,
        model.inbox.senderIdentities,
      );
      const { feedback } = result;
      const deleted =
        result.deleted?.ids ??
        (result.removedMessage ? [result.removedMessage] : null);
      return Update.combine(model, [
        () => applySearchMail(model, result),
        (current) =>
          result.compose
            ? foldInbox(current, Inbox.toComposeMessage(result.compose))
            : { model: current },
        ...(feedback
          ? [(current: Model) => applyNotification(current, feedback)]
          : []),
        (current) =>
          deleted
            ? removeDeletedSearchResults(current, detail.mailboxId, deleted)
            : { model: current },
        (current) =>
          result.refreshMail
            ? foldInbox(current, Inbox.Message.RefreshedUnread())
            : { model: current },
        (current) =>
          result.refreshMail
            ? foldSearch(current, Search.Message.RefreshedResults())
            : { model: current },
      ]);
    },
    GotWorkspaceEditor: ({ source, message }) =>
      foldWorkspaceEditor(model, source, message),
    GotWorkspaceItemMessage: ({ message }) => {
      if (!model.workspaceItem) return { model };
      const result = WorkspaceItem.update(model.workspaceItem, message);
      return {
        model: { ...model, workspaceItem: result.model },
        commands: Command.mapMessages(
          result.commands ?? [],
          toWorkspaceItemMessage,
        ),
      };
    },
    OpenedCreationMenu: () =>
      model.account &&
      !model.creationMenuOpen &&
      model.pendingCreateAction === null &&
      !creationEditor(model)
        ? foldCreationDialog(
            {
              ...model,
              creationMenuOpen: true,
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
          : foldInbox(
              next,
              Inbox.Message.OpenedCompose({
                ...(model.mailRoute?.mailboxId
                  ? { mailboxId: model.mailRoute.mailboxId }
                  : {}),
                triggerId: AppNavigation.createButtonId,
              }),
            );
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
          case "upload":
            return update(model, Message.ClosedCreationUpload());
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
              creationMenuOpen: false,
              creationDraft: null,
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
    FocusUpdated: () => ({ model }),
    PickedCreationOption: ({ value }) => pickCreationOption(model, value),
    LoadedCreationWorkspaces: ({ id, workspaces }) => {
      if (model.creationDraft?.id !== id) return { model };
      const previous = model.creationDraft;
      const creationDraft = CreationDraft.loaded(
        previous,
        model.soup.sources && workspaces
          ? workspaces.filter((workspace) =>
              model.soup.sources?.some(
                (source) =>
                  source.workspaceId === workspace.id &&
                  source.writable !== false &&
                  (workspace.accessRevision === undefined ||
                    source.accessRevision === workspace.accessRevision) &&
                  Soup.readable(model.soup, source),
              ),
            )
          : workspaces,
      );
      const destination = CreationDraft.binding(creationDraft);
      const task = model.tasks.creation;
      return {
        model: {
          ...model,
          creationDraft,
          tasks:
            task?.saved &&
            destination &&
            task.destination?.workspaceId === destination.workspaceId
              ? { ...model.tasks, creation: { ...task, destination } }
              : previous.kind === "task" &&
                  task?.error &&
                  task.error === previous.error
                ? { ...model.tasks, creation: { ...task, error: null } }
                : model.tasks,
        },
      };
    },
    PickedCreationWorkspace: ({ id }) => ({
      model: model.creationDraft
        ? {
            ...model,
            creationDraft: CreationDraft.pickWorkspace(model.creationDraft, id),
          }
        : model,
    }),
    PickedCreationTag: ({ id }) => {
      const draft = model.creationDraft;
      if (
        !draft ||
        draft.kind !== "document" ||
        !CreationDraft.selected(draft)?.tags.some((tag) => tag.id === id)
      )
        return { model };
      const tagIds = draft.tagIds.includes(id)
        ? draft.tagIds.filter((tag) => tag !== id)
        : [...draft.tagIds, id];
      return {
        model: { ...model, creationDraft: { ...draft, tagIds, error: null } },
      };
    },
    ReviewedCreationDestination: () => {
      const draft = model.creationDraft;
      return draft && model.account && !draft.loading
        ? {
            model: { ...model, creationDraft: { ...draft, loading: true } },
            commands: [
              LoadCreationWorkspaces({
                id: draft.id,
                accountId: model.account.id,
              }),
            ],
          }
        : { model };
    },
    SelectedCreationFile: ({ selected }) => ({
      model:
        model.creationDraft?.kind === "upload"
          ? {
              ...model,
              creationDraft: {
                ...model.creationDraft,
                uploadId: selected ? crypto.randomUUID() : null,
                locked: model.creationDraft.locked || selected,
              },
            }
          : model,
    }),
    SubmittedCreationUpload: () => saveCreation(model),
    ClosedCreationUpload: () =>
      model.files.request?.operation._tag === "Upload"
        ? { model }
        : foldCreationDialog(
            { ...model, creationDraft: null },
            Dialog.Message.RequestedClose(),
          ),
    GotLinksMessage: ({ message }) => {
      if (message._tag === "SubmittedCreate") return saveCreation(model);
      if (
        message._tag === "Saved" &&
        isScopedCreation(model) &&
        model.links.request?.id === message.request
      )
        return finishScopedCreation(model, message.link.id);
      return model.pending &&
        ["RequestedDeletion", "Retried"].includes(message._tag)
        ? { model }
        : foldLinks(model, message);
    },
    GotNotificationMessage: ({ message }) =>
      model.pending && message._tag === "Activated"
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
    DismissedReloadDialog: () => ({
      model: { ...model, reloadDialogOpen: false },
    }),
    ConfirmedReload: () =>
      model.reloadDialogOpen ? { model, commands: [ReloadApp({})] } : { model },
    RequestFailed: ({ error }) => ({
      model: { ...model, pending: false, error },
    }),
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
          model.people.selfEditor.saving,
          loadRequest,
          saveRequest,
          directory.listRequest,
          directory.editRequest,
          directory.deletion?.request,
        ].includes(message.request) ||
          Object.hasOwn(directory.restorations, message.request))
      )
        return update(model, Message.SessionDenied());
      let result = foldPeople(model, message);
      const scoped = scopedContact(model);
      const deleted =
        message._tag === "DeletedRecord" &&
        message.request === directory.deletion?.request
          ? directory.deletion
          : null;
      const saved =
        (message._tag === "Saved" &&
          (message.request === saveRequest ||
            message.request === directory.editRequest)) ||
        ((message._tag === "SavedSelf" || message._tag === "GotNameMessage") &&
          result.model.people.self !== model.people.self);
      const restored =
        message._tag === "RestoredRecord" &&
        directory.restorations[message.request]?.id === message.person.id;
      if (
        scoped &&
        message._tag === "Saved" &&
        message.request === directory.editRequest &&
        message.person.id === scoped.person.id &&
        scoped.person.revision === directory.editTarget?.revision &&
        model.workspaceItem?.detail
      ) {
        result = {
          ...result,
          model: {
            ...result.model,
            workspaceItem: {
              ...model.workspaceItem,
              request: null,
              detail: {
                ...model.workspaceItem.detail,
                contact: message.person,
              },
            },
          },
        };
      }
      if (
        model.account &&
        (deleted ||
          restored ||
          (saved && message._tag === "Saved" && !message.person.self) ||
          (message._tag === "ContactMutationFailed" &&
            result.model !== model &&
            (message.status === 404 || message.status === 409)))
      )
        refreshItems(
          model.account.id,
          message._tag === "ContactMutationFailed"
            ? undefined
            : (scoped?.source ?? Soup.initialSource(model.soup)),
        );
      if (
        scoped &&
        model.workspaceItem &&
        ((message._tag === "Failed" &&
          message.request === directory.editRequest &&
          (message.status === 404 || message.status === 409)) ||
          (message._tag === "ContactMutationFailed" &&
            message.request === directory.deletion?.request &&
            (message.status === 404 || message.status === 409)))
      ) {
        const detail =
          message.status === 404
            ? WorkspaceItem.checkingAccess(model.workspaceItem)
            : model.workspaceItem;
        const refreshed = WorkspaceItem.refresh(detail);
        result = {
          ...result,
          model: { ...result.model, workspaceItem: refreshed.model },
          commands: [
            ...(result.commands ?? []),
            ...Command.mapMessages(
              refreshed.commands ?? [],
              toWorkspaceItemMessage,
            ),
          ],
        };
      }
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
      if (
        deleted?.source &&
        model.workspaceItem?.item.id === deleted.id &&
        sameItemSource(model.workspaceItem.source, deleted.source)
      ) {
        const href = model.scopedItem
          ? (model.collectionReturn ?? contactsListPath(deleted.kind))
          : window.location.pathname + window.location.search;
        return {
          ...result,
          commands: [
            ...(result.commands ?? []),
            Navigate({ href, mode: "replace" }),
          ],
        };
      }
      if (model.page !== "mail" || !(saved || deleted || restored))
        return result;
      const inbox = foldInbox(result.model, Inbox.Message.UpdatedProfiles());
      return {
        model: inbox.model,
        commands: [...(result.commands ?? []), ...(inbox.commands ?? [])],
      };
    },
    GotInboxMessage: ({ message }) => {
      if (message._tag === "GotMessageTools" && model.page !== "mail")
        return { model };
      if (message._tag === "RequestedPerson")
        return isOwner(model)
          ? foldPeople(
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
            )
          : { model };
      if (message._tag === "LiveChanged" && model.page !== "mail")
        return foldInbox(
          model,
          Inbox.Message.LiveChanged({
            version: message.version,
            refreshView: false,
          }),
        );
      if (
        message._tag === "RequestedBack" &&
        model.account &&
        model.mailRoute?.id
      ) {
        const distance = history.state?.mailListDistance;
        if (Number.isSafeInteger(distance) && distance > 0) {
          history.go(-distance);
          return { model };
        }
        return {
          model,
          commands: [
            Navigate({
              href: selectedMailboxUrl(folderPath(model.mailRoute.folder)),
              mode: "replace",
            }),
          ],
        };
      }
      const expired =
        message._tag === "GotMessageTools"
          ? MessageTools.expiredRequest(message.message)
          : null;
      if (expired && MessageTools.hasRequest(model.inbox.messageTools, expired))
        return update(model, Message.SessionDenied());
      const deleting = model.inbox.deleteRequest;
      const moving = model.inbox.archiveRequest;
      if (
        message._tag === "SessionExpired" &&
        (message.request === model.inbox.listRequest?.id ||
          message.request === model.inbox.filters.contactsRequest ||
          message.request === model.inbox.entryRequest ||
          message.request === model.inbox.recovery.request ||
          message.request === model.inbox.threadRequest ||
          message.request === model.inbox.unreadRequest ||
          Object.values(model.inbox.readRequests).some(
            ({ request }) => request === message.request,
          ) ||
          message.request === model.inbox.compose.request ||
          message.request === model.inbox.compose.loadingSenders ||
          message.request === model.inbox.quickReply.request ||
          message.request === model.inbox.senderRuleRequest?.request ||
          message.request === model.inbox.emptyTrashRequest ||
          message.request === deleting?.request ||
          message.request === moving?.request)
      ) {
        return update(model, Message.SessionDenied());
      }
      const result = foldInbox(model, message);
      const compose = model.inbox.compose;
      const detail = result.model.searchMail;
      if (
        message._tag === "GotComposeMessage" &&
        message.message._tag === "Sent" &&
        message.message.request === compose.request &&
        detail &&
        detail.id === compose.reply?.searchAnchor &&
        detail.mailboxId === compose.reply.mailboxId
      )
        return Update.combine(result.model, [
          () => result,
          (current) =>
            applySearchMail(current, SearchMail.refreshAfterSend(detail)),
        ]);
      if (
        message._tag === "GotRecoveryMessage" &&
        message.message._tag === "Restored" &&
        model.inbox.recovery.request === message.message.request &&
        model.inbox.recovery.restoring === message.message.id &&
        showsSearchCollection(result.model)
      )
        return Update.combine(model, [
          () => result,
          (current) => update(current, Message.RecheckedMailSearch()),
        ]);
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
        (!deleting.mailboxId ||
          !model.mailRoute.mailboxId ||
          deleting.mailboxId === model.mailRoute.mailboxId) &&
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
    ConnectedClientsOutcome: ({ generation, outcome }) => {
      if (!model.account || model.notifications.generation !== generation)
        return { model };
      switch (outcome._tag) {
        case "Busy":
          return { model: { ...model, clientsBusy: outcome.busy } };
        case "SessionExpired":
          return update(model, Message.SessionDenied());
        default:
          return applyNotification(model, outcome);
      }
    },
    WorkspaceDetailEvent: ({ generation, event }) => {
      if (!model.account || generation !== model.notifications.generation)
        return { model };
      return WorkspaceDetailEvents.match(event, {
        DraftsChanged: ({ names }) => ({
          model: { ...model, workspaceNames: names },
        }),
        ListChanged: () => ({ model: refreshWorkspaceOverview(model) }),
        SessionExpired: () => update(model, Message.SessionDenied()),
      });
    },
    WorkspaceSettingsRefreshed: () =>
      model.account
        ? {
            model: {
              ...refreshWorkspaceOverview(model),
              workspaceDetailRevision: model.workspaceDetailRevision + 1,
            },
          }
        : { model },
    WorkspaceInvitationCountChanged: ({ generation, count }) =>
      generation === model.notifications.generation &&
      count !== model.workspaceInvitationCount
        ? { model: { ...model, workspaceInvitationCount: count } }
        : { model },
  });

const accountSettingsView = (model: Model, h: HtmlBuilder<Message>) => {
  const account = model.account;
  if (!account) return [];
  return [
    h.div.class("account-rows").children([
      AccountProfile.view(model.people, account.email, h, toPeopleMessage),
      AccountPreferences.view(
        {
          theme: account.theme,
          appearance: model.appearance,
          hiddenTaskFields: account.hiddenTaskFields,
          taskFieldSettings: model.taskFieldSettings,
          vaultAutoLock: isOwner(model) ? model.vaultAutoLock : null,
          busy: model.pending,
        },
        h,
        (action) => {
          switch (action._tag) {
            case "SelectedTheme":
              return toAppearanceMessage(
                AccountSettings.AppearanceMessage.SelectedTheme({
                  value: action.value,
                }),
              );
            case "RetriedTheme":
              return toAppearanceMessage(
                AccountSettings.AppearanceMessage.RetriedTheme(),
              );
            case "ChangedTaskField":
              return toTaskFieldMessage(
                AccountSettings.TaskFieldMessage.Changed({
                  field: action.field,
                  hidden: action.hidden,
                }),
              );
            case "SelectedVaultAutoLock":
              return Message.SelectedVaultAutoLock({ value: action.value });
          }
        },
      ),
      AccountSecurity.view(
        account,
        model.accountSettings,
        model.pending,
        h,
        toAccountSettingsMessage,
      ),
    ]),
  ];
};

const settingsView = (
  model: Model,
  screenSwitcher: ScreenSwitcherSlot,
  h: HtmlBuilder<Message>,
) => {
  const owner = isOwner(model);
  const requestedSection = model.settingsSection ?? "account";
  const section = canAccessSettings(requestedSection, owner)
    ? requestedSection
    : "account";
  const navigation = settingsNavigation(section, owner, h);
  const users = section === "users" ? model.userSettings : null;
  const selectedUserId = users?.selectedId ?? null;
  const split = users !== null && isWorkspaceSplit(users.layout);
  const usersListVisible = users === null || UserSettings.isListVisible(users);
  const user = users === null ? undefined : UserSettings.selectedUser(users);
  const content = {
    account: () => accountSettingsView(model, h),
    notifications: () => [PushSettings(h, { props: { isOwner: owner } })],
    mail: () => [mailSettings(h)],
    clients: () => [h.div.attr("id", ConnectedClients.slotId).children([])],
    workspaces: () =>
      model.workspaceSettingsRoute?.kind === "detail"
        ? [h.div.attr("id", WorkspaceSettingsHost.slotId).children([])]
        : [h.div.attr("id", WorkspaceOverviewHost.slotId).children([])],
    tags: () => [h.div.attr("id", TagSettingsHost.slotId).children([])],
    invitations: () => [invitationSettings(h)],
    users: () => [],
  }[section]();

  return workspace(
    {
      className: "settings-workspace",
      layout: split ? "split" : "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          title:
            (!usersListVisible && user?.email) || settingsSectionLabel(section),
          navigation: [
            ...(!usersListVisible
              ? [
                  screenHeaderBack(
                    {
                      href: usersSettingsPath(),
                      label: "Back to Users",
                    },
                    h,
                  ),
                ]
              : []),
            h.div.class("workspace-drawer-trigger").children([
              button(
                {
                  variant: "ghost",
                  size: "icon-sm",
                  ariaLabel: "Settings sections",
                  attributes: [
                    attribute("id", `${model.settingsSheet.id}-button`),
                    attribute("aria-expanded", model.settingsSheet.isOpen),
                  ],
                  dialogId: model.settingsSheet.id,
                  onClick: toSettingsSheetMessage(
                    Dialog.Message.RequestedOpen(),
                  ),
                  children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                },
                h,
              ),
            ]),
          ],
          endControls: users
            ? [
                ...(usersListVisible
                  ? [
                      button(
                        {
                          size: "sm",
                          dialogId: UserDirectory.createDialogId,
                          attributes: [
                            attribute("id", UserDirectory.createTriggerId),
                            attribute("aria-expanded", users.createOpen),
                          ],
                          onClick: toUserSettingsMessage(
                            UserSettings.Message.RequestedCreate(),
                          ),
                          children: ["Create user"],
                        },
                        h,
                      ),
                    ]
                  : []),
                workspaceLayoutButton(
                  users.layout,
                  toUserSettingsMessage(
                    UserSettings.Message.ToggledSplitView(),
                  ),
                  h,
                ),
              ]
            : section === "account"
              ? [
                  button(
                    {
                      size: "sm",
                      variant: "ghost",
                      disabled: signOutDisabled(model),
                      onClick: Message.ClickedSignOut(),
                      children: [
                        outlineIcon(h, [
                          "M9 4H4v16h5",
                          "M9 12h12m-5-5 5 5-5 5",
                        ]),
                        "Sign out",
                      ],
                    },
                    h,
                  ),
                ]
              : [],
        },
        h,
      ),
      detailHeader: split ? screenHeader({ pane: "detail" }, h) : null,
      sidebar: { switcher: screenSwitcher, content: navigation },
      hasSelection: selectedUserId !== null,
      list: users
        ? renderSection(h, {
            slotId: "user-settings-list",
            view: UserSettings.listView,
            model: users,
            toParentMessage: toUserSettingsMessage,
          })
        : h.div.class("workspace-list").children([
            h.div
              .key(section)
              .class("workspace-results")
              .children([h.div.class("settings-content").children(content)]),
          ]),
      detail:
        users && selectedUserId !== null
          ? renderSection(h, {
              slotId: "user-settings-detail",
              view: UserSettings.detailView,
              model: users,
              toParentMessage: toUserSettingsMessage,
            })
          : undefined,
      sheet: navigationDrawer(
        {
          model: model.settingsSheet,
          triggerId: `${model.settingsSheet.id}-button`,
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

const pageHeading = (model: Model) => {
  const origin =
    model.collectionReturn &&
    workspaceRouteFor(
      new URL(model.collectionReturn, window.location.origin).pathname,
    );
  const page =
    origin && origin.page !== "components" ? origin.page : model.page;
  const title = model.itemRoute
    ? itemLabel(model.itemRoute.kind)
    : {
        search: "Search",
        decisions: "Decisions",
        links: "Links",
        mail: "Mail",
        chat: "Chat",
        calendar: "Calendar",
        tasks: "Tasks",
        files: "Files",
        vault: "Vault",
        contacts: "Contacts",
        settings: "Settings",
        components: "Components",
      }[page];
  return { page: page === "decisions" ? ("search" as const) : page, title };
};

const appTitle = (model: Model) => {
  if (model.calendar.offlineAccount && model.page === "calendar")
    return `Calendar · ${appName}`;
  if (!model.account) return appName;
  const contact = scopedContact(model);
  const selectedTitle = contact
    ? People.displayName(contact.person)
    : model.embeddedDetail
      ? Soup.snapshot(model.soup, sharedSource(model))?.items.find(
          ({ id }) => id === model.embeddedDetail?.id,
        )?.title
      : (model.workspaceItem?.detail?.item.title ??
        model.searchMail?.entry?.subject);
  return `${selectedTitle ?? model.activeView?.name ?? pageHeading(model).title} · ${appName}`;
};

const workspaceView = (
  model: Model,
  h: HtmlBuilder<Message>,
): readonly Html[] => {
  if (!model.account || model.page === "components") return [];
  const { title } = pageHeading(model);
  const error = h.p.attr("role", "alert").children([model.error ?? ""]);
  const menu = model.creationMenuOpen;
  const editor = creationEditor(model);
  const compactSwitcher =
    model.page === "chat"
      ? model.navigation.mobile && model.chatRoute?.id != null
      : model.navigation.drawer;
  const switcherPlacement = compactSwitcher ? "compact" : "sidebar";
  const placeSwitcher =
    (render: () => Html): ScreenSwitcherSlot =>
    (placement) =>
      placement === switcherPlacement ? render() : null;
  const screenSwitcher = placeSwitcher(() =>
    AppNavigation.screenSwitcherView(
      model.page === "decisions" ? "search" : model.page,
      model.navigation.switcherOpen,
      isOwner(model),
      canReadMail(model),
      (open) =>
        toNavigationMessage(
          AppNavigation.Message.ChangedSwitcherOpen({ open }),
        ),
      h,
    ),
  );
  const browseType = collectionType(model);
  const accountId = model.account.id;
  const viewProps = () => {
    const workspaceSources = sharedViewSources(model.soup);
    const views = viewCatalog(model, true);
    return {
      model: model.savedViews,
      accountId,
      source: model.page === "files" && !browseType ? "files" : "search",
      collectionType: browseType,
      workspaceId: Soup.snapshot(model.soup)?.source?.workspaceId,
      workspaceSources,
      views,
      active: model.activeView,
      definition: currentDefinition(model),
      privateFilterApplied: Boolean(
        model.search.privateRelation || model.privateFilter.selection,
      ),
      toParentMessage: toSavedViewsMessage,
    } as const;
  };
  const browse = () => {
    const currentList = window.location.pathname + window.location.search;
    const listHref =
      browseType && !model.collectionLocation
        ? collectionHref(currentList, Search.location(model.search))
        : currentList;
    const item = model.workspaceItem;
    const selectionHref = searchSelectionHref(listHref);
    const pane = model.searchMail
      ? {
          ...SearchMail.pane(
            model.searchMail,
            toSearchMailMessage,
            h,
            model.inbox.senderIdentities,
          ),
          back: Message.ReturnedFromSearchMail({ href: listHref }),
          actions: SearchMail.actions(model.searchMail),
          archive: toSearchMailMessage(SearchMail.Message.Archive()),
          emitMenu: (
            message: Extract<SearchMail.Message, { _tag: "Menu" }>["message"],
          ) => toSearchMailMessage(SearchMail.Message.Menu({ message })),
        }
      : undefined;
    return SearchView.view(
      searchContext(model),
      canReadMail(model),
      model.page === "search"
        ? searchNavigation(
            {
              ...viewProps(),
              activeWorkspaceSources: activeSources(model).filter((source) =>
                Soup.readable(model.soup, source),
              ),
              initialActive: Soup.initialSelected(
                model.soup,
                model.search.activeWorkspaceIds,
              ),
              cancel: Message.CanceledSearchViewChanges(),
              facets: SearchView.facetsFor(
                searchContext(model),
                canReadMail(model),
              ),
              toSearchMessage,
            },
            h,
          )
        : { controls: [savedViewsControl(viewProps(), h)] },
      relationFilter(model, h),
      combinedRelations(model) ? null : privateFilterControl(model, h),
      {
        title: model.activeView?.name ?? title,
        listHref,
        selection: model.searchSelection,
        backToDetail:
          history.state?.searchDetailBack === true
            ? Message.ReturnedToSearchDetail()
            : undefined,
        pane,
        editor:
          model.embeddedDetail || item
            ? (navigation) =>
                (model.embeddedDetail
                  ? embeddedDetailView(model, h, { navigation }, listHref)
                  : null) ??
                (item &&
                  WorkspaceItem.pane(
                    item,
                    showWorkspaceName(model, item.item.workspaceId),
                    toWorkspaceItemMessage,
                    h,
                    fallbackDependencySlot(model, h, (id) =>
                      selectionHref({ workspaceId: item.item.workspaceId, id }),
                    ),
                    selectionHref,
                    { navigation, toLinksMessage },
                  ))
            : undefined,
        ...(browseType ? { type: browseType } : {}),
        screenSwitcher,
      },
      toSearchMessage,
      h,
    );
  };
  const initialReadable = mayUseInitialFallback(model);
  return [
    h.main
      .class("page")
      .attr("aria-label", title)
      .children([
        model.scopedItem || model.itemRoute
          ? model.itemRoute
            ? tagLinkDetail(
                {
                  ...model.itemRoute,
                  ...routeItems(model.soup),
                  related: relatedSlot(model, h),
                  screenSwitcher,
                  toLinksMessage,
                },
                h,
              )
            : standaloneDetail(model, h)
          : model.savedRoute && !model.activeView
            ? savedViewStatus(model, h)
            : {
                search: browse,
                decisions: () =>
                  isOwner(model)
                    ? renderSection(h, {
                        slotId: "decisions",
                        view: decisionsView,
                        model: model.decisions,
                        slots: {
                          screenSwitcher: screenSwitcher(switcherPlacement),
                        },
                        viewInputs: (slots) => ({
                          screenSwitcher: placeSwitcher(
                            () => slots.screenSwitcher,
                          ),
                        }),
                        toParentMessage: toDecisionsMessage,
                      })
                    : null,
                links:
                  browseType === "links"
                    ? browse
                    : () => {
                        const { index, readable } = routeItems(model.soup);
                        return LinksView.listView(
                          readable ? model.links : Links.initial,
                          {
                            index,
                            disabled: model.pending,
                            screenSwitcher,
                          },
                          h,
                          toLinksMessage,
                        );
                      },
                mail: () =>
                  InboxView.view(
                    model.inbox,
                    { screenSwitcher, mailboxes: model.sharedMailboxes },
                    h,
                    toInboxMessage,
                  ),
                calendar: () =>
                  CalendarView.view(
                    model.calendar,
                    { screenSwitcher },
                    h,
                    toCalendarMessage,
                  ),
                chat: () => null,
                tasks:
                  browseType === "tasks"
                    ? browse
                    : () => {
                        const native = nativeTaskInputs(model, h);
                        return renderSection(h, {
                          slotId: "tasks",
                          view: tasksView,
                          model: initialReadable
                            ? model.tasks
                            : {
                                ...Tasks.initial,
                                list: model.tasks.list,
                                layout: model.tasks.layout,
                                sort: model.tasks.sort,
                              },
                          slots: {
                            screenSwitcher: screenSwitcher(switcherPlacement),
                            relationFilter: relationFilter(
                              model,
                              h,
                              native.scope.workspaces,
                            ),
                          },
                          viewInputs: (slots) => ({
                            screenSwitcher: placeSwitcher(
                              () => slots.screenSwitcher,
                            ),
                            related: relatedSlot(model, h),
                            dependencies: dependencySlot(model, h),
                            itemSyncFailed: routeItems(model.soup).failed,
                            relationFilter: () => slots.relationFilter,
                            ...taskViewInputs(model),
                            ...native,
                          }),
                          toParentMessage: toTasksMessage,
                        });
                      },
                files:
                  browseType === "files"
                    ? browse
                    : () => {
                        const scope = fileListSources(model);
                        const savedRoute = model.savedRoute;
                        return renderSection(h, {
                          slotId: "files",
                          view: FilesBrowse.view,
                          model: initialReadable
                            ? model.files
                            : {
                                ...Files.initial,
                                category: model.files.category,
                                layout: model.files.layout,
                                collectionView: model.files.collectionView,
                                filterMenu: model.files.filterMenu,
                                categorySheet: model.files.categorySheet,
                                tagFilter: model.files.tagFilter,
                                tagSource: model.files.tagSource,
                                relatedTo: model.files.relatedTo,
                                relationSource: model.files.relationSource,
                                relationMembers: model.files.relationMembers,
                              },
                          slots: {
                            screenSwitcher: screenSwitcher(switcherPlacement),
                            relationFilter: relationFilter(
                              model,
                              h,
                              undefined,
                              scope,
                            ),
                            savedViews: savedViewsControl(viewProps(), h),
                          },
                          viewInputs: (slots) => ({
                            scope,
                            selection: model.fileSelection
                              ? FileSelection.Workspace(model.fileSelection)
                              : initialReadable && model.files.selectedId
                                ? FileSelection.Personal({
                                    id: model.files.selectedId,
                                  })
                                : null,
                            scopedDetail: (selection, chrome) =>
                              nativeFileDetail(model, selection, chrome, h),
                            ...(model.privateFilter.selection
                              ? {
                                  privateMembers: new Set(
                                    model.privateFilter.members ?? [],
                                  ),
                                }
                              : {}),
                            screenSwitcher: placeSwitcher(
                              () => slots.screenSwitcher,
                            ),
                            related: relatedSlot(model, h),
                            relationFilter: () => slots.relationFilter,
                            savedViews: () => slots.savedViews,
                            ...(savedRoute
                              ? {
                                  savedViewHref: (id?: string) =>
                                    selectedSavedViewHref(savedRoute, id),
                                }
                              : {}),
                          }),
                          toParentMessage: toFilesMessage,
                        });
                      },
                vault: () =>
                  isOwner(model)
                    ? vaultSetup(accountId, model.vaultAutoLock, h)
                    : null,
                contacts: () =>
                  PeopleDirectory.view(
                    model.people.directory,
                    {
                      screenSwitcher,
                      section: model.peopleRoute?.section ?? "person",
                      isOwner: isOwner(model),
                      related: relatedSlot(model, h),
                    },
                    h,
                    toPeopleMessage,
                  ),
                settings: () => settingsView(model, screenSwitcher, h),
              }[model.page](),
        Chat(h, {
          key: String(model.notifications.generation),
          props: {
            accountId,
            route: model.page === "chat" ? model.chatRoute : null,
            refreshRevision: model.chatRefreshRevision,
            historyRevision: model.chatHistoryRevision,
            projectName: isOwner(model)
              ? (Projects.find(
                  model.tasks.projects,
                  model.chatRoute?.id ?? null,
                )?.name ?? null)
              : null,
          },
          slots: {
            sidebarSwitcher: h.div
              .class("chat-shell-slot")
              .children(screenSwitcher("sidebar")),
            compactSwitcher: h.div
              .class("chat-shell-slot")
              .children(screenSwitcher("compact")),
            projects: isOwner(model)
              ? sidebarGroup(
                  {
                    label: "Projects",
                    className: "chat-conversation-list",
                    action: createProjectButton(
                      model.tasks.projects,
                      toProjectMessage,
                      h,
                    ),
                    content: projectNavigation(
                      model.tasks.projects,
                      model.chatRoute?.id ?? null,
                      "chat",
                      toProjectMessage,
                      h,
                    ),
                  },
                  h,
                )
              : h.div.attr("hidden", ""),
          },
          onEmit: (outcome) =>
            Message.ChatOutcome({
              generation: model.notifications.generation,
              outcome,
            }),
        }),
        model.page === "chat" &&
          isOwner(model) &&
          projectDialog(model.tasks.projects, toProjectMessage, h),
        error,
      ]),
    PeopleDirectory.editorDialog(
      model.people,
      isOwner(model),
      h,
      toPeopleMessage,
    ),
    InboxView.composer(model.inbox.compose, h, toInboxMessage),
    Dialog.view(
      {
        model: model.creationDialog,
        title: menu || !editor ? "Create" : creationEditors[editor].title,
        size:
          editor === "task" || editor === "document" ? "extra-wide" : undefined,
        padded: !menu && editor !== "task" && editor !== "document",
        showHeader: !menu && editor !== "task" && editor !== "document",
        showCloseButton: false,
        pending: editor === "event" && Calendar.busy(model.calendar),
        content: (initialFocus) => {
          if (menu)
            return creationMenu(
              {
                id: "creation-command",
                items: creationItems.filter(
                  ({ value }) =>
                    canCreate(model, value) &&
                    (value !== "upload" ||
                      (!model.pending && model.files.request === null)),
                ),
                searchLabel: "Search create options",
                onPick: (value) => Message.PickedCreationOption({ value }),
              },
              h,
            );
          const draft = model.creationDraft;
          const destination = CreationDraft.binding(draft);
          const blocked =
            !destination ||
            !writableCreationWorkspace(model, destination.workspaceId);
          const busy = Boolean(
            model.tasks.request ||
            model.files.request ||
            model.links.request ||
            Tasks.writingCreation(model.tasks),
          );
          const destinationView = () =>
            draft
              ? creationDraftView(
                  draft,
                  h,
                  {
                    workspace: (id) => Message.PickedCreationWorkspace({ id }),
                    tag: (id) => Message.PickedCreationTag({ id }),
                    reload: Message.ReviewedCreationDestination(),
                  },
                  busy,
                )
              : null;
          const withDestination = (content: Html) =>
            draft
              ? h.div
                  .class("soup-creation-dialog")
                  .children([destinationView(), content])
              : content;
          switch (editor) {
            case "event":
              return CalendarView.eventEditor(
                model.calendar,
                h,
                toCalendarMessage,
              );
            case "task":
              return TaskEditor.createView(
                model.tasks,
                {
                  blocked,
                  scopedDraft: draft,
                  destinationBusy: busy,
                  sharedDestination: destination?.initial === false,
                  ...taskViewInputs(model),
                },
                h,
                {
                  task: toTasksMessage,
                  workspace: (id) => Message.PickedCreationWorkspace({ id }),
                  reviewDestination: () =>
                    Message.ReviewedCreationDestination(),
                },
              );
            case "document":
              return withDestination(
                renderSection(h, {
                  slotId: "document-creation",
                  view: documentCreateView,
                  model: model.files,
                  viewInputs: { blocked },
                  toParentMessage: toFilesMessage,
                }),
              );
            case "link":
              return withDestination(
                LinksView.createView(
                  model.links,
                  { disabled: model.pending, blocked },
                  h,
                  toLinksMessage,
                ),
              );
            case "upload":
              return withDestination(
                fileUploadView(
                  draft?.id ?? "upload",
                  {
                    blocked,
                    busy,
                    uploading: model.files.request?.operation._tag === "Upload",
                    selected: Boolean(draft?.uploadId),
                    error: model.files.error,
                  },
                  {
                    selected: (selected) =>
                      Message.SelectedCreationFile({ selected }),
                    submitted: Message.SubmittedCreationUpload,
                    canceled: Message.ClosedCreationUpload,
                  },
                  h,
                ),
              );
            case null:
              return null;
          }
        },
        toParentMessage: toCreationDialogMessage,
      },
      h,
    ),
  ];
};

const savedViewStatus = (model: Model, h: HtmlBuilder<Message>) => {
  const index = Soup.snapshot(model.soup);
  const saved = selectedSavedView(model);
  const workspaceId = model.savedRoute?.workspaceId;
  const source = model.soup.sources?.find(
    (source) => source.workspaceId === workspaceId,
  );
  const sync = source && Soup.syncFor(model.soup, source);
  const awaitingAccess =
    saved?.definition.source === "search" &&
    saved.definition.query.type === "mail" &&
    model.sharedMailboxes === null;
  const loading = model.savedRoute?.personal
    ? Boolean(model.personalViewsRequest)
    : workspaceId && !source?.initial
      ? (!model.soup.sources && !Soup.initialUnavailable(model.soup)) ||
        (!!source &&
          (!sync ||
            !sameItemSource(sync.source, source) ||
            sync.status === "checking-access" ||
            sync.status === "syncing"))
      : (!index &&
          !Soup.initialUnavailable(model.soup) &&
          (!model.savedRoute?.workspaceId ||
            !model.soup.sources ||
            model.soup.sources.some(
              (source) =>
                source.initial &&
                source.workspaceId === model.savedRoute?.workspaceId,
            ))) ||
        (!model.savedRoute?.fileId &&
          (awaitingAccess || saved?.definition.source === "tasks"));
  return h.div
    .class("saved-view-status")
    .children([
      h.p
        .attr("role", "status")
        .children([
          loading ? "Loading saved view…" : "This saved view is unavailable.",
        ]),
      loading ? null : h.a.attr("href", searchPath).children(["Go to Search"]),
    ]);
};

const relationFilter = (
  model: Model,
  h: HtmlBuilder<Message>,
  nativeWorkspaces?: NativeListInputs["scope"]["workspaces"],
  fileScope?: ReturnType<typeof fileListSources>,
) => {
  const { page, search, tasks } = model;
  const scoped = search.filters.workspaceRelated;
  const selected = nativeWorkspaces
    ? tasks.filters.relatedTo
    : page === "files" && !showsSearchCollection(model)
      ? model.files.relatedTo
      : (scoped?.id ?? search.filters.relatedTo);
  return relationFilterControl(
    {
      model: relationPicker(model),
      index: Soup.snapshot(model.soup),
      failed: fileScope
        ? fileScope.unavailable.length > 0
        : Soup.initialUnavailable(model.soup),
      selected: selected ?? null,
      ...(combinedRelations(model) && {
        workspaces: fileScope
          ? fileScope.workspaces.map(({ id, name, initial, items }) => ({
              id,
              name,
              initial,
              index: items,
            }))
          : (nativeWorkspaces ??
            Search.relationWorkspaces(searchContext(model))),
        loadingChoices: fileScope
          ? fileScope.loading
          : search.choicePicker === "related" && !!search.choiceRequest,
        taskRelation: nativeWorkspaces ? tasks.filters.relationType : undefined,
        selectedWorkspaceId: fileScope
          ? model.files.relationSource?.workspaceId
          : nativeWorkspaces
            ? tasks.filters.relatedWorkspaceId
            : scoped?.workspaceId,
        privateFilter: {
          target: privateFilterKind(model),
          model: model.privateFilter,
          onPick: (id) =>
            Message.GotPrivateFilterMessage({
              message: RelationFilter.PrivateMessage.Picked({ id }),
            }),
        },
      }),
      toParentMessage: toRelationFilterMessage,
    },
    h,
  );
};

const privateFilterKind = (model: Model) =>
  showsSearchCollection(model) && mailResultsOnly(model.search.filters)
    ? "workspace"
    : "mail";

const privateFilterControl = (model: Model, h: HtmlBuilder<Message>) =>
  privateRelationFilterControl(
    model.privateFilter,
    privateFilterKind(model),
    (message) => Message.GotPrivateFilterMessage({ message }),
    h,
  );

const relatedSlot =
  (
    model: Model,
    h: HtmlBuilder<Message>,
    href?: (id: string) => string,
  ): ItemDetailInputs["related"] =>
  (id, collections) =>
    collections?.includes("file") && model.related?.id === id
      ? renderSection(h, {
          slotId: "related-items",
          view: relatedItemsView,
          model: model.related,
          viewInputs: { href },
          toParentMessage: toRelatedMessage,
        })
      : null;

const noEdges = [] as const;
const dependencySlot =
  (model: Model, h: HtmlBuilder<Message>, href?: (id: string) => string) =>
  (id: string) => {
    if (model.dependencies?.id !== id) return null;
    const source = sharedSource(model);
    const index = Soup.snapshot(model.soup, source);
    return renderSection(h, {
      slotId: "task-dependencies",
      view: dependencyView,
      model: model.dependencies,
      viewInputs: {
        tasks: selectedEditor(model)?.tasks.index?.tasks ?? [],
        href,
        edges: index ? (index.edges ?? noEdges) : null,
        failed: !source && Soup.initialUnavailable(model.soup),
      },
      toParentMessage: toDependenciesMessage,
    });
  };

const fallbackDependencySlot = (
  model: Model,
  h: HtmlBuilder<Message>,
  href?: (id: string) => string,
) => {
  const item = model.workspaceItem;
  if (
    !item?.detail ||
    !model.dependencies?.remote ||
    model.dependencies.id !== item.item.id
  )
    return null;
  return renderSection(h, {
    slotId: "fallback-task-dependencies",
    view: dependencyView,
    model: model.dependencies,
    viewInputs: {
      rows: item.detail.dependsOn,
      pending: Boolean(item.request),
      href: href ?? ((id) => workspaceItemPath(item.item.workspaceId, id)),
    },
    toParentMessage: toDependenciesMessage,
  });
};

const taskViewInputs = (model: Model) => ({
  owner: model.people.self,
  ownerEmail: model.account?.email ?? "",
  hiddenTaskFields: model.account?.hiddenTaskFields ?? {
    priority: false,
    dueOn: false,
  },
});

const detailWorkspaceLabel = (model: Model, source?: ItemSource) => {
  if (!source || !showWorkspaceName(model, source.workspaceId))
    return undefined;
  const catalog = Search.workspaceCatalogFor(searchContext(model));
  const entry = catalog.find(({ id }) => id === source.workspaceId);
  return entry ? workspaceSourceLabel(entry, catalog) : source.name;
};

const scopedTaskMessage = (source: ItemSource) => (message: Tasks.Message) =>
  workspaceMessage(source)(WorkspaceEditor.task(message));

const nativeTaskInputs = (
  model: Model,
  h: HtmlBuilder<Message>,
): NativeListInputs => {
  const scope = taskListWorkspaces(
    model.tasks,
    model.soup,
    model.search.activeWorkspaceIds,
    model.workspaceEditors,
  );
  const selection = model.taskSelection;
  const inputs = taskViewInputs(model);
  const source = selection
    ? sharedSource(model)
    : model.tasks.selectedId && !model.tasks.projectId
      ? model.soup.sources?.find((s) => s.initial)
      : undefined;
  const label = detailWorkspaceLabel(model, source);
  const scopedFeedback: Html[] = [];
  for (const { source, tasks } of Object.values(model.workspaceEditors)) {
    if (!tasks.error && !Object.keys(tasks.edits).length) continue;
    if (
      selection?.workspaceId === source.workspaceId &&
      model.embeddedDetail?.kind === "task"
    )
      continue;
    if (
      selection?.workspaceId !== source.workspaceId &&
      !scope.workspaces.some((w) => w.tasks === tasks)
    )
      continue;
    scopedFeedback.push(
      renderSection(h, {
        slotId: `tasks-feedback-${source.workspaceId}-${source.accessRevision}`,
        view: nativeTaskFeedback,
        model: tasks,
        toParentMessage: scopedTaskMessage(source),
      }),
    );
  }
  const list: NativeListInputs = {
    scope,
    ...(model.privateFilter.selection
      ? { privateMembers: new Set(model.privateFilter.members ?? []) }
      : {}),
    ...(label ? { workspaceLabel: label } : {}),
    scopedFeedback: () => scopedFeedback,
    results: (tasks, props) =>
      TaskBrowse.listView(
        tasks,
        { ...props, ...inputs, scope },
        h,
        (message, source) => {
          // The shell routes each row action to its workspace's reducer.
          viewDispatch(h)?.(
            source?.initial === false
              ? scopedTaskMessage(source)(message)
              : toTasksMessage(message),
          );
          return undefined;
        },
      ),
  };
  if (!selection) return list;
  const { workspaceId } = selection;
  const editor = model.workspaceEditors[workspaceId];
  if (source && editor && model.embeddedDetail?.kind === "task") {
    const slot = `tasks-detail-${workspaceId}-${source.accessRevision}`;
    const binding = {
      model: editor.tasks,
      toParentMessage: scopedTaskMessage(source),
    };
    const index = Soup.snapshot(model.soup, source);
    const href = (id: string) =>
      index?.items.some((row) => row.id === id && row.kind === "task")
        ? Tasks.currentListPath(model.tasks) +
          taskSelectionHash({ workspaceId, id })
        : workspaceItemPath(workspaceId, id);
    return {
      ...list,
      scopedSelection: selection,
      scopedBody: (chrome) =>
        renderSection(h, {
          ...binding,
          slotId: slot,
          view: taskDetailView,
          viewInputs: {
            ...inputs,
            ...chrome,
            related: relatedSlot(model, h, href),
            dependencies: dependencySlot(model, h, href),
          },
        }),
    };
  }
  const fallback = model.workspaceItem;
  return {
    ...list,
    scopedSelection: selection,
    scopedBody: (chrome) =>
      fallback && (!fallback.detail || fallback.detail.item.kind === "task")
        ? WorkspaceItem.pane(
            fallback,
            showWorkspaceName(model, workspaceId),
            toWorkspaceItemMessage,
            h,
            fallbackDependencySlot(model, h),
            undefined,
            chrome,
          )
        : itemDetail(
            {
              id: selection.id,
              kind: "task",
              toolbar: itemDetailToolbar(
                "task",
                { navigation: chrome.navigation?.() },
                h,
              ),
              body: {
                status: h.p
                  .attr("role", "status")
                  .children([
                    fallback ? "This task is unavailable." : "Loading task…",
                  ]),
              },
            },
            h,
          ),
  };
};

const embeddedDetailView = (
  model: Model,
  h: HtmlBuilder<Message>,
  chrome: DetailChrome,
  listHref?: string,
): Html => {
  const detail = model.embeddedDetail;
  const editor = selectedEditor(model);
  if (!detail || !editor) return null;
  const scope = sharedSource(model);
  const detailChrome = {
    ...chrome,
    workspaceLabel: detailWorkspaceLabel(model, scope),
  };
  const taskMessage = scope ? scopedTaskMessage(scope) : toTasksMessage;
  const fileMessage = scope
    ? (message: Files.Message) =>
        workspaceMessage(scope)(WorkspaceEditor.file(message))
    : toFilesMessage;
  const { id, kind, source } = detail;
  const href =
    source && listHref
      ? (targetId: string) =>
          searchSelectionHref(listHref)({
            workspaceId: source.workspaceId,
            id: targetId,
          })
      : scope
        ? (id: string) => workspaceItemPath(scope.workspaceId, id)
        : undefined;
  const related = relatedSlot(model, h, href);
  const slotId = `detail-${kind}-${source?.workspaceId ?? "initial"}-${source?.accessRevision ?? ""}`;
  switch (kind) {
    case "contact": {
      const scoped = scopedContact(model);
      return scoped
        ? PeopleDirectory.scopedDetail(
            model.people.directory,
            {
              person: scoped.person,
              isOwner: isOwner(model),
              ...detailChrome,
              related,
              scopeKey: slotId,
            },
            h,
            toPeopleMessage,
          )
        : null;
    }
    case "task":
      return renderSection(h, {
        slotId,
        view: taskDetailView,
        model: editor.tasks,
        viewInputs: {
          ...detailChrome,
          related,
          dependencies: dependencySlot(model, h, href),
          ...taskViewInputs(model),
        },
        toParentMessage: taskMessage,
      });
    case "file":
      return renderSection(h, {
        slotId,
        view: fileDetailView,
        model: editor.files,
        viewInputs: {
          selection: source
            ? FileSelection.Workspace({ workspaceId: source.workspaceId, id })
            : FileSelection.Personal({ id }),
          ...detailChrome,
          related,
        },
        toParentMessage: fileMessage,
      });
    case "project":
      return renderSection(h, {
        slotId,
        view: projectDetailView,
        model: editor.tasks,
        viewInputs: { id, ...detailChrome, related, href },
        toParentMessage: taskMessage,
      });
    case "tag":
    case "link":
      return tagLinkDetailPane(
        {
          id,
          kind,
          ...detailChrome,
          related,
          href,
          index: routeItems(model.soup, scope).index,
          failed: !scope && Soup.initialUnavailable(model.soup),
          toLinksMessage,
        },
        h,
      );
  }
};

const standaloneDetail = (model: Model, h: HtmlBuilder<Message>) => {
  if (model.embeddedDetail)
    return workspace(
      {
        className: "item-workspace",
        layout: "stacked",
        hasSelection: true,
        header: null,
        list: null,
        detail: embeddedDetailView(model, h, {
          navigation: () =>
            itemDetailNavigation(
              {
                href: model.collectionReturn ?? searchPath,
                label: model.collectionReturn
                  ? "Back to results"
                  : "Back to Search",
              },
              h,
            ),
        }),
      },
      h,
    );
  return model.scopedItem && model.workspaceItem
    ? WorkspaceItem.view(
        model.workspaceItem,
        model.collectionReturn,
        showWorkspaceName(model, model.workspaceItem.item.workspaceId),
        toWorkspaceItemMessage,
        h,
        fallbackDependencySlot(model, h),
        toLinksMessage,
      )
    : null;
};

const nativeFileDetail = (
  model: Model,
  { workspaceId, id }: WorkspaceItemRef,
  chrome: DetailChrome,
  h: HtmlBuilder<Message>,
) => {
  if (
    model.embeddedDetail?.kind === "file" &&
    model.embeddedDetail.source?.workspaceId === workspaceId &&
    model.embeddedDetail.id === id
  )
    return embeddedDetailView(model, h, chrome);
  const item = model.workspaceItem;
  if (item?.item.workspaceId !== workspaceId || item.item.id !== id)
    return itemDetail(
      {
        id,
        kind: "file",
        toolbar: itemDetailToolbar(
          "file",
          { navigation: chrome.navigation?.() },
          h,
        ),
        body: {
          status: h.p.attr("role", "status").children(["Loading file…"]),
        },
      },
      h,
    );
  return WorkspaceItem.pane(
    item.detail && item.detail.item.kind !== "file"
      ? WorkspaceItem.unavailable(item)
      : item,
    showWorkspaceName(model, item.item.workspaceId),
    toWorkspaceItemMessage,
    h,
    undefined,
    undefined,
    chrome,
  );
};

const workspaceHosts = (model: Model, h: HtmlBuilder<Message>) => {
  if (!model.account) return null;
  const clientsHost = ConnectedClients.host(h);
  const generation = model.notifications.generation;
  const tagCatalog = catalogFrom(Soup.snapshot(model.soup));
  return h.div.children([
    applyAttributes(clientsHost, [
      key(String(generation)),
      booleanAttribute("hidden", true),
      property("config", {
        visible:
          model.page === "settings" && model.settingsSection === "clients",
        allowBitwarden: isOwner(model),
        disabled: model.pending,
      }),
      listen("outcome", (outcome) =>
        Message.ConnectedClientsOutcome({ generation, outcome }),
      ),
    ]),
    TagSettingsHost.host(
      {
        accountId: model.account.id,
        visible: model.page === "settings" && model.settingsSection === "tags",
        readable: mayUseInitialFallback(model),
        catalog: tagCatalog,
        needsFallback:
          Soup.initialUnavailable(model.soup) || tagCatalog?.tags === null,
      },
      generation,
      Message.SessionDenied,
      h,
    ),
    WorkspaceOverviewHost.host(
      {
        accountId: model.account.id,
        visible:
          model.page === "settings" &&
          model.workspaceSettingsRoute?.kind === "overview",
        revision: model.workspaceOverviewRevision,
      },
      generation,
      (count) =>
        Message.WorkspaceInvitationCountChanged({
          generation,
          count,
        }),
      Message.SessionDenied,
      h,
    ),
    WorkspaceSettingsHost.host(
      {
        accountId: model.account.id,
        workspaceId:
          model.page === "settings" &&
          model.workspaceSettingsRoute?.kind === "detail"
            ? model.workspaceSettingsRoute.id
            : null,
        revision: model.workspaceDetailRevision,
        canInviteAccounts: canAccessSettings("invitations", isOwner(model)),
        initialNames: model.workspaceNames,
      },
      generation,
      (event) => Message.WorkspaceDetailEvent({ generation, event }),
      h,
    ),
  ]);
};

const sessionView = (model: Model, h: EffectHtml.H<Message>) => {
  if (model.sessionCheck === "checking")
    return h.main
      .class("session-check-loading")
      .children(spinner("Checking your session…", h));
  if (model.sessionCheck === "failed")
    return h.main
      .class("standalone")
      .children(
        h.h1(appName),
        h.p
          .attr("role", "alert")
          .children(
            model.page === "calendar"
              ? "Reconnect to verify your session and open Calendar."
              : "Could not check your session.",
          ),
        h.button
          .attr("type", "button")
          .on("click", Message.RetriedSessionCheck())
          .children("Retry"),
      );
  return h.main
    .class("standalone")
    .children(
      h.h1(appName),
      model.signInNotice &&
        h.p.attr("role", "status").children(model.signInNotice),
      signInForm(h, model, Message.SubmittedSignIn()),
    );
};

const view = (
  model: Model,
  h: EffectHtml.H<Message>,
  send: (message: Message) => void,
) => {
  const { generation } = model.notifications;
  const { account } = model;
  withViewDispatch(h, send);
  const body = () => {
    if (model.calendar.offlineAccount && model.page === "calendar")
      return h.div.class("app-shell offline-calendar-shell").children(
        h.main
          .class("page")
          .attr("aria-label", "Calendar")
          .children(
            CalendarView.view(
              model.calendar,
              { screenSwitcher: () => null },
              h,
              toCalendarMessage,
            ),
          ),
      );
    if (!account) return sessionView(model, h);
    if (model.page === "components") return ComponentGallery(h, { props: {} });
    return h.div.class("app-shell").children(
      AppNavigation.navigationView(
        pageHeading(model).page,
        Inbox.visibleUnreadCount(model.inbox),
        isOwner(model),
        canReadMail(model),
        model.navigation,
        model.backgroundRefresh.loading,
        {
          dialogId: model.creationDialog.id,
          onClick: Message.OpenedCreationMenu(),
        },
        toNavigationMessage,
        h,
        {
          email: account.email,
          name: model.people.self?.name ?? "",
          photo: model.people.self?.photo ?? null,
          invitationLabel: model.workspaceInvitationCount
            ? `${model.workspaceInvitationCount} workspace invitation${model.workspaceInvitationCount === 1 ? "" : "s"}`
            : undefined,
          workspaces: Soup.selectableSources(model.soup).map(
            ({ workspaceId, name, initial, writable }) => ({
              id: workspaceId,
              name: name ?? (initial ? "Personal" : workspaceId),
              initial,
              ...(writable === undefined ? {} : { writable }),
            }),
          ),
          activeIds: activeSources(model).map(({ workspaceId }) => workspaceId),
          toggle: (id) => Message.ToggledWorkspace({ id }),
          signOut: Message.ClickedSignOut(),
          signOutDisabled: signOutDisabled(model),
        },
      ),
      ...workspaceView(model, h),
    );
  };
  return h.div.children(
    body(),
    h.div.class("notification-anchor").children(
      ToastStack(h, {
        props: {
          config: {
            id: `notifications-${generation}`,
            entries: Notifications.toastEntries(model.notifications),
            limit: defaultToastLimit,
          },
        },
        onEmit: {
          Dismissed: ({ id }) =>
            toNotificationMessage(
              Notifications.Message.Dismissed({ generation, id }),
            ),
          Activated: ({ id }) =>
            toNotificationMessage(
              Notifications.Message.Activated({ generation, id }),
            ),
        },
      }),
    ),
    workspaceHosts(model, h),
    model.account &&
      AlertDialog(h, {
        props: {
          config: {
            id: reloadDialogId,
            open: model.reloadDialogOpen,
            title: "Reload app?",
            description: "Reloading will discard unsaved changes.",
            confirmLabel: "Reload and discard changes",
            pendingLabel: "Reloading…",
            pending: false,
            disabled: false,
            error: null,
          },
        },
        onEmit: {
          Dismissed: () => Message.DismissedReloadDialog(),
          Confirmed: () => Message.ConfirmedReload(),
          Closed: () => undefined,
        },
      }),
  );
};

const themeFor = (model: Model) =>
  model.account
    ? AccountSettings.displayedTheme(model.account.theme, model.appearance)
    : "system";

const selectRelated: Update.Step<Model, Message> = (model) => {
  const id =
    model.embeddedDetail?.kind === "project"
      ? model.embeddedDetail.id
      : undefined;
  const source =
    model.embeddedDetail?.source ??
    model.soup.sources?.find(({ initial }) => initial);
  if (
    !model.account ||
    !id ||
    (source
      ? source.writable === false ||
        !model.soup.sources?.some((current) =>
          sameItemSource(source, current),
        ) ||
        !Soup.readable(model.soup, source)
      : model.soup.sources !== null)
  )
    return { model: model.related ? { ...model, related: null } : model };
  if (
    id === model.related?.id &&
    model.account.id === model.related.accountId &&
    (source
      ? sameItemSource(model.related.source, source)
      : !model.related.source)
  )
    return { model };
  const related = Related.init(model.account.id, id, source);
  const index = Soup.snapshot(model.soup, source);
  const next = {
    ...model,
    related: index ? Related.receiveItemIndex(related, index) : related,
  };
  return !index && (source || Soup.initialUnavailable(model.soup))
    ? foldRelated(next, Related.Message.Refresh())
    : { model: next };
};

const selectDependencies: Update.Step<Model, Message> = (model) => {
  const fallback =
    !model.embeddedDetail && model.workspaceItem?.detail?.item.kind === "task"
      ? model.workspaceItem
      : null;
  const source = fallback?.source ?? sharedSource(model);
  const id =
    fallback?.item.id ??
    (model.embeddedDetail?.kind === "task"
      ? model.embeddedDetail.id
      : model.taskRoute?.id);
  if (
    !model.account ||
    !id ||
    (!fallback &&
      !selectedEditor(model)?.tasks.index?.tasks.some(
        (task) => task.id === id,
      )) ||
    (source &&
      !model.soup.sources?.some((current) =>
        sameItemSource(source, current),
      )) ||
    (source && !Soup.readable(model.soup, source))
  )
    return {
      model: model.dependencies ? { ...model, dependencies: null } : model,
    };
  const canEdit = fallback
    ? Boolean(source && source.writable !== false && fallback.detail?.canEdit)
    : source?.writable !== false;
  const remote = Boolean(fallback);
  const current = model.dependencies;
  if (
    id === current?.id &&
    model.account.id === current.accountId &&
    current.canEdit === canEdit &&
    current.remote === remote &&
    (source ? sameItemSource(current.source, source) : !current.source)
  )
    return { model };
  return {
    model: {
      ...model,
      dependencies: Dependencies.init(model.account.id, id, source, {
        canEdit,
        remote,
      }),
    },
  };
};

// Keep the property editors and row action menus scoped to the same live
// query as the rendered list, even when a link is removed in another tab.
const selectMembers: Update.Step<Model, Message> = (model) => {
  const index = Soup.snapshot(model.soup);
  if (model.page === "files" && !showsSearchCollection(model)) {
    const files = reconcileFileFilters(
      model.files,
      fileListSources(model),
      !!model.savedRoute,
    );
    if (files !== model.files) return { model: { ...model, files } };
  } else if (model.page === "tasks") {
    const { filters, relationMembers: previous } = model.tasks;
    const members =
      filters.relationType || filters.relatedWorkspaceId
        ? null
        : taskRelationMembers(index, filters.relatedTo, previous);
    const edges = index ? (index.edges ?? noEdges) : null;
    if (members !== previous || edges !== model.tasks.dependencyEdges)
      return foldTasks(
        model,
        Tasks.Message.UpdatedRelationMembers({ members, edges }),
      );
  }
  return { model };
};

// The sidebar, project links, chat and task creation all use the same
// collection. Recheck HTTP only when that collection is unavailable.
const selectProjects =
  (previous: Model, message: Message): Update.Step<Model, Message> =>
  (model) => {
    if (
      !needsProjects(model) ||
      !model.account ||
      !mayUseInitialFallback(model)
    )
      return { model };
    const refresh =
      (message._tag === "ItemViewsRefreshRequested" &&
        (!message.source || message.source === "projects")) ||
      (previous.tasks.projects.save !== null && !model.tasks.projects.save);
    const changed =
      !needsProjects(previous) ||
      Soup.snapshot(previous.soup) !== Soup.snapshot(model.soup) ||
      Soup.initialUnavailable(previous.soup) !==
        Soup.initialUnavailable(model.soup) ||
      detailProjectId(previous) !== detailProjectId(model);
    if (!changed && !refresh) return { model };
    const update = Projects.projectSource(
      Soup.snapshot(model.soup),
      Soup.initialUnavailable(model.soup),
      detailProjectId(model),
    );
    if (!update || (!changed && update._tag !== "Load")) return { model };
    return foldTasks(model, Tasks.toProjectMessage(update));
  };

const selectContactDirectory =
  (previous: Model): Update.Step<Model, Message> =>
  (model) => {
    if (
      !model.account ||
      (model.page !== "contacts" && model.people.directory.source === "pending")
    )
      return { model };
    if (
      (model.page !== "contacts" || previous.page === "contacts") &&
      previous.account === model.account &&
      Soup.snapshot(previous.soup) === Soup.snapshot(model.soup) &&
      Soup.initialSource(previous.soup) === Soup.initialSource(model.soup) &&
      previous.soup.sources === model.soup.sources &&
      mayUseInitialFallback(previous) === mayUseInitialFallback(model) &&
      Soup.initialUnavailable(previous.soup) ===
        Soup.initialUnavailable(model.soup)
    )
      return { model };
    return foldPeople(
      model,
      People.Message.ReceivedDirectorySource({
        source: contactDirectorySource(model.soup),
      }),
    );
  };

const bindPrivateFilter =
  (
    result: Update.Return<
      RelationFilter.PrivateModel,
      RelationFilter.PrivateMessage
    >,
  ): Update.Step<Model, Message> =>
  (model) => ({
    model: { ...model, privateFilter: result.model },
    commands: Command.mapMessages(result.commands ?? [], (message) =>
      Message.GotPrivateFilterMessage({ message }),
    ),
  });

const selectPrivateFilter =
  (previous: Model, message: Message): Update.Step<Model, Message> =>
  (model) => {
    if (!model.account) return { model };
    const searching = showsSearchCollection(model);
    const supported =
      searching || model.page === "tasks" || model.page === "files";
    const source =
      supported &&
      navigator.onLine !== false &&
      canReadMail(model) &&
      Soup.initialSelected(model.soup, model.search.activeWorkspaceIds)
        ? model.soup.sources?.find(({ initial }) => initial)
        : undefined;
    const scope =
      searching && combinedRelations(model)
        ? model.search.filters.workspaceIds
        : undefined;
    const access =
      source &&
      (!scope?.length || scope.includes(source.workspaceId)) &&
      Soup.readable(model.soup, source) &&
      (!model.search.viewWorkspaceId ||
        model.search.viewWorkspaceId === source.workspaceId ||
        !searching)
        ? source
        : null;
    const kind = privateFilterKind(model);
    const invalidated =
      message._tag === "PrivateMailRelationsRefreshed" ||
      message._tag === "RecheckedMailSearch" ||
      message._tag === "ItemViewsRefreshRequested" ||
      Soup.snapshot(previous.soup) !== Soup.snapshot(model.soup) ||
      previous.sharedMailboxes !== model.sharedMailboxes;
    const changedDirection = privateFilterKind(previous) !== kind;
    const lostFileAccess =
      model.page === "files" &&
      !searching &&
      !!model.privateFilter.access &&
      (!canReadMail(model) ||
        !Soup.initialSelected(model.soup, model.search.activeWorkspaceIds) ||
        !RelationFilter.samePrivateAccess(
          model.privateFilter.access,
          Soup.initialSource(model.soup) ?? null,
        ));
    const filter =
      (changedDirection && combinedRelations(model)) || lostFileAccess
        ? RelationFilter.clearPrivateSelection(model.privateFilter)
        : model.privateFilter;
    const refresh =
      !RelationFilter.samePrivateAccess(filter.access, access) ||
      changedDirection ||
      (invalidated && (filter.selection || filter.picker.dialog.isOpen));
    const picker = filter.picker;
    const queryChanged =
      combinedRelations(model) &&
      picker.dialog.isOpen &&
      (!previous.privateFilter.picker.dialog.isOpen ||
        previous.privateFilter.picker.query !== picker.query);
    const next = refresh
      ? bindPrivateFilter(
          RelationFilter.refreshPrivate(filter, model.account.id, access, kind),
        )(model)
      : queryChanged
        ? bindPrivateFilter(
            RelationFilter.requestChoices(filter, model.account.id, kind),
          )(model)
        : { model };
    if (!searching) return next;
    const { selection } = next.model.privateFilter;
    const relation = model.search.privateRelation;
    if (!selection && !relation) return next;
    if (
      selection &&
      relation &&
      sameItemReference(selection.reference, relation.reference) &&
      RelationFilter.samePrivateAccess(relation.access, access) &&
      !refresh
    )
      return next;
    return Update.combine(next.model, [
      (model) => ({ model, commands: next.commands }),
      (model) => {
        const replace = combinedRelations(model) && !!selection;
        const selected = Search.Message.SelectedPrivateRelation({
          relation: selection
            ? { reference: selection.reference, access }
            : null,
          ...(replace && { replace }),
        });
        // Replacing a workspace target must also remove it from the URL.
        return replace &&
          (model.search.filters.relatedTo ||
            model.search.filters.workspaceRelated)
          ? update(model, toSearchMessage(selected))
          : foldSearch(model, selected);
      },
    ]);
  };

const selectRelationChoices: Update.Step<Model, Message> = (model) => {
  if (!combinedRelations(model) || !showsSearchCollection(model))
    return { model };
  const { search } = model;
  const { dialog, query } = model.privateFilter.picker;
  const open =
    dialog.isOpen &&
    search.filters.workspaceIds !== undefined &&
    !mailResultsOnly(search.filters);
  if (open !== (search.choicePicker === "related"))
    return foldSearch(
      model,
      Search.Message.ChangedChoicePicker({ picker: "related", open }),
    );
  return open && query !== search.choiceQuery
    ? foldSearch(model, Search.Message.QueriedChoicePicker({ query }))
    : { model };
};

const validateFileSelection =
  (previous: Model): Update.Step<Model, Message> =>
  (model) => {
    if (!model.fileSelection || !model.soup.sources) return { model };
    const { workspaceId } = model.fileSelection;
    const source = model.soup.sources.find(
      (row) => row.workspaceId === workspaceId,
    );
    const old = previous.soup.sources?.find(
      (row) => row.workspaceId === workspaceId,
    );
    if (
      source &&
      !source.initial &&
      (!old || sameItemSource(old, source)) &&
      Soup.syncFor(model.soup, source)?.status !== "access-lost" &&
      includesWorkspace(model.search.activeWorkspaceIds, workspaceId)
    )
      return { model };
    history.replaceState(
      history.state,
      "",
      window.location.pathname + window.location.search,
    );
    return {
      model: { ...model, fileSelection: null, workspaceItem: null },
      commands: [
        Command.mapMessage(
          Files.FocusList(model.fileSelection),
          toFilesMessage,
        ),
      ],
    };
  };

const mailSearchFailed = (model: Model) =>
  !!(model.search.serverResponse?.mailUnavailable || model.search.failed) &&
  showsSearchCollection(model) &&
  Search.mailResultsUnavailable(searchContext(model));

const selectMailSearchFeedback =
  (previous: Model): Update.Step<Model, Message> =>
  (model) => {
    const failed = mailSearchFailed(model);
    if (failed === mailSearchFailed(previous)) return { model };
    const key = "search-mail";
    return applyNotification(
      model,
      failed
        ? {
            _tag: "Notify",
            notification: {
              key,
              variant: "Error",
              title: "Mail results are unavailable.",
              action: Notifications.Action.RetryMailSearch(),
            },
          }
        : { _tag: "DismissNotification", key },
    );
  };

const backgroundFailures = (model: Model) => ({
  workspace: model.soup.refreshFailed,
  search: showsSearchCollection(model) && model.search.backgroundFailed,
  mail: model.page === "mail" && !!model.inbox.listError?.background,
});

const retryBackgroundRefresh = (model: Model): Update.Return<Model, Message> => {
  const accountId = model.account?.id;
  if (!accountId || model.pending) return { model };
  const { workspace, search, mail } = backgroundFailures(model);
  return Update.combine(model, [
    (current) =>
      workspace
        ? {
            model: {
              ...current,
              soup: { ...current.soup, refreshFailed: false },
            },
            commands: [RetryWorkspaceRefresh({ accountId })],
          }
        : { model: current },
    (current) =>
      search
        ? foldSearch(current, Search.Message.RefreshedResults())
        : { model: current },
    (current) =>
      mail
        ? foldInbox(current, Inbox.Message.RetriedList())
        : { model: current },
  ]);
};

const selectBackgroundFeedback = (previous: Model, model: Model): Model => {
  const before = Object.values(backgroundFailures(previous));
  const after = Object.values(backgroundFailures(model));
  const key = "background-refresh";
  if (!after.some(Boolean)) {
    const notifications = Notifications.dismiss(model.notifications, key);
    return notifications === model.notifications
      ? model
      : { ...model, notifications };
  }
  if (
    !after.some((failed, index) => failed && !before[index]) ||
    model.notifications.entries.some((entry) => entry.notification.key === key)
  )
    return model;
  return {
    ...model,
    notifications: Notifications.show(model.notifications, {
      key,
      variant: "Error",
      title: "Could not refresh some results.",
      action: Notifications.Action.RetryBackgroundRefresh(),
    }),
  };
};

const updateWithTheme = (model: Model, message: Message) => {
  const result = Update.combine(model, [
    (current) => update(current, message),
    ...(message._tag === "GotItemReplicaMessage"
      ? [pruneWorkspaceEditors, reconcileWorkspaceViews(model)]
      : []),
    validateFileSelection(model),
    selectTaskEditors,
    selectEmbeddedDetail,
    selectProjects(model, message),
    selectContactDirectory(model),
    selectRelated,
    selectPrivateFilter(model, message),
    selectRelationChoices,
    selectDependencies,
    selectMembers,
    selectMailSearchFeedback(model),
  ]);
  const next = selectBackgroundFeedback(model, result.model);
  const active =
    !!next.account &&
    !next.pending &&
    (next.soup.refreshing ||
      (next.search.request !== null && next.search.backgroundRequest) ||
      next.inbox.listRequest?.background === true);
  const changedSession =
    next.notifications.generation !== model.notifications.generation;
  const backgroundRefresh = BackgroundRefresh.reconcile(
    changedSession ? model.backgroundRefresh : next.backgroundRefresh,
    active,
    changedSession,
  );
  const theme = themeFor(next);
  // Apply the preference before rendering the next workspace frame.
  if (theme !== themeFor(model)) AccountSettings.applyDocumentTheme(theme);
  const dirty = hasUnsavedEditor(next);
  const wasDirty = hasUnsavedEditor(model);
  if (!dirty) dirtyEntry = undefined;
  else if (dirtyEntry?.href !== window.location.href)
    dirtyEntry = editorEntry();
  const unsaved = dirty || hasUnsavedNames(next);
  if (unsaved !== (wasDirty || hasUnsavedNames(model))) {
    if (unsaved) window.addEventListener("beforeunload", warnBeforeReload);
    else window.removeEventListener("beforeunload", warnBeforeReload);
  }
  return backgroundRefresh === next.backgroundRefresh
    ? { ...result, model: next }
    : { ...result, model: { ...next, backgroundRefresh } };
};

const browserNavigation = UI.Subscription.direct<null, Message>(
  "BrowserNavigation",
  undefined,
  null,
  (_, { emit }) => {
    const changed = () =>
      emit(Message.ChangedUrl({ href: window.location.href }));
    const pop = (event: PopStateEvent) => {
      if (!guardEditorHistory(event)) changed();
    };
    const click = (event: MouseEvent) => {
      const href = requestedHref(event);
      if (href)
        emit(Message.RequestedUrl({ href }), () => event.preventDefault());
    };
    window.addEventListener(locationChanged, changed);
    window.addEventListener("popstate", pop);
    // Page history can restore this document and its JavaScript heap.
    window.addEventListener("pagehide", forgetVaultKey);
    document.addEventListener("click", click);
    return () => {
      window.removeEventListener(locationChanged, changed);
      window.removeEventListener("popstate", pop);
      window.removeEventListener("pagehide", forgetVaultKey);
      window.removeEventListener("beforeunload", warnBeforeReload);
      document.removeEventListener("click", click);
    };
  },
);

const routeCommands = (result: Update.Return<Model, Message>) =>
  (result.commands ?? []).map(({ name, effect }) =>
    UI.Command.make(name, {}, () => effect).make(),
  );

const runApp = (container: HTMLElement) => {
  let send: (message: Message) => void = () => {};
  const App = EffectHtml.component({
    name: "Orumai",
    model: Model,
    message: Message,
  }).make({
    init: ($) => {
      const result = init(initialUrl);
      return $.set(result.model).run(...routeCommands(result));
    },
    update: ($, message) => {
      const result = updateWithTheme($.model, message);
      return $.set(result.model).run(...routeCommands(result));
    },
    subscriptions: ({ model }) => [
      browserNavigation,
      UI.Subscription.make(
        "NavigationLayout",
        AppNavigation.watchNavigationLayout().pipe(
          Stream.map(toNavigationMessage),
        ),
      ),
      ...subscriptions.map((subscription) => subscription(model)),
    ],
    head: ({ model }) => [UI.Head.title(appTitle(model))],
    view: (h, model) => view(model, h, (message) => send(message)),
  });
  BrowserHost.mountEffect(App, {}, container).pipe(
    Effect.tap((root) =>
      Effect.sync(() => {
        send = root.send;
      }),
    ),
    Layer.effectDiscard,
    Layer.launch,
    Effect.runFork,
  );
};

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

if (PasswordRecovery.isRecoveryPage(initialUrl.pathname)) {
  PasswordRecovery.run(initialUrl.pathname);
} else if (workspaceRouteFor(initialUrl.pathname, initialUrl.hash.slice(1))) {
  ConnectedClients.register();
  TagSettingsHost.register();
  WorkspaceOverviewHost.register();
  WorkspaceSettingsHost.register();
  if (window.isSecureContext && "serviceWorker" in navigator)
    void registerServiceWorker().catch(() => {
      /* Settings exposes registration failures. */
    });

  const container = document.getElementById("root");
  if (container) runApp(container);
} else {
  showPageNotFound();
}
