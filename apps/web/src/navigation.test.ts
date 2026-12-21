import { expect, it } from "@effect/vitest";
import { ActionMenu as DropdownMenu } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Scene } from "effect/ui/testing";
import { vi } from "vitest";
import {
  canCreate,
  Message,
  Model,
  navigationView,
  screenSwitcherDestinations,
  update,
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

const MenuAction = Schema.TaggedStruct("Action", { id: Schema.String });
const action = (id: string) => MenuAction.make({ id });
const Menu = Html.component({
  name: "TestNavigation",
  model: Model,
  props: Schema.Struct({
    owner: Schema.Boolean,
    activeIds: Schema.Array(Schema.String),
  }),
  message: Schema.Union([Message, MenuAction]),
  events: MenuAction,
}).make({
  init: ({ props }) => ({
    mobile: !props.owner,
    drawer: !props.owner,
    overflowOpen: false,
    switcherOpen: false,
  }),
  update: ($, message) =>
    message._tag === "Action"
      ? $.emit(message)
      : update($.model, message).model,
  view: (h, model) =>
    navigationView(
      "search",
      0,
      h.props.owner,
      false,
      model,
      false,
      { dialogId: "create", onClick: action("create") },
      (message) => message,
      h,
      {
        email: "alex@example.test",
        workspaces: [
          { id: "mine", name: "Personal", initial: true },
          { id: "team", name: "Design", initial: false, writable: false },
        ],
        activeIds: h.props.activeIds,
        toggle: action,
        signOut: action("sign-out"),
      },
    ),
});

const accountMenu = "nav-more";

it.effect(
  "keeps the menu open for multiple workspace changes and exposes account actions",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Menu, {
        owner: true,
        activeIds: ["mine", "team"],
      });
      const menu = () => Scene.children(scene.view, DropdownMenu)[0]?.props;
      scene.childEmit(DropdownMenu, accountMenu, { _tag: "Opened" });
      expect(menu()).toMatchObject({
        open: true,
        triggers: [
          { label: "Account and workspaces", avatar: { fallback: "A" } },
        ],
        content: {
          header: { title: "alex@example.test" },
          items: [
            {
              label: "Personal",
              checked: true,
              selection: "checkbox",
              closeOnClick: false,
            },
            { label: "Design", checked: true, detail: "Read-only" },
            {
              label: "Manage workspaces",
              href: "/app/settings/workspaces",
              separatorBefore: true,
            },
            { label: "Account settings", href: "/app/settings" },
            { label: "Sign out", action: "sign-out" },
          ],
        },
      });
      scene
        .childEmit(DropdownMenu, accountMenu, {
          _tag: "Picked",
          action: "team",
          checked: false,
        })
        .emitted(action("team"));
      scene
        .childEmit(DropdownMenu, accountMenu, {
          _tag: "Picked",
          action: "mine",
          checked: false,
        })
        .emitted(action("mine"));
      expect(menu()).toMatchObject({ open: true });
      scene
        .childEmit(DropdownMenu, accountMenu, {
          _tag: "Picked",
          action: "sign-out",
        })
        .emitted(action("sign-out"));
    }),
);

it.effect(
  "offers workspace selection to mobile pilots and keeps the last choice checked",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Menu, {
        owner: false,
        activeIds: ["team"],
      });
      scene.childEmit(DropdownMenu, accountMenu, { _tag: "Opened" });
      expect(Scene.children(scene.view, DropdownMenu)[0]?.props).toMatchObject({
        open: true,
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
      });
      scene
        .childEmit(DropdownMenu, accountMenu, {
          _tag: "Picked",
          action: "mine",
          checked: true,
        })
        .emitted(action("mine"));
    }),
);
