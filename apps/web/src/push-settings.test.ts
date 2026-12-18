import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { vi } from "vitest";
import {
  BindPermission,
  Change,
  Load,
  Message,
  PushSettings,
} from "./push-settings.ts";
import {
  bindNotificationPermission,
  enableNotifications,
} from "./push-browser.ts";

vi.mock("@orumai/ui", () => ({
  itemClassName: () => "",
  itemClassNames: {},
}));
vi.mock("@orumai/ui/effect", async () => {
  const { Button } = await import("effect/ui/kit");
  return { button: Button };
});

const button = (name: string) => HtmlLocator.role("button", { name });
const enable = button("Enable notifications");
const disable = button("Disable notifications");
const checkStatus = button("Check status");
const statusText = HtmlLocator.role("status");
const owner = { isOwner: true };
const off = Message.Loaded({ status: "off", publicKey: "key" });
const on = Message.Loaded({ status: "on", publicKey: "key" });

it.each([
  ["unsupported", "This browser does not support push notifications."],
  ["install", "On iPhone or iPad"],
  ["unconfigured", "Notifications are not available on this deployment yet."],
  ["blocked", "Notifications are blocked."],
] as const)(
  "explains the %s state and still allows a status check",
  (status, text) =>
    Effect.gen(function* () {
      const screen = yield* HtmlScene.make(PushSettings, owner);
      screen
        .resolve(Load, Message.Loaded({ status, publicKey: null }))
        .expect(statusText)
        .toHaveText(new RegExp(text))
        .expect(enable)
        .toBeAbsent()
        .expect(disable)
        .toBeAbsent()
        .click(checkStatus)
        .expectExact(Load.make())
        .resolve(Load, on)
        .expect(disable)
        .toExist();
    }).pipe(Effect.scoped, Effect.runSync),
);

it.each([
  [
    true,
    "New mail and Calendar reminders",
    "Mail and event details stay private.",
  ],
  [false, "Calendar reminders", "Event details stay private."],
] as const)(
  "shows one device control with the appropriate reminders for isOwner=%s",
  (isOwner, title, privacy) =>
    Effect.gen(function* () {
      const screen = yield* HtmlScene.make(PushSettings, { isOwner });
      screen
        .resolve(Load, on)
        .expect(HtmlLocator.role("listitem"))
        .toHaveCount(1)
        .expect(Locator.attr("data-slot", "item-title"))
        .toHaveText(title)
        .expect(statusText)
        .toHaveText(
          `Alerts are enabled on this device. ${privacy} Signing out or an expired session stops alerts.`,
        )
        .expect(disable)
        .toExist();
    }).pipe(Effect.scoped, Effect.runSync),
);

it("waits for the matching grant before subscribing and supports disabling", () =>
  Effect.gen(function* () {
    const screen = yield* HtmlScene.make(PushSettings, owner);
    screen
      .resolve(Load, off)
      .expectMount(enable, BindPermission())
      .mounted(
        BindPermission,
        Message.Permission({ request: "attempt", permission: "pending" }),
      )
      .expect(button("Enabling…"))
      .toBeDisabled()
      .expect(checkStatus)
      .toBeDisabled()
      .mounted(
        BindPermission,
        Message.Permission({ request: "stale", permission: "granted" }),
      );
    expect(screen.pending).toHaveLength(0);
    screen
      .mounted(
        BindPermission,
        Message.Permission({ request: "attempt", permission: "granted" }),
      )
      .expectExact(Change.make({ publicKey: "key" }))
      .resolve(Change, on)
      .click(disable)
      .expect(button("Disabling…"))
      .toBeDisabled()
      .expectExact(Change.make({ publicKey: null }))
      .resolve(Change, off)
      .expectMount(enable, BindPermission());
  }).pipe(Effect.scoped, Effect.runSync));

it("reports denied permission without attempting to subscribe", () =>
  Effect.gen(function* () {
    const screen = yield* HtmlScene.make(PushSettings, owner);
    screen
      .resolve(Load, off)
      .mounted(
        BindPermission,
        Message.Permission({ request: "attempt", permission: "pending" }),
      )
      .mounted(
        BindPermission,
        Message.Permission({ request: "attempt", permission: "denied" }),
      )
      .expect(statusText)
      .toHaveText(/Notifications are blocked/)
      .expect(enable)
      .toBeAbsent()
      .expect(checkStatus)
      .toBeDisabled(false);
    expect(screen.pending).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.runSync));

it("replaces a conflicting browser endpoint and registers the replacement", async () => {
  const oldEndpoint = "https://web.push.apple.com/old";
  const newEndpoint = "https://web.push.apple.com/new";
  const unsubscribe = vi.fn(async () => true);
  const subscribe = vi.fn(async () => ({
    toJSON: () => ({ endpoint: newEndpoint }),
  }));
  const worker = {
    pushManager: {
      getSubscription: async () => ({
        options: {},
        unsubscribe,
        toJSON: () => ({ endpoint: oldEndpoint }),
      }),
      subscribe,
    },
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      register: async () => worker,
      ready: Promise.resolve(worker),
    },
  });
  const request = vi.fn(
    async (_path: string, _init: RequestInit) =>
      new Response(null, { status: 204 }),
  );
  request.mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", request);
  try {
    await enableNotifications("AA");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.map(([, init]) => [
        init.method,
        JSON.parse(String(init.body)).endpoint,
      ]),
    ).toEqual([
      ["POST", oldEndpoint],
      ["POST", newEndpoint],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("calls permission from the click handler and cleans up the listener", async () => {
  const permission = vi.fn(() => Promise.resolve("granted"));
  vi.stubGlobal("Notification", { requestPermission: permission });
  try {
    const element = new EventTarget();
    const events: { request: string; permission: string }[] = [];
    element.addEventListener("orumai-push-permission", (event) =>
      events.push((event as CustomEvent).detail),
    );
    const cleanup = bindNotificationPermission(element as HTMLElement);
    element.dispatchEvent(new Event("click"));
    expect(permission).toHaveBeenCalledTimes(1);
    expect(events[0]?.permission).toBe("pending");
    await Promise.resolve();
    expect(events[1]).toEqual({
      request: events[0]!.request,
      permission: "granted",
    });
    cleanup();
    element.dispatchEvent(new Event("click"));
    expect(permission).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
