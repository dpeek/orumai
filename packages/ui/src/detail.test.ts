import { expect, it } from "@effect/vitest";
import { inertHtml as h } from "foldkit/html";
import { vi } from "vitest";
import { detailSection } from "./detail.ts";

vi.mock("@stylexjs/stylex", () => ({
  create: (styles: unknown) => styles,
  defineVars: (tokens: unknown) => tokens,
  props: () => ({ className: "test" }),
}));

it("names an embedded collection and keeps a zero count and its action accessible", () => {
  const link = h.button([], ["Link file"]);
  const section = detailSection(
    {
      title: "Files",
      count: 0,
      actions: [link],
      content: [h.p([], ["No files linked."])],
    },
    h,
  );
  expect(section).toMatchObject({
    sel: "section",
    data: { attrs: { "aria-label": "Files" } },
    children: [
      {
        children: [
          {
            sel: "h2",
            children: [{ text: "Files" }, { children: [{ text: "0" }] }],
          },
          { children: [link] },
        ],
      },
      { sel: "p" },
    ],
  });
});
