import { vaultPath, workspacePath } from "@orumai/core";
import { Schema } from "effect";
import {
  CollectionLocation,
  collectionLocationFor,
} from "./collection-location.ts";
import { CalendarRoute, calendarRouteFor } from "./calendar-contract.ts";
import { ChatSelection, chatRouteFor } from "./chat-contract.ts";
import { FileRoute, fileRouteFor } from "./files-contract.ts";
import { HomeSelection, homeSelectionFor } from "./home-contract.ts";
import { MailRoute, mailRouteFor } from "./inbox-contract.ts";
import { ItemId, linksPage, tagsPage } from "./items-contract.ts";
import {
  personalViewsPath,
  savedViewsPath,
  workspaceViewsPath,
} from "./saved-views-contract.ts";
import { ContactsRoute, contactsRouteFor } from "./people-contract.ts";
import { searchPath, WorkspaceItemRef } from "./search-contract.ts";
import {
  SettingsSection,
  settingsSectionFor,
  settingsWorkspaceFor,
  settingsUserFor,
} from "./settings-route.ts";
import { TaskRoute, taskRouteFor } from "./tasks-contract.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const Page = Schema.Literals([
  "search",
  "home",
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
  homeSelection: Schema.NullOr(HomeSelection),
  settingsSection: Schema.NullOr(SettingsSection),
  settingsWorkspaceId: Schema.NullOr(WorkspaceId),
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

export const homeRoute: WorkspaceRoute = {
  page: "home",
  collectionLocation: null,
  collectionReturn: null,
  itemRoute: null,
  savedRoute: null,
  scopedItem: null,
  homeSelection: null,
  settingsSection: null,
  settingsWorkspaceId: null,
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
  const route = baseRouteFor(pathname, fragment);
  if (!route) return null;
  if (["search", "tasks", "files", "links"].includes(route.page))
    return { ...route, collectionLocation: collectionLocationFor(search) };
  return route;
};

const baseRouteFor = (
  pathname: string,
  fragment?: string,
): WorkspaceRoute | null => {
  const mailRoute = mailRouteFor(pathname, fragment);
  if (mailRoute) return { ...homeRoute, page: "mail", mailRoute };
  const chatRoute = chatRouteFor(pathname);
  if (chatRoute) return { ...homeRoute, page: "chat", chatRoute };
  const calendarRoute = calendarRouteFor(pathname);
  if (calendarRoute) return { ...homeRoute, page: "calendar", calendarRoute };
  const taskRoute = taskRouteFor(pathname);
  if (taskRoute) return { ...homeRoute, page: "tasks", taskRoute };
  const fileRoute = fileRouteFor(pathname);
  if (fileRoute) return { ...homeRoute, page: "files", fileRoute };
  const peopleRoute = contactsRouteFor(pathname);
  if (peopleRoute) return { ...homeRoute, page: "contacts", peopleRoute };
  const settingsSection = settingsSectionFor(pathname);
  if (settingsSection)
    return {
      ...homeRoute,
      page: "settings",
      settingsSection,
      settingsWorkspaceId: settingsWorkspaceFor(pathname),
      settingsUserId: settingsUserFor(pathname),
    };
  const path = pathname.replace(/\/$/u, "");
  const scopedPrefix = `${workspacePath}/workspace-items/`;
  if (path.startsWith(scopedPrefix)) {
    const [workspaceId, id, extra] = path.slice(scopedPrefix.length).split("/");
    const scopedItem = { workspaceId, id };
    return extra === undefined && Schema.is(WorkspaceItemRef)(scopedItem)
      ? { ...homeRoute, page: "search", scopedItem }
      : null;
  }
  for (const [base, page, kind] of [
    [tagsPage, "search", "tag"],
    [linksPage, "links", "link"],
  ] as const) {
    if (!path.startsWith(`${base}/`)) continue;
    const id = path.slice(base.length + 1);
    return Schema.is(ItemId)(id)
      ? { ...homeRoute, page, itemRoute: { id, kind } }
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
      ...homeRoute,
      page: "search",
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
      ...homeRoute,
      page: "search",
      savedRoute: {
        id,
        fileId: fileId ?? null,
        ...(personal ? { personal: true as const } : {}),
      },
    };
  }
  if (path === searchPath) return { ...homeRoute, page: "search" };
  if (path === vaultPath) return { ...homeRoute, page: "vault" };
  if (path === linksPage) return { ...homeRoute, page: "links" };
  if (path === componentsPath) return { ...homeRoute, page: "components" };
  if (path === workspacePath)
    return { ...homeRoute, homeSelection: homeSelectionFor(fragment) };
  return null;
};

export const sameWorkspaceRoute = Schema.toEquivalence(WorkspaceRoute);
