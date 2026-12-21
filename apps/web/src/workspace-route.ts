import { vaultPath, workspacePath } from "@orumai/core";
import { Option, Schema, Struct } from "effect";
import {
  CollectionLocation,
  collectionLocationFor,
  fileSelectionFor,
  SearchSelection,
  searchSelectionFor,
  taskSelectionFor,
} from "./collection-location.ts";
import { CalendarRoute, calendarRouteFor } from "./calendar-contract.ts";
import { ChatSelection } from "./chat-contract.ts";
import { chatRouteFor } from "./chat-route.ts";
import {
  decisionsPath,
  DecisionsRoute,
  decisionsRouteFor,
} from "./decisions-route.ts";
import { FileRoute } from "./files-contract.ts";
import { fileRouteFor } from "./files-route.ts";
import { MailRoute, mailRouteFor } from "./inbox-contract.ts";
import { mailboxFromSearch } from "./mailbox-client.ts";
import type { ItemSource } from "./item-sync-contract.ts";
import { ItemId, tagsPage } from "./items-contract.ts";
import { LinksRoute } from "./links-route.ts";
import {
  personalViewsPath,
  savedViewsPath,
  workspaceViewsPath,
} from "./saved-views-contract.ts";
import { ContactsRoute, contactsRouteFor } from "./people-contract.ts";
import { WorkspaceItemRef } from "./search-contract.ts";
import { SearchRoute } from "./search-route.ts";
import {
  SettingsSection,
  settingsSectionFor,
  settingsUserFor,
  WorkspaceSettingsRoute,
  workspaceSettingsRouteFor,
} from "./settings-route.ts";
import { taskListPath, TaskRoute, taskRouteFor } from "./tasks-route.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const Page = Schema.Literals([
  "search",
  "decisions",
  "links",
  "mail",
  "chat",
  "calendar",
  "tasks",
  "files",
  "vault",
  "contacts",
  "settings",
  "components",
]);
export type Page = typeof Page.Type;

export const WorkspaceRoute = Schema.Struct({
  page: Page,
  decisionsRoute: Schema.NullOr(DecisionsRoute),
  collectionLocation: Schema.NullOr(CollectionLocation),
  collectionReturn: Schema.NullOr(Schema.String),
  itemRoute: Schema.NullOr(
    Schema.Struct({ kind: Schema.Literals(["tag", "link"]), id: ItemId }),
  ),
  savedRoute: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      fileId: Schema.NullOr(ItemId),
      personal: Schema.optionalKey(Schema.Literal(true)),
      workspaceId: Schema.optionalKey(WorkspaceId),
    }),
  ),
  scopedItem: Schema.NullOr(WorkspaceItemRef),
  searchSelection: Schema.NullOr(SearchSelection),
  taskSelection: Schema.NullOr(WorkspaceItemRef),
  fileSelection: Schema.NullOr(WorkspaceItemRef),
  settingsSection: Schema.NullOr(SettingsSection),
  workspaceSettingsRoute: Schema.NullOr(WorkspaceSettingsRoute),
  settingsUserId: Schema.NullOr(Schema.String),
  mailRoute: Schema.NullOr(MailRoute),
  chatRoute: Schema.NullOr(Schema.Struct({ id: ChatSelection })),
  calendarRoute: Schema.NullOr(CalendarRoute),
  taskRoute: Schema.NullOr(TaskRoute),
  fileRoute: Schema.NullOr(FileRoute),
  peopleRoute: Schema.NullOr(ContactsRoute),
});
type WorkspaceRoute = typeof WorkspaceRoute.Type;

const componentsPath = `${workspacePath}/components`;

