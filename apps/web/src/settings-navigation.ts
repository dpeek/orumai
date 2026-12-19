import { Html as BrowserHtml } from "effect/ui/html";
import { mailIconPaths, navigationLinks, outlineIcon } from "@orumai/ui";
import { SettingsSection, settingsSectionPath } from "./settings-route.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const destinations = {
  account: {
    label: "Account",
    paths: [
      "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2",
      "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
    ],
  },
  notifications: {
    label: "Notifications",
    paths: [
      "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9",
      "M10 21a2 2 0 0 0 4 0",
    ],
  },
  mail: {
    label: "Mail",
    paths: mailIconPaths,
  },
  clients: {
    label: "Clients",
    paths: ["M16 14H3V4h15v5M6 18h7", "M16 9h5v11h-5z"],
  },
  workspaces: {
    label: "Workspaces",
    paths: [
      "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.9",
      "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM16 3.1a4 4 0 0 1 0 7.8",
    ],
  },
  tags: {
    label: "Tags",
    paths: [
      "M3 3h8l10 10a2 2 0 0 1 0 2.8l-5.2 5.2a2 2 0 0 1-2.8 0L3 11V3Z",
      "M7.5 7.5h.01",
    ],
  },
  users: {
    label: "Users",
    paths: [
      "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.9",
      "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM16 3.1a4 4 0 0 1 0 7.8",
    ],
  },
  invitations: {
    label: "Invitations",
    paths: ["M2 5h20v14H2z", "m2 5 10 8L22 5"],
  },
} satisfies Record<
  SettingsSection,
  { label: string; paths: readonly string[] }
>;

export const settingsSectionLabel = (section: SettingsSection) =>
  destinations[section].label;

const pilotSettings = new Set<SettingsSection>([
  "account",
  "notifications",
  "tags",
  "clients",
  "workspaces",
]);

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
