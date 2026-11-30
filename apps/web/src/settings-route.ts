import { workspacePath } from "@orumai/core";
import { Schema } from "effect";

export const settingsPath = `${workspacePath}/settings`;
export const SettingsSection = Schema.Literals([
  "account",
  "notifications",
  "mail",
  "clients",
  "tags",
  "admin",
]);
export type SettingsSection = typeof SettingsSection.Type;

export const settingsSectionPath = (section: SettingsSection) =>
  section === "account" ? settingsPath : `${settingsPath}/${section}`;

export const settingsSectionFor = (pathname: string) => {
  const path = pathname.replace(/\/$/u, "");
  return (
    SettingsSection.literals.find(
      (section) => path === settingsSectionPath(section),
    ) ?? null
  );
};