export const searchRoute: WorkspaceRoute = {
  page: "search",
  decisionsRoute: null,
  collectionLocation: null,
  collectionReturn: null,
  itemRoute: null,
  savedRoute: null,
  scopedItem: null,
  searchSelection: null,
  taskSelection: null,
  fileSelection: null,
  settingsSection: null,
  workspaceSettingsRoute: null,
  settingsUserId: null,
  mailRoute: null,
  chatRoute: null,
  calendarRoute: null,
  taskRoute: null,
  fileRoute: null,
  peopleRoute: null,
};

export const workspaceRouteFor = (
  pathname: string,
  fragment?: string,
  search = "",
): WorkspaceRoute | null => {
  if (pathname.replace(/\/$/u, "") === decisionsPath) {
    const decisionsRoute = decisionsRouteFor(search, fragment);
    return decisionsRoute
      ? { ...searchRoute, page: "decisions", decisionsRoute }
      : null;
  }
  const route = baseRouteFor(pathname, fragment);
  if (!route) return null;
  const mailboxId = route.mailRoute && mailboxFromSearch(search);
  if (mailboxId !== null && route.mailRoute)
    return { ...route, mailRoute: { ...route.mailRoute, mailboxId } };
  if (!["search", "tasks", "files", "links"].includes(route.page)) return route;
  const list = { ...route, collectionLocation: collectionLocationFor(search) };
  if (
    !fragment ||
    route.scopedItem ||
    route.itemRoute ||
    route.savedRoute?.fileId
  )
    return list;
  // A scoped task stays on its native list. Direct task and project paths
  // already identify their own detail, and explicit collections use #item.
  const { taskRoute } = list;
  if (list.fileRoute?.id === null && list.fileRoute.category !== "all")
    return { ...list, fileSelection: fileSelectionFor(fragment) };
  if (
    taskRoute?.id === null &&
    !list.collectionLocation &&
    (taskRoute.viewId ||
      (taskRoute.list &&
        pathname.replace(/\/$/u, "") === taskListPath(taskRoute.list)))
  )
    return { ...list, taskSelection: taskSelectionFor(fragment) };
  const searchSelection = searchSelectionFor(fragment);
  if (!searchSelection) return list;
  if (
    list.page !== "search" &&
    ("mailboxId" in searchSelection || !searchCollectionFor(list, null))
  )
    return list;
  return { ...list, searchSelection };
};

