import { expect, it } from "@effect/vitest";
import { inertHtml as h, type Html, type HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
import { vi } from "vitest";
import {
  collection,
  collectionGroups,
  collectionLink,
  linkedCollection,
} from "./collection.ts";

// Vitest runs without the StyleX compiler. Keep the real Foldkit markup.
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
  action: (row: Row) => h.button([], [`Open ${row.id}`]),
};
const children = (html: Html) =>
  html?.children?.filter((child) => typeof child !== "string") ?? [];

it("sorts stably before grouping by first occurrence, preserving the source", () => {
  const groups = collectionGroups(common);
  expect(groups.map(({ key, rows }) => [key, rows.map(common.key)])).toEqual([
    ["task", ["B", "D"]],
    ["file", ["A", "C"]],
  ]);
  expect(rows.map(common.key)).toEqual(["A", "B", "C", "D"]);
  expect(collectionGroups({ rows })[0]?.rows).toBe(rows);
});

it("renders named list sections and keeps each action separate from its native link", () => {
  const list = collection(
    {
      ...common,
      layout: "list",
      row: ({ id }) => ({ title: id, href: `/items/${id}` }),
    },
    h,
  );
  expect(list?.data?.attrs?.["data-slot"]).toBe("collection-groups");
  expect(children(list).map((section) => section.key)).toEqual([
    "task",
    "file",
  ]);
  const [heading, group] = children(children(list)[0]!);
  expect(heading).toMatchObject({
    sel: "h2",
    children: [{ text: "task" }, { children: [{ text: "2" }] }],
  });
  expect(group?.sel).toBe("ul");
  expect(children(group!).map((item) => item.key)).toEqual(["B", "D"]);
  const first = children(group!)[0]!;
  expect(
    children(first).map((element) => element.data?.attrs?.["data-slot"]),
  ).toEqual(["item-link", "item-actions"]);
});

it("renders column and row group headers with keyed rows, a native link and trailing actions", () => {
  const table = collection(
    {
      ...common,
      layout: "table",
      label: "Records",
      columns: [
        {
          key: "title",
          label: "Name",
          cell: ({ id }) =>
            collectionLink(
              {
                href: `/items/${id}`,
                title: id,
                attributes: [h.AriaCurrent("page")],
              },
              h,
            ),
        },
      ],
    },
    h,
  );
  expect(table?.data?.attrs).toMatchObject({
    "data-slot": "collection-table",
    "aria-label": "Records",
  });
  const [head, tasks, files] = children(table);
  expect(children(children(head!)[0]!).map((cell) => cell.data?.attrs)).toEqual(
    [
      { scope: "col", "data-column": "title" },
      { scope: "col", "data-column": "actions", "aria-label": "Actions" },
    ],
  );
  expect([tasks?.key, files?.key]).toEqual(["task", "file"]);
  const [group, first] = children(tasks!);
  expect(children(group!)[0]).toMatchObject({
    sel: "th",
    data: { attrs: { scope: "rowgroup", "aria-label": "task, 2" } },
  });
  // The first column can grow when other columns are hidden by a container query.
  expect(children(group!)[0]?.data?.props?.colSpan).toBeUndefined();
  expect(first?.key).toBe("B");
  const [title, actions] = children(first!);
  expect(children(title!)[0]).toMatchObject({
    sel: "a",
    data: {
      attrs: { "data-slot": "collection-link", "aria-current": "page" },
      props: { href: "/items/B", title: "B" },
    },
  });
  expect(actions?.data?.attrs?.["data-column"]).toBe("actions");
});

it("keeps loading rows hidden from assistive technology and uses the empty view when ready", () => {
  const empty = h.p([], ["No items"]);
  const loading = h.p([], ["Loading"]);
  const props = {
    ...common,
    rows: [],
    empty,
    layout: "table" as const,
    label: "Records",
    rowClassName: "live-row",
    columns: [{ key: "name", label: "Name", cell: () => h.empty }],
  };
  const table = collection({ ...props, loading: true }, h);
  expect(table?.data?.attrs?.["aria-hidden"]).toBe("true");
  const placeholders = children(children(table)[1]!);
  expect(placeholders).toHaveLength(4);
  expect(placeholders[0]?.data?.class?.["live-row"]).toBeUndefined();
  expect(collection(props, h)).toBe(empty);
  expect(
    collection(
      {
        ...common,
        rows: [],
        layout: "list",
        row: () => ({ title: "" }),
        empty,
        loading,
      },
      h,
    ),
  ).toBe(loading);
});

it("keeps selection, contextual links and independent row actions when switching layout", () => {
  const rows = ["personal", "shared"];
  type Model = { layout: "list" | "table"; action: string };
  const link = (source: string) =>
    `/app?collection=tasks#item/${source}/duplicate`;
  const app = {
    update: (model: Model, message: string) => ({
      model:
        message === "switch"
          ? { ...model, layout: "table" as const }
          : { ...model, action: message },
    }),
    view: (model: Model, h: HtmlBuilder<string>) =>
      h.div(
        [],
        [
          h.button([h.OnClick("switch")], ["Switch layout"]),
          linkedCollection(
            {
              rows,
              key: link,
              layout: model.layout,
              link: (source) => ({
                href: link(source),
                title: `Task in ${source}`,
                attributes: source === "shared" ? [h.AriaCurrent("page")] : [],
              }),
              rowAttributes: () => [h.DataAttribute("item-action-row", "")],
              action: (source) =>
                h.button([h.OnClick(source)], [`Options for ${source}`]),
              list: { linkAttributes: () => [h.AriaDescription("Task")] },
              table: {
                label: "Records",
                primary: { key: "title", label: "Title" },
                columns: [],
              },
            },
            h,
          ),
          h.p([], [`Opened ${model.action}`]),
        ],
      ),
  };
  const selected = Scene.selector(
    '[data-item-action-row] a[aria-current="page"]',
  );
  Scene.scene(
    app,
    Scene.given({ layout: "list", action: "" }),
    Scene.expect(selected).toHaveAttr("href", link("shared")),
    Scene.expect(selected).toHaveAttr("aria-description", "Task"),
    Scene.click(Scene.role("button", { name: "Options for personal" })),
    Scene.expect(Scene.text("Opened personal")).toExist(),
    Scene.click(Scene.role("button", { name: "Switch layout" })),
    Scene.expect(Scene.role("columnheader", { name: "Title" })).toExist(),
    Scene.expect(selected).toHaveAttr("href", link("shared")),
    Scene.click(Scene.role("button", { name: "Options for shared" })),
    Scene.expect(Scene.text("Opened shared")).toExist(),
  );
});
