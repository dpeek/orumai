import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
import { vi } from "vitest";
import {
  canCreate,
  Message,
  Model,
  navigationView,
  screenSwitcherDestinations,
  update,
  WatchNavigationLayout,
} from "./navigation.ts";
import { workspaceRouteFor } from "./workspace-route.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

it("switches between top-level workspace routes in primary navigation order", () => {
  const destinations = screenSwitcherDestinations("tasks", true, true);
  expect(destinations[0]?.href).toBe("/app");
  expect(destinations.map(({ label }) => label)).toEqual([
    "Search",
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
    "chat",
    "calendar",
    "files",
    "contacts",
    "links",
    "settings",
  ]);
  expect(pages(true)).toEqual([
    "search",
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

const navigation = (mobile: boolean) => ({
  mobile,
  drawer: mobile,
  overflowOpen: false,
  switcherOpen: false,
});
type Action = typeof Message.Type | { _tag: "Action"; id: string };
const action = (id: string): Action => ({ _tag: "Action", id });
const menu = (owner: boolean, activeIds: string[]) => ({
  update: (model: typeof Model.Type, message: Action) =>
    message._tag === "Action"
      ? { model, outMessage: message.id }
      : update(model, message),
  view: (model: typeof Model.Type, h: HtmlBuilder<Action>) =>
    navigationView<Action>(
      "search",
      0,
      owner,
      false,
      model,
      { dialogId: "create", onClick: action("create") },
      (message) => message,
      h,
      {
        email: "alex@example.test",
        workspaces: [
          { id: "mine", name: "Personal", initial: true },
          { id: "team", name: "Design", initial: false, writable: false },
        ],
        activeIds,
        toggle: action,
        signOut: action("sign-out"),
      },
    ),
});

const dropdown = CustomElement.define({
  tag: "orumai-action-menu",
  properties: {},
  events: {
    opened: Schema.TaggedStruct("Opened", {}),
    picked: Schema.TaggedStruct("Picked", {
      action: Schema.String,
      checked: Schema.optionalKey(Schema.Boolean),
    }),
  },
});
const account = Scene.selector(dropdown.tag);
const openAccount = Scene.CustomElement.emit(dropdown, account, "opened", {
  _tag: "Opened",
});
const pick = (action: string, checked?: boolean) =>
  Scene.CustomElement.emit(dropdown, account, "picked", {
    _tag: "Picked",
    action,
    ...(checked !== undefined ? { checked } : {}),
  });
const expectMenu =
  (expected: object) =>
  (scene: Scene.SceneSimulation<typeof Model.Type, Action, string>) => {
    const node = Scene.findAll(scene.html, dropdown.tag)[0];
    expect(node?.data?.props).toMatchObject({ open: true, ...expected });
    return scene;
  };

it("keeps the menu open for multiple workspace changes and exposes account actions", () => {
  Scene.scene(
    menu(true, ["mine", "team"]),
    Scene.given(navigation(false)),
    Scene.Mount.resolve(
      WatchNavigationLayout,
      Message.ChangedLayout({ mobile: false, drawer: false }),
    ),
    openAccount,
    expectMenu({
      triggers: [
        { label: "Account and workspaces", avatar: { fallback: "A" } },
      ],
      content: {
        header: { title: "alex@example.test" },
        items: [
          {
            label: "Personal",
            action: "mine",
            selection: "checkbox",
            checked: true,
            closeOnClick: false,
          },
          {
            label: "Design",
            action: "team",
            selection: "checkbox",
            checked: true,
            detail: "Read-only",
          },
          {
            label: "Manage workspaces",
            href: "/app/settings/workspaces",
            separatorBefore: true,
          },
          { label: "Account settings", href: "/app/settings" },
          { label: "Sign out", action: "sign-out" },
        ],
      },
    }),
    pick("team", false),
    Scene.expectOutMessage("team"),
    pick("mine", false),
    Scene.expectOutMessage("mine"),
    expectMenu({}),
    pick("sign-out"),
    Scene.expectOutMessage("sign-out"),
  );
});

it("offers workspace selection to mobile pilots and keeps the last choice checked", () => {
  Scene.scene(
    menu(false, ["team"]),
    Scene.given(navigation(true)),
    Scene.Mount.resolve(
      WatchNavigationLayout,
      Message.ChangedLayout({ mobile: true, drawer: true }),
    ),
    openAccount,
    expectMenu({
      triggers: [{ label: "More destinations, account and workspaces" }],
      content: {
        items: [
          { label: "Links" },
          { label: "Contacts" },
          {
            label: "Personal",
            checked: false,
            disabled: false,
            separatorBefore: true,
          },
          { label: "Design", checked: true, disabled: true },
          { label: "Manage workspaces" },
          { label: "Account settings" },
          { label: "Sign out" },
        ],
      },
    }),
    pick("mine", true),
    Scene.expectOutMessage("mine"),
  );
});
