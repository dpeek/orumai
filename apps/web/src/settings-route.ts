import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { TeamId } from "./teams-contract.ts";

export const settingsPath = `${workspacePath}/settings`;
export const isLegacyAdminPath = (pathname: string) =>
  pathname.replace(/\/$/u, "") === `${settingsPath}/admin`;
export const SettingsSection = Schema.Literals([
  "account",
  "notifications",
  "clients",
  "teams",
  "tags",
  "mail",
  "users",
  "invitations",
]);
export type SettingsSection = typeof SettingsSection.Type;

export const settingsSectionPath = (section: SettingsSection) =>
  section === "account" ? settingsPath : `${settingsPath}/${section}`;

export const teamSettingsPath = (id: string) =>
  `${settingsSectionPath("teams")}/${id}`;

export const settingsTeamFor = (pathname: string) => {
  const prefix = teamSettingsPath("");
  if (!pathname.startsWith(prefix)) return null;
  const id = pathname.slice(prefix.length).replace(/\/$/u, "");
  return Schema.is(TeamId)(id) ? id : null;
};

export const settingsSectionFor = (pathname: string) => {
  if (settingsTeamFor(pathname)) return "teams";
  if (isLegacyAdminPath(pathname)) return "users";
  const path = pathname.replace(/\/$/u, "");
  return (
    SettingsSection.literals.find(
      (section) => path === settingsSectionPath(section),
    ) ?? null
  );
};
