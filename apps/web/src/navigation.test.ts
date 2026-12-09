import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { canCreate, screenSwitcherDestinations } from "./navigation.ts";
import { workspaceRouteFor } from "./workspace-route.ts";

vi.mock("@orumai/ui", async () => {
  const { Popover, Tooltip } = await import(
    import.meta.resolve("@foldkit/ui", import.meta.resolve("@orumai/ui"))
  );
  return {
    ...(await import("../../../packages/ui/src/icons.ts")),
    Popover,
    Tooltip,
  };
});

it("switches between top-level workspace routes in primary navigation order", () => {
  const destinations = screenSwitcherDestinations("tasks", true, true);
  expect(destinations.map(({ label }) => label)).toEqual([
    "Search",
    "Home",
    "Mail",
    "Chat",
    "Calendar",
    "Files",
    "Vault",
    "Contacts",
    "Links",
    "Settings",
  ]);
  for (const { href, page } of destinations) {
    expect(workspaceRouteFor(href)?.page).toBe(page);
  }
});

it("offers Mail to pilots only when they have delegated access", () => {
  const pages = (canReadMail: boolean) =>
    screenSwitcherDestinations("tasks", false, canReadMail).map(
      ({ page }) => page,
    );
  expect(pages(false)).toEqual([
    "search",
    "home",
    "chat",
    "calendar",
    "files",
    "contacts",
    "links",
    "settings",
  ]);
  expect(pages(true)).toEqual([
    "search",
    "home",
    "mail",
    "chat",
    "calendar",
    "files",
    "contacts",
    "links",
    "settings",
  ]);
  expect(canCreate("contact", false, false)).toBe(true);
});
