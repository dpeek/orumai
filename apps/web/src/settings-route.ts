import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { WorkspaceId } from "./workspaces-contract.ts";

export const settingsPath = `${workspacePath}/settings`;
export const isLegacyAdminPath = (pathname: string) =>
  pathname.replace(/\/$/u, "") === `${settingsPath}/admin`;
export const SettingsSection = Schema.Literals([
  "account",
  "notifications",
  "clients",
  "workspaces",
  "tags",
  "mail",
  "users",
  "invitations",
]);
export type SettingsSection = typeof SettingsSection.Type;

export const settingsSectionPath = (section: SettingsSection) =>
  section === "account" ? settingsPath : `${settingsPath}/${section}`;

export const workspaceSettingsOverviewPath = settingsSectionPath("workspaces");
export const workspaceSettingsPath = (id: string) =>
  `${workspaceSettingsOverviewPath}/${id}`;

export const WorkspaceSettingsRoute = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("overview") }),
  Schema.Struct({ kind: Schema.Literal("detail"), id: WorkspaceId }),
]);
type WorkspaceSettingsRoute = typeof WorkspaceSettingsRoute.Type;

const legacyTeamsPath = `${settingsPath}/teams`;

const workspaceIdFor = (path: string, prefix: string) => {
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  return Schema.is(WorkspaceId)(id) ? id : null;
};

export const legacyWorkspaceRedirect = (pathname: string) => {
  const path = pathname.replace(/\/$/u, "");
  if (path === legacyTeamsPath) return workspaceSettingsOverviewPath;
  const id = workspaceIdFor(path, `${legacyTeamsPath}/`);
  return id ? workspaceSettingsPath(id) : null;
};

export const usersSettingsPath = () => settingsSectionPath("users");

export const userSettingsPath = (id: string) =>
  `${usersSettingsPath()}/${encodeURIComponent(id)}`;

export const settingsUserFor = (pathname: string) => {
  const prefix = userSettingsPath("");
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).replace(/\/$/u, "");
  if (!segment || segment.includes("/")) return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

export const workspaceSettingsRouteFor = (
  pathname: string,
): WorkspaceSettingsRoute | null => {
  const path = (legacyWorkspaceRedirect(pathname) ?? pathname).replace(
    /\/$/u,
    "",
  );
  if (path === workspaceSettingsOverviewPath) return { kind: "overview" };
  const id = workspaceIdFor(path, workspaceSettingsPath(""));
  return id ? { kind: "detail", id } : null;
};

export const settingsSectionFor = (pathname: string) => {
  if (workspaceSettingsRouteFor(pathname)) return "workspaces";
  if (settingsUserFor(pathname) || isLegacyAdminPath(pathname)) return "users";
  const path =
    legacyWorkspaceRedirect(pathname) ?? pathname.replace(/\/$/u, "");
  return (
    SettingsSection.literals.find(
      (section) => path === settingsSectionPath(section),
    ) ?? null
  );
};
