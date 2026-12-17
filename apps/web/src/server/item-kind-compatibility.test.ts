import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { itemRelationsApi } from "../item-relations-contract.ts";
import {
  catalogItemsFormat,
  itemChangesApi,
  itemFormatOffer,
  itemCursor,
  ItemPage,
  itemPageRecords,
  itemReadHeaders,
  itemSourcesApi,
  ItemSources,
  itemsAcceptFormatHeader,
  itemsAccountHeader,
  itemsCursorHeader,
  itemsFormat,
  itemsFormatHeader,
  workspaceCatalogItemsFormat,
  workspaceItemsFormat,
} from "../item-sync-contract.ts";
import { personalViewsApi } from "../saved-views-contract.ts";
import {
  SearchResponse,
  searchApi,
  workspaceItemApi,
} from "../search-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

vi.mock("../items-contract.ts", async (importOriginal) => {
  const items = await importOriginal<typeof import("../items-contract.ts")>();
  const { Schema } = await import("effect");
  const itemKinds = [...items.itemKinds, "synthetic"];
  return {
    ...items,
    itemKinds,
    itemCatalog: {
      ...items.itemCatalog,
      synthetic: {
        ...items.itemCatalog.tag,
        search: "synthetic",
        searchChoice: true,
      },
    },
    ItemSummary: Schema.Struct({
      ...items.ItemSummary.fields,
      kind: Schema.Literals(itemKinds),
    }),
  };
});

const id = (n: number) =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const decodePage = Schema.decodeUnknownSync(ItemPage);
const decodeSearch = Schema.decodeUnknownSync(SearchResponse);

