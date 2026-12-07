import { expect, it } from "@effect/vitest";
import { button, item } from "@orumai/ui";
import { inertHtml } from "foldkit/html";
import { vi } from "vitest";
vi.mock("@orumai/ui", () => ({
  button: vi.fn(() => null),
  item: vi.fn(() => null),
  itemGroup: vi.fn(() => null),
}));
import { initial, Message, update, view } from "./push-settings.ts";
import {
  bindNotificationPermission,
  enableNotifications,
} from "./push-browser.ts";

it.each([
  ["off", "Enable notifications"],
  ["on", "Disable notifications"],
  ["unconfigured", null],
  ["blocked", null],
] as const)(
  "shares one device control between Mail and Calendar in the %s state",
  (status, control) => {
    vi.clearAllMocks();
    view(
      { ...initial, status },
      true,
      vi.fn<(message: typeof Message.Type) => never>(),
      inertHtml,
    );
    expect(item).toHaveBeenCalledTimes(1);
    const row = vi.mocked(item).mock.calls[0]![0];
    expect(row.title).toBe("New mail and Calendar reminders");
    expect(JSON.stringify(row.description)).toContain(
      "Choose reminders on individual Calendar events.",
    );
    expect(
      vi.mocked(button).mock.calls.map(([options]) => options.children),
    ).toEqual(control ? [[control], ["Check status"]] : [["Check status"]]);
  },
);

it("shows only Calendar reminders to invited accounts", () => {
  vi.clearAllMocks();
  view(
    { ...initial, status: "on" },
    false,
    vi.fn<(message: typeof Message.Type) => never>(),
    inertHtml,
  );
  const row = vi.mocked(item).mock.calls[0]![0];
  expect(row.title).toBe("Calendar reminders");
  expect(JSON.stringify(row.description)).toContain(
    "Event details stay private.",
  );
  expect(JSON.stringify(row.description)).not.toContain("Mail");
});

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

it("only subscribes after permission is granted and ignores stale completions after logout", () => {
  const model = { ...initial, status: "off" as const, publicKey: "key" };
  const started = update(
    model,
    Message.Permission({ request: "attempt", permission: "pending" }),
  );
  expect(started.commands).toBeUndefined();
  const allowed = update(
    started.model,
    Message.Permission({ request: "attempt", permission: "granted" }),
  );
  expect(allowed.commands).toHaveLength(1);
  const denied = update(
    started.model,
    Message.Permission({ request: "attempt", permission: "denied" }),
  );
  expect(denied.model.status).toBe("blocked");
  expect(denied.commands).toBeUndefined();
  expect(
    update(
      initial,
      Message.Loaded({ request: "attempt", publicKey: "key", status: "on" }),
    ).model,
  ).toEqual(initial);
  expect(
    update(
      initial,
      Message.Permission({ request: "attempt", permission: "granted" }),
    ).commands,
  ).toBeUndefined();
});
