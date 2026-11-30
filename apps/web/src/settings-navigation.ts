import { workspacePath } from "@orumai/core";
import { mailIconPaths, navigationLinks, outlineIcon } from "@orumai/ui";
import { Schema } from "effect";
import { mailSettingsPath } from "./mail-settings-contract.ts";
import type { HtmlBuilder } from "foldkit/html";

export const settingsPath = `${workspacePath}/settings`;
export const SettingsSection = Schema.Literals([
  "account",
  "notifications",
  "mail",
  "clients",
  "tags",
  "admin",
]);
type SettingsSection = typeof SettingsSection.Type;

const destinations = {
  account: {
    href: settingsPath,
    label: "Account",
    paths: [
      "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2",
      "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
    ],
  },
  notifications: {
    href: `${settingsPath}/notifications`,
    label: "Notifications",
    paths: [
      "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9",
      "M10 21a2 2 0 0 0 4 0",
    ],
  },
  mail: {
    href: mailSettingsPath,
    label: "Mail",
    paths: mailIconPaths,
  },
  clients: {
    href: `${settingsPath}/clients`,
    label: "Clients",
    paths: ["M16 14H3V4h15v5M6 18h7", "M16 9h5v11h-5z"],
  },
  tags: {
    href: `${settingsPath}/tags`,
    label: "Tags",
    paths: [
      "M3 3h8l10 10a2 2 0 0 1 0 2.8l-5.2 5.2a2 2 0 0 1-2.8 0L3 11V3Z",
      "M7.5 7.5h.01",
    ],
  },
  admin: {
    href: `${settingsPath}/admin`,
    label: "Admin",
    paths: ["M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z", "m9 12 2 2 4-4"],
  },
} satisfies Record<
  SettingsSection,
  { href: string; label: string; paths: readonly string[] }
>;

export const settingsSectionPath = (section: SettingsSection) =>
  destinations[section].href;
export const settingsSectionLabel = (section: SettingsSection) =>
  destinations[section].label;

export const settingsSectionFor = (pathname: string, fragment?: string) => {
  const path = pathname.replace(/\/$/u, "");
  if (path === settingsPath && fragment === "cli-access") return "clients";
  return (
    SettingsSection.literals.find(
      (section) => path === settingsSectionPath(section),
    ) ?? null
  );
};

const pilotSettings = new Set<SettingsSection>(["account", "tags", "clients"]);

export const canAccessSettings = (section: SettingsSection, isOwner: boolean) =>
  isOwner || pilotSettings.has(section);

export const settingsNavigation = <Message>(
  section: SettingsSection,
  isOwner: boolean,
  h: HtmlBuilder<Message>,
) =>
  navigationLinks(
    {
      label: "Settings sections",
      variant: "sidebar",
      destinations: SettingsSection.literals
        .filter((id) => canAccessSettings(id, isOwner))
        .map((id) => ({
          href: settingsSectionPath(id),
          label: settingsSectionLabel(id),
          icon: outlineIcon(h, destinations[id].paths),
          current: id === section,
        })),
    },
    h,
  );
