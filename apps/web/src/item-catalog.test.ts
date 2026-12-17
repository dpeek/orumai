import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { searchWorkspaceIndex } from "./item-query.ts";
import { EmbeddedDetail } from "./item-selection.ts";
import { ItemIndex } from "./item-sync-contract.ts";
import { itemCatalog, itemKinds, ItemSummary } from "./items-contract.ts";
import { SavedViewDefinition } from "./saved-views-contract.ts";
import { requested, searchKinds } from "./search-contract.ts";

const workspace = { id: crypto.randomUUID(), name: "Home", initial: true };
type SavedSearch = Extract<SavedViewDefinition, { source: "search" }>;
const searchView = (query: SavedSearch["query"]): SavedSearch => ({
  source: "search",
  query,
  layout: "list",
  grouped: false,
  sort: "title",
  columns: ["title"],
});
const items = itemKinds.map((kind) => {
  const id = crypto.randomUUID();
  const item = { id, kind, title: "Plan", updatedAt: 1, tagIds: [] };
  if (kind !== "view") return item;
  return {
    ...item,
    view: {
      id,
      name: item.title,
      revision: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: item.updatedAt,
      definition: searchView({ query: "plan", type: "all", tagIds: [] }),
    },
  };
});
const index = { version: 1, items, relations: [] };

it("keeps restricted and unknown kinds out of ordinary item reads", () => {
  expect(Schema.is(ItemIndex)(index)).toBe(true);
  for (const kind of ["mail", "mail-conversation", "unregistered"])
    expect(Schema.is(ItemSummary)({ ...items[0], kind })).toBe(false);
  expect(searchKinds("mail")).toEqual([]);
  const searchable = ["contact", "file", "link", "project", "task"];
  expect(searchKinds("items")).toEqual(searchable);
  expect(searchKinds("all")).toEqual(searchable);
});

it.each(items)(
  "resolves $kind in saved search definitions, local results and detail selection",
  (item) => {
    const { kind, id } = item;
    const { search, searchChoice, browse, editor, coverage } = itemCatalog[kind];
    const filters = { query: "plan", tagIds: [], type: search };
    expect(Schema.is(ItemSummary)(item)).toBe(true);
    expect(Schema.is(EmbeddedDetail)({ kind, id })).toBe(editor !== "none");
    expect(["all", "items", "mail"]).not.toContain(search);
    expect(searchKinds(search)).toEqual(searchChoice ? [kind] : []);
    expect(requested({ ...filters, query: "" })).toBe(browse);
    expect(Schema.is(SavedViewDefinition)(searchView(filters))).toBe(true);
    expect(searchWorkspaceIndex(workspace, index, filters)).toEqual(
      searchChoice
        ? [expect.objectContaining({ id, kind, workspaceId: workspace.id })]
        : [],
    );
    if (coverage) {
      const incomplete = {
        ...index,
        [coverage]: coverage.endsWith("Version") ? null : false,
      };
      expect(searchWorkspaceIndex(workspace, incomplete, filters)).toEqual(
        searchChoice ? null : [],
      );
      expect(
        searchWorkspaceIndex(workspace, incomplete, {
          ...filters,
          type: "items",
        }),
      ).toEqual(
        searchChoice
          ? null
          : expect.arrayContaining([expect.objectContaining({ kind: "task" })]),
      );
    }
  },
);