const baseRouteFor = (
  pathname: string,
  fragment?: string,
): WorkspaceRoute | null => {
  const mailRoute = mailRouteFor(pathname, fragment);
  if (mailRoute) return { ...searchRoute, page: "mail", mailRoute };
  const chatRoute = chatRouteFor(pathname);
  if (chatRoute) return { ...searchRoute, page: "chat", chatRoute };
  const calendarRoute = calendarRouteFor(pathname);
  if (calendarRoute) return { ...searchRoute, page: "calendar", calendarRoute };
  const taskRoute = taskRouteFor(pathname);
  if (taskRoute) return { ...searchRoute, page: "tasks", taskRoute };
  const fileRoute = fileRouteFor(pathname);
  if (fileRoute) return { ...searchRoute, page: "files", fileRoute };
  const peopleRoute = contactsRouteFor(pathname);
  if (peopleRoute) return { ...searchRoute, page: "contacts", peopleRoute };
  const settingsSection = settingsSectionFor(pathname);
  if (settingsSection)
    return {
      ...searchRoute,
      page: "settings",
      settingsSection,
      workspaceSettingsRoute: workspaceSettingsRouteFor(pathname),
      settingsUserId: settingsUserFor(pathname),
    };
  const path = pathname.replace(/\/$/u, "");
  const scopedPrefix = `${workspacePath}/workspace-items/`;
  if (path.startsWith(scopedPrefix)) {
    const [workspaceId, id, extra] = path.slice(scopedPrefix.length).split("/");
    const scopedItem = { workspaceId, id };
    return extra === undefined && Schema.is(WorkspaceItemRef)(scopedItem)
      ? { ...searchRoute, scopedItem }
      : null;
  }
  const link = LinksRoute.parse(path);
  if (Option.isSome(link))
    return {
      ...searchRoute,
      page: "links",
      itemRoute:
        link.value._tag === "Detail"
          ? { kind: "link", id: link.value.params.id }
          : null,
    };
  if (path.startsWith(`${tagsPage}/`)) {
    const id = path.slice(tagsPage.length + 1);
    return Schema.is(ItemId)(id)
      ? { ...searchRoute, itemRoute: { id, kind: "tag" } }
      : null;
  }
  if (path.startsWith(`${workspaceViewsPath}/`)) {
    const [workspaceId, id, fileId, ...extra] = path
      .slice(workspaceViewsPath.length + 1)
      .split("/");
    if (
      !Schema.is(WorkspaceId)(workspaceId) ||
      !Schema.is(ItemId)(id) ||
      (fileId !== undefined && !Schema.is(ItemId)(fileId)) ||
      extra.length
    )
      return null;
    return {
      ...searchRoute,
      savedRoute: { workspaceId, id, fileId: fileId ?? null },
    };
  }
  const personal = path.startsWith(`${personalViewsPath}/`);
  const viewsPath = personal ? personalViewsPath : savedViewsPath;
  if (path.startsWith(`${viewsPath}/`)) {
    const [id, fileId, ...extra] = path.slice(viewsPath.length + 1).split("/");
    const isId = Schema.is(ItemId);
    if (
      !isId(id) ||
      (fileId !== undefined && (personal || !isId(fileId))) ||
      extra.length
    )
      return null;
    // The synced definition determines which collection the route will open.
    return {
      ...searchRoute,
      savedRoute: {
        id,
        fileId: fileId ?? null,
        ...(personal ? { personal: true as const } : {}),
      },
    };
  }
  if (Option.isSome(SearchRoute.parse(path))) return searchRoute;
  if (path === vaultPath) return { ...searchRoute, page: "vault" };
  if (path === componentsPath) return { ...searchRoute, page: "components" };
  return null;
};

export const sameWorkspaceRoute = Schema.toEquivalence(WorkspaceRoute);
export const sameSearchList = Schema.toEquivalence(
  WorkspaceRoute.mapFields(Struct.omit(["searchSelection"])),
);
export const sameTaskList = Schema.toEquivalence(
  WorkspaceRoute.mapFields(Struct.omit(["taskSelection"])),
);
export const sameFileList = Schema.toEquivalence(
  WorkspaceRoute.mapFields(Struct.omit(["fileSelection"])),
);

// Native contact URLs identify an account directory record. Only explicit
// workspace references can select the same ID from a Search collection.
export const workspaceDetailSelection = ({
  scopedItem,
  taskSelection,
  fileSelection,
  searchSelection,
}: Pick<WorkspaceRoute, "scopedItem" | "taskSelection" | "searchSelection"> &
  Partial<Pick<WorkspaceRoute, "fileSelection">>) =>
  scopedItem ?? taskSelection ?? fileSelection ?? searchSelection;

export const searchCollectionFor = (
  route: WorkspaceRoute,
  sources: readonly ItemSource[] | null,
  activeWorkspaceIds: readonly string[] | null = null,
) => {
  if (route.savedRoute || route.scopedItem || route.itemRoute) return null;
  // Workspace project links carry an explicit query. My tasks and All tasks
  // keep their own filters and detail pane regardless of workspace membership.
  if (route.page === "tasks")
    return route.taskRoute?.list && route.collectionLocation ? "tasks" : null;
  // On reload, wait for the restored scope instead of briefly showing
  // personal files and links before the workspace inventory arrives.
  if (
    !route.collectionLocation &&
    !(sources === null && activeWorkspaceIds) &&
    !sources?.some(({ initial }) => !initial)
  )
    return null;
  if (
    route.page === "files" &&
    route.fileRoute?.category === "all" &&
    !route.fileRoute.id
  )
    return "files";
  return route.page === "links" ? "links" : null;
};
