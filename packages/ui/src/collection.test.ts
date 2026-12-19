import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { vi } from "vitest";
import {
  collection,
  collectionGroups,
  collectionLink,
  linkedCollection,
} from "./collection.ts";
import { attribute } from "./view-attributes.ts";

vi.mock("@stylexjs/stylex", () => ({
  create: (styles: unknown) => styles,
  defineVars: (tokens: unknown) => tokens,
  defaultMarker: () => ({}),
  keyframes: () => "pulse",
  props: () => ({ className: "test" }),
  when: { ancestor: (selector: string) => selector },
}));

const rows = Object.freeze([
  { id: "A", kind: "file", rank: 2 },
  { id: "B", kind: "task", rank: 1 },
  { id: "C", kind: "file", rank: 2 },
  { id: "D", kind: "task", rank: 3 },
]);
type Row = (typeof rows)[number];
const common = {
  rows,
  key: (row: Row) => row.id,
  compare: (a: Row, b: Row) => a.rank - b.rank,
  groupBy: (row: Row) => ({ key: row.kind, label: row.kind }),
};

it("sorts stably before grouping by first occurrence, preserving the source", () => {
  const groups = collectionGroups(common);
  expect(groups.map(({ key, rows }) => [key, rows.map(common.key)])).toEqual([
    ["task", ["B", "D"]],
    ["file", ["A", "C"]],
  ]);
  expect(rows.map(common.key)).toEqual(["A", "B", "C", "D"]);
  expect(collectionGroups({ rows })[0]?.rows).toBe(rows);
});

const Collection = Html.component({
  name: "TestCollection",
  props: Schema.Struct({
    layout: Schema.Literals(["list", "table"]),
    loading: Schema.Boolean,
  }),
  model: Schema.Void,
  message: Schema.String,
}).make({
  init: () => undefined,
  update: ($) => $.model,
  view: (h) => {
    const props = {
      ...common,
      rows: h.props.loading ? [] : rows,
      action: ({ id }: Row) => h.button.children(`Open ${id}`),
    };
    return h.div.children(
      h.props.layout === "list"
        ? collection(
            {
              ...props,
              layout: "list",
              row: ({ id }) => ({ title: id, href: `/items/${id}` }),
            },
            h,
          )
        : collection(
            {
              ...props,
              layout: "table",
              label: "Records",
              loading: h.props.loading,
              rowClassName: "live-row",
              columns: [
                {
                  key: "title",
                  label: "Name",
                  cell: ({ id }) =>
                    collectionLink(
                      {
                        href: `/items/${id}`,
                        title: id,
                        attributes: [attribute("aria-current", "page")],
                      },
                      h,
                    ),
                },
              ],
            },
            h,
          ),
    );
  },
});

it.effect(
  "renders named list sections and keeps actions separate from their native links",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Collection, {
        layout: "list",
        loading: false,
      });
      const groups = scene.get(Locator.attr("data-slot", "collection-groups"));
      expect(
        groups.children
          ?.filter((child) => child.tag === "section")
          .map((child) => child.attrs?.["aria-label"]),
      ).toEqual(["task", "file"]);
      scene.expect(HtmlLocator.role("heading", { name: "task, 2" })).toExist();
      const first = HtmlLocator.role("link", { name: "B" });
      scene.expect(first).toHaveAttribute("href", "/items/B");
      scene
        .expect(
          Locator.inside(first, HtmlLocator.role("button", { name: "Open B" })),
        )
        .toBeAbsent();
      scene.expect(HtmlLocator.role("button", { name: "Open B" })).toExist();
    }),
);

it.effect(
  "renders column and group headers with native links and trailing actions",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Collection, {
        layout: "table",
        loading: false,
      });
      const table = HtmlLocator.role("table", { name: "Records" });
      scene.expect(table).toHaveAttribute("data-slot", "collection-table");
      scene
        .expect(HtmlLocator.role("columnheader", { name: "Name" }))
        .toHaveAttribute("scope", "col");
      scene
        .expect(HtmlLocator.role("columnheader", { name: "Actions" }))
        .toExist();
      scene
        .expect(
          Locator.and(
            Locator.attr("scope", "rowgroup"),
            Locator.attr("aria-label", "task, 2"),
          ),
        )
        .toHaveAttribute("colspan", false);
      scene.expect(HtmlLocator.role("link", { name: "B" })).toHaveAttributes({
        href: "/items/B",
        title: "B",
        "aria-current": "page",
      });
      scene
        .expect(
          Locator.inside(
            Locator.attr("data-column", "actions"),
            HtmlLocator.role("button", { name: "Open B" }),
          ),
        )
        .toExist();
      const view = scene.view;
      if (view._tag !== "Element") throw new Error("Expected the collection");
      const findRow = (node: View.Node<string, any>): boolean =>
        node._tag === "Element" &&
        (node.elementKey === "B" || node.children.some(findRow));
      expect(findRow(view)).toBe(true);
    }),
);

it.effect("keeps loading rows hidden from assistive technology", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(Collection, {
      layout: "table",
      loading: true,
    });
    scene
      .expect(Locator.attr("data-slot", "collection-table"))
      .toHaveAttribute("aria-hidden", "true");
    expect(scene.all(Locator.tag("tr"))).toHaveLength(5);
    scene.expect(Locator.className("live-row")).toBeAbsent();
  }),
);

const SwitchingCollection = Html.component({
  name: "TestSwitchingCollection",
  model: Schema.Struct({
    layout: Schema.Literals(["list", "table"]),
    action: Schema.String,
  }),
  message: Schema.String,
}).make({
  init: () => ({ layout: "list", action: "" }),
  update: ($, message) =>
    message === "switch"
      ? $.evolve({ layout: "table" })
      : $.evolve({ action: message }),
  view: (h, model) =>
    h.div.children(
      h.button.on("click", "switch").children("Switch layout"),
      linkedCollection(
        {
          rows: ["personal", "shared"],
          key: link,
          layout: model.layout,
          link: (source) => ({
            href: link(source),
            title: `Task in ${source}`,
            attributes:
              source === "shared" ? [attribute("aria-current", "page")] : [],
          }),
          rowAttributes: () => [attribute("data-item-action-row", "")],
          action: (source) =>
            h.button.on("click", source).children(`Options for ${source}`),
          list: {
            linkAttributes: () => [attribute("aria-description", "Task")],
          },
          table: {
            label: "Records",
            primary: { key: "title", label: "Title" },
            columns: [],
          },
        },
        h,
      ),
      h.p.children(`Opened ${model.action}`),
    ),
});
const link = (source: string) =>
  `/app?collection=tasks#item/${source}/duplicate`;

it.effect(
  "keeps selection, contextual links and row actions when switching layout",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(SwitchingCollection, {});
      const selected = Locator.inside(
        Locator.attr("data-item-action-row"),
        Locator.attr("aria-current", "page"),
      );
      scene
        .expect(selected)
        .toHaveAttributes({ href: link("shared"), "aria-description": "Task" });
      scene.click(HtmlLocator.role("button", { name: "Options for personal" }));
      scene.expect(Locator.text("Opened personal")).toExist();
      scene.click(HtmlLocator.role("button", { name: "Switch layout" }));
      scene
        .expect(HtmlLocator.role("columnheader", { name: "Title" }))
        .toExist();
      scene.expect(selected).toHaveAttribute("href", link("shared"));
      scene.click(HtmlLocator.role("button", { name: "Options for shared" }));
      scene.expect(Locator.text("Opened shared")).toExist();
    }),
);
