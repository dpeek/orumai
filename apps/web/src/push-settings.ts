import { itemClassName, itemClassNames } from "@orumai/ui";
import { button } from "@orumai/ui/effect";
import { Effect, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  bindNotificationPermission,
  disableNotifications,
  enableNotifications,
  notificationState,
} from "./push-browser.ts";

const DeviceState = Schema.Struct({
  status: Schema.Literals([
    "checking",
    "unsupported",
    "install",
    "unconfigured",
    "blocked",
    "on",
    "off",
  ]),
  publicKey: Schema.NullOr(Schema.String),
});
const PermissionEvent = Schema.Struct({
  request: Schema.String,
  permission: Schema.Literals([
    "pending",
    "granted",
    "denied",
    "default",
    "error",
  ]),
});
const Pending = UiSchema.TaggedEnum({
  Checking: {},
  Permission: { request: Schema.String },
  Enabling: {},
  Disabling: {},
});
const Model = Schema.Struct({
  ...DeviceState.fields,
  pending: Schema.NullOr(Pending),
  error: Schema.String,
});

export const Message = UiSchema.TaggedEnum({
  Requested: {},
  Permission: PermissionEvent.fields,
  Disable: {},
  Loaded: DeviceState.fields,
  Failed: { error: Schema.String },
});

const readState = (read: () => ReturnType<typeof notificationState>) =>
  Effect.tryPromise(read).pipe(
    Effect.match({
      onSuccess: Message.Loaded,
      onFailure: () =>
        Message.Failed({
          error:
            "Could not update notifications. Check your connection and try again.",
        }),
    }),
  );

// A browser subscription change can finish after navigation removes the view.
// Any newly mounted view waits for it before checking the device again.
let changing: Promise<void> | undefined;
export const Load = Command.make("LoadPushSettings", {}, () =>
  readState(async () => {
    await changing?.catch(() => {});
    return notificationState();
  }),
);
export const Change = Command.make(
  "ChangePushSettings",
  { args: { publicKey: Schema.NullOr(Schema.String) } },
  ({ publicKey }) =>
    readState(async () => {
      changing = (
        publicKey ? enableNotifications(publicKey) : disableNotifications()
      ).finally(() => {
        changing = undefined;
      });
      await changing;
      return notificationState();
    }),
);

export const BindPermission = Mount.makeStream(
  "BindPushPermission",
  { beforeCommit: true },
  (button: HTMLButtonElement) =>
    Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => bindNotificationPermission(button)),
        (unbind) => Effect.sync(unbind),
      ).pipe(
        Effect.as(
          Stream.fromEventListener<CustomEvent<unknown>>(
            button,
            "orumai-push-permission",
          ).pipe(
            Stream.filterMap((event) =>
              Schema.decodeUnknownResult(PermissionEvent)(event.detail),
            ),
            Stream.map(Message.Permission),
          ),
        ),
      ),
    ),
);

export const PushSettings = Html.component({
  name: "PushSettings",
  props: Schema.Struct({ isOwner: Schema.Boolean }),
  model: Model,
  message: Message,
}).make({
  init: ($) =>
    $.set({
      status: "checking",
      publicKey: null,
      pending: Pending.Checking(),
      error: "",
    }).run(Load.make()),
  update: {
    Requested: ($) =>
      $.model.pending
        ? $.model
        : $.evolve({ pending: Pending.Checking(), error: "" }).run(Load.make()),
    Permission: ($, { request, permission }) => {
      const { pending, publicKey, status } = $.model;
      if (permission === "pending")
        return pending || status !== "off"
          ? $.model
          : $.evolve({ pending: Pending.Permission({ request }), error: "" });
      if (pending?._tag !== "Permission" || pending.request !== request)
        return $.model;
      if (permission === "granted" && publicKey)
        return $.evolve({ pending: Pending.Enabling() }).run(
          Change.make({ publicKey }),
        );
      return $.evolve({
        pending: null,
        status: permission === "denied" ? "blocked" : "off",
        error:
          permission === "error"
            ? "Could not request permission. Try again."
            : "",
      });
    },
    Disable: ($) =>
      $.model.pending || $.model.status !== "on"
        ? $.model
        : $.evolve({ pending: Pending.Disabling(), error: "" }).run(
            Change.make({ publicKey: null }),
          ),
    Loaded: ($, { status, publicKey }) =>
      $.evolve({ status, publicKey, pending: null, error: "" }),
    Failed: ($, { error }) => $.evolve({ pending: null, error }),
  },
  view: (h, { status, pending, error }) => {
    const { isOwner } = h.props;
    const privateDetails = isOwner
      ? "Mail and event details stay private."
      : "Event details stay private.";
    const descriptions = {
      checking: "Checking notifications on this device…",
      unsupported: "This browser does not support push notifications.",
      install:
        "On iPhone or iPad, use Share → Add to Home Screen, then open Orumai from its icon to enable notifications.",
      unconfigured: "Notifications are not available on this deployment yet.",
      blocked:
        "Notifications are blocked. Allow them in your device or browser notification settings, then check again.",
      on: `Alerts are enabled on this device. ${privateDetails} Signing out or an expired session stops alerts.`,
      off: `Get alerts even when Orumai is closed. ${privateDetails}`,
    };
    const enabling =
      pending?._tag === "Permission" || pending?._tag === "Enabling";
    const disabling = pending?._tag === "Disabling";
    const disabled = pending !== null;
    const action =
      status === "off"
        ? button(h, { size: "sm", variant: "outline", props: { disabled } })
            .key("enable")
            .onMount(BindPermission())
            .children(enabling ? "Enabling…" : "Enable notifications")
        : status === "on"
          ? button(h, {
              size: "sm",
              variant: "outline",
              props: { disabled },
              onPress: Message.Disable(),
            })
              .key("disable")
              .children(disabling ? "Disabling…" : "Disable notifications")
          : undefined;

    return h.section
      .class("settings-section")
      .attr("aria-label", "Device notifications")
      .children(
        h.ul
          .class(itemClassNames.group)
          .attrs({ role: "list", "data-slot": "item-group" })
          .children(
            h.li
              .class(itemClassName())
              .attrs({ "data-slot": "item", "data-variant": "default" })
              .children(
                h.div
                  .class(itemClassNames.body)
                  .attr("data-slot", "item-body")
                  .children(
                    h.div
                      .class(itemClassNames.content)
                      .attr("data-slot", "item-content")
                      .children(
                        h.div
                          .class(itemClassNames.title)
                          .attr("data-slot", "item-title")
                          .children(
                            isOwner
                              ? "New mail and Calendar reminders"
                              : "Calendar reminders",
                          ),
                        h.div
                          .class(itemClassNames.description)
                          .attr("data-slot", "item-description")
                          .children(
                            h.p
                              .attr("role", "status")
                              .children(
                                pending?._tag === "Checking"
                                  ? descriptions.checking
                                  : descriptions[status],
                              ),
                            h.p(
                              "Choose reminders on individual Calendar events.",
                            ),
                          ),
                      ),
                  ),
                action &&
                  h.div
                    .class(itemClassNames.actions)
                    .attr("data-slot", "item-actions")
                    .children(action),
              ),
          ),
        error ? h.p.attr("role", "alert").children(error) : undefined,
        button(h, {
          size: "sm",
          variant: "ghost",
          props: { disabled },
          onPress: Message.Requested(),
        }).children("Check status"),
      );
  },
});
