import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { renderSection } from "./render-section.ts";

const Refresh = Schema.TaggedStruct("Refresh", {});
const RouteEvent = Schema.TaggedStruct("RouteEvent", { message: Refresh });
const OpenPicker = Schema.TaggedStruct("OpenPicker", {});
const SwitchScreen = Schema.TaggedStruct("SwitchScreen", {});
const ShellMessage = Schema.Union([RouteEvent, OpenPicker, SwitchScreen]);
type ListOutlets = { screenSwitcher: View.Outlet; relationFilter: View.Outlet };

const listView = (
  _: undefined,
  outlets: ListOutlets,
  route: Html.H<typeof Refresh.Type>,
) =>
  route.div.children(
    outlets.screenSwitcher,
    outlets.relationFilter,
    route.button.on("click", Refresh.make({})).children("Refresh list"),
  );

const Picker = Html.component({
  name: "TestPicker",
  model: Schema.Void,
  message: OpenPicker,
  events: OpenPicker,
}).make({
  init: () => undefined,
  update: ($, message) => $.emit(message),
  view: (h) => h.button.on("click", OpenPicker.make({})).children("Related to"),
});

const Shell = Html.component({
  name: "TestShell",
  model: Schema.Void,
  message: ShellMessage,
  events: ShellMessage,
}).make({
  init: () => undefined,
  update: ($, message) => $.emit(message),
  view: (h) =>
    renderSection(h, {
      slotId: "list",
      model: undefined,
      view: listView,
      slots: {
        screenSwitcher: h.button
          .on("click", SwitchScreen.make({}))
          .children("Switch screen"),
        relationFilter: Picker(h, {
          key: "relation-filter",
          onEmit: (message) => message,
        }),
      },
      viewInputs: (outlets) => outlets,
      toParentMessage: (message) => RouteEvent.make({ message }),
    }),
});

it.effect("forwards route slots to the shell that supplied them", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(Shell, {});
    scene
      .click(HtmlLocator.role("button", { name: "Switch screen" }))
      .emitted(SwitchScreen.make({}));
    scene
      .childEmit(Picker, "relation-filter", OpenPicker.make({}))
      .emitted(OpenPicker.make({}));
  }),
);