it("negotiates catalog reads while keeping additional kinds and both ends of their changes out of old responses", async () => {
  using sqlite = new Database(":memory:");
  const { cookies, request, signIn } = await setupWorker(sqlite);
  const headers = {
    cookie: cookies(await signIn(password)),
    [itemsAccountHeader]: "owner",
  };
  const shared = id(900);
  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', 'Shared')",
    [shared],
  );
  const sources = Schema.decodeUnknownSync(ItemSources)(
    await (await request(itemSourcesApi, { headers })).json(),
  );
  const initial = sources.find((source) => source.initial)!;
  const tag = id(1);
  const newer = id(2);
  const duplicate = id(3);
  const edit = 2 * itemPageRecords + 20;

  const add = (
    workspace: string,
    key: string,
    kind: string,
    version: number,
  ) => {
    sqlite.run(
      "INSERT INTO workspace_items VALUES (?, ?, ?, 'Fixture', ?, 1, 1)",
      [workspace, key, kind, id(901)],
    );
    sqlite.run(
      `INSERT INTO workspace_item_changes (workspace_id, resource, id, version)
       VALUES (?, 'item', ?, ?)
       ON CONFLICT (workspace_id, resource, id, second_id)
       DO UPDATE SET version = excluded.version`,
      [workspace, key, version],
    );
    if (kind !== "tag")
      sqlite.run(
        "INSERT INTO workspace_item_changes VALUES (?, 'kind', ?, ?, ?)",
        [workspace, key, kind, version + 1],
      );
  };
  sqlite.run(
    "INSERT INTO tags (account_id, id, name, name_key) VALUES ('owner', ?, 'Fixture', 'fixture')",
    [tag],
  );
  sqlite.run(
    "UPDATE workspace_item_changes SET version = ? WHERE workspace_id = ? AND resource = 'item' AND id = ?",
    [edit, initial.workspaceId, tag],
  );
  add(initial.workspaceId, newer, "synthetic", 4);
  add(initial.workspaceId, duplicate, "synthetic", 6);
  add(shared, duplicate, "tag", 500);
  for (let n = 0; n < itemPageRecords + 1; n++)
    add(initial.workspaceId, id(20 + n), "synthetic", 8 + 2 * n);

  sqlite.run("INSERT INTO workspace_item_relations VALUES (?, ?, ?)", [
    initial.workspaceId,
    tag,
    newer,
  ]);
  sqlite.run(
    "INSERT INTO workspace_item_changes (workspace_id, resource, id, second_id, version) VALUES (?, 'related', ?, ?, 3)",
    [initial.workspaceId, tag, newer],
  );

  const feed = async (after: number, workspace: boolean, catalog: boolean) => {
    const response = await request(
      `${itemChangesApi}?after=${workspace ? itemCursor(initial, after) : after}`,
      {
        headers: {
          ...headers,
          [itemsFormatHeader]: workspace ? workspaceItemsFormat : itemsFormat,
          ...(catalog
            ? {
                [itemsAcceptFormatHeader]: itemFormatOffer(
                  workspace ? workspaceCatalogItemsFormat : catalogItemsFormat,
                ),
              }
            : {}),
          ...(workspace ? { [workspaceIdHeader]: initial.workspaceId } : {}),
        },
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get(itemsFormatHeader)).toBe(
      workspace
        ? catalog
          ? workspaceCatalogItemsFormat
          : workspaceItemsFormat
        : catalog
          ? catalogItemsFormat
          : itemsFormat,
    );
    const page = decodePage(await response.json());
    if (workspace)
      expect(response.headers.get(itemsCursorHeader)).toBe(
        itemCursor(initial, page.version),
      );
    return page;
  };
  for (const scoped of [false, true]) {
    const old = await feed(0, scoped, false);
    expect(old).toMatchObject({
      more: false,
      version: edit,
      changes: [{ kind: "item", id: tag, value: { kind: "tag" } }],
    });
    expect(old.changes).toHaveLength(1);
    const first = await feed(0, scoped, true);
    expect(first.more).toBe(true);
    expect(first.changes.slice(0, 2)).toMatchObject([
      { kind: "related", firstId: tag, secondId: newer, linked: true },
      { kind: "item", id: newer, value: { kind: "synthetic" } },
    ]);
    expect(first.changes).toHaveLength(itemPageRecords);
    expect(
      (await feed(first.version, scoped, true)).changes.at(-1),
    ).toMatchObject({ id: tag });
  }

  const read = (path: string, catalog = false) =>
    request(path, {
      headers: { ...headers, ...(catalog ? itemReadHeaders : {}) },
    });
  const search = async (params: string, catalog = false) =>
    decodeSearch(await (await read(`${searchApi}?${params}`, catalog)).json());
  const scoped = `workspace=${initial.workspaceId}`;
  const savedQuery = "q=Fixture&type=all";
  const old = await search(`${savedQuery}&workspace=all`);
  expect(old).toMatchObject({ results: [], groups: [], total: 0 });
  const tags = await search("q=Fixture&type=tag-choices&workspace=all");
  expect(tags.results.map(({ id }) => id).sort()).toEqual([tag, duplicate]);
  expect(tags.groups).toEqual(
    expect.arrayContaining([
      { workspaceId: initial.workspaceId, count: 1 },
      { workspaceId: shared, count: 1 },
    ]),
  );
  expect((await search(`${savedQuery}&${scoped}`, true)).groups).toEqual([
    { workspaceId: initial.workspaceId, count: itemPageRecords + 3 },
  ]);
  expect((await search(savedQuery)).results).toEqual([]);
  const staleOffer = await request(`${itemChangesApi}?after=0`, {
    headers: {
      ...headers,
      [itemsFormatHeader]: itemsFormat,
      [itemsAcceptFormatHeader]: `${catalogItemsFormat}:file,link,project,tag,task,view`,
    },
  });
  expect(staleOffer.headers.get(itemsFormatHeader)).toBe(itemsFormat);
  expect(decodePage(await staleOffer.json())).toEqual(
    await feed(0, false, false),
  );
  expect(
    (await search(`type=items&${scoped}&linkFrom=${newer}`)).results,
  ).toEqual([]);
  expect((await search(`type=items&linkFrom=${newer}`)).results).toEqual([]);
  expect(
    (
      await search(
        `type=items&${scoped}&workspaceRelated=${initial.workspaceId}/${newer}`,
      )
    ).results,
  ).toEqual([]);
  expect(
    (
      await search(
        `type=items&${scoped}&workspaceRelated=${initial.workspaceId}/${newer}`,
        true,
      )
    ).results,
  ).toEqual([]);

  expect(
    (await read(workspaceItemApi(initial.workspaceId, newer))).status,
  ).toBe(404);
  expect(
    await (await read(workspaceItemApi(initial.workspaceId, tag))).json(),
  ).toMatchObject({ related: [] });
  expect(
    await (await read(workspaceItemApi(initial.workspaceId, tag), true)).json(),
  ).toMatchObject({ related: [{ id: newer }] });
  expect(await (await read(itemRelationsApi(tag))).json()).toEqual([]);
  expect(await (await read(itemRelationsApi(tag), true)).json()).toMatchObject([
    { id: newer },
  ]);

  const definition = {
    source: "search",
    query: { type: "synthetic", query: "", tagIds: [], workspaceIds: [] },
    layout: "list",
    grouped: false,
    sort: "default",
    columns: ["title"],
  };
  const relatedDefinition = {
    ...definition,
    query: {
      ...definition.query,
      type: "all",
      workspaceRelated: { workspaceId: initial.workspaceId, id: newer },
    },
  };
  for (const [key, saved] of [
    [id(902), definition],
    [id(904), relatedDefinition],
  ] as const)
    sqlite.run(
      `INSERT INTO personal_views (account_id, id, name, definition, revision, created_at, updated_at)
       VALUES ('owner', ?, 'Fixture', ?, ?, 1, 1)`,
      [key, JSON.stringify(saved), id(903)],
    );
  expect(await (await read(personalViewsApi)).json()).toEqual([]);
  expect(await (await read(personalViewsApi, true)).json()).toMatchObject([
    { definition },
    { definition: relatedDefinition },
  ]);

  sqlite.run("DELETE FROM workspace_items WHERE workspace_id = ? AND id = ?", [
    initial.workspaceId,
    newer,
  ]);
  sqlite.run(
    "UPDATE workspace_item_changes SET version = ? WHERE workspace_id = ? AND id = ? AND resource = 'item'",
    [edit + 1, initial.workspaceId, newer],
  );
  sqlite.run(
    "UPDATE workspace_item_changes SET version = ? WHERE workspace_id = ? AND second_id = ?",
    [edit + 2, initial.workspaceId, newer],
  );
  for (const workspace of [false, true]) {
    expect(await feed(edit, workspace, false)).toEqual({
      version: edit,
      more: false,
      changes: [],
    });
    expect((await feed(edit, workspace, true)).changes).toEqual([
      { kind: "item", id: newer, value: null },
      { kind: "related", firstId: tag, secondId: newer, linked: false },
    ]);
  }
  expect(await (await read(personalViewsApi)).json()).toEqual([]);

  const wrongCursor = await request(
    `${itemChangesApi}?after=${itemCursor(initial, 0)}`,
    {
      headers: { ...headers, [itemsFormatHeader]: catalogItemsFormat },
    },
  );
  expect(wrongCursor.status).toBe(400);
  const wrongScope = await request(
    `${itemChangesApi}?after=${itemCursor(initial, 0)}`,
    {
      headers: {
        ...headers,
        [itemsFormatHeader]: workspaceCatalogItemsFormat,
        [workspaceIdHeader]: shared,
      },
    },
  );
  expect(wrongScope.status).toBe(409);
});
