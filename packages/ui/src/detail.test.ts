import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { vi } from "vitest";
import { detailSection } from "./detail.ts";

vi.mock("@stylexjs/stylex", () => ({
  create: (styles: unknown) => styles,
  defineVars: (tokens: unknown) => tokens,
  props: () => ({ className: "test" }),
}));

const Detail = Html.component({
  name: "TestDetail",
  model: Schema.Void,
  message: Schema.Never,
}).make({
  init: () => undefined,
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      detailSection(
        {
          title: "Files",
          count: 0,
          actions: [h.button.children("Link file")],
          content: [h.p.children("No files linked.")],
        },
        h,
      ),
    ),
});

it.effect(
  "names an embedded collection and keeps a zero count and its action accessible",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Detail, {});
      const section = HtmlLocator.label("Files");
      scene
        .expect(Locator.inside(section, HtmlLocator.role("heading")))
        .toHaveText(/Files\s*0/);
      scene
        .expect(
          Locator.inside(
            section,
            HtmlLocator.role("button", { name: "Link file" }),
          ),
        )
        .toExist();
      scene
        .expect(Locator.inside(section, Locator.text("No files linked.")))
        .toExist();
    }),
);
