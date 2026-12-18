import { afterEach, expect, it, vi } from "@effect/vitest";
import { matchesRelation, relationMembers } from "./item-membership.ts";
import {
  ItemQuerySessionExpired,
  queryItemIndex,
  queryItems,
  relatedItems,
  searchItemIndex,
} from "./item-query.ts";
import {
  itemReadHeaders,
  itemsAccountHeader,
  type IndexedItem,
  type ItemIndex,
} from "./item-sync-contract.ts";
import { searchApi, searchLimit } from "./search-contract.ts";

afterEach(() => vi.unstubAllGlobals());

const item = (
  title: string,
  updatedAt: number,
  kind: IndexedItem["kind"] = "task",
): IndexedItem => ({
  id: crypto.randomUUID(),
  title,
  updatedAt,
  kind,
  tagIds: [],
});
const index = (...items: IndexedItem[]): ItemIndex => ({
  version: 1,
  items,
  relations: [],
});
const sourceId = "80000000-0000-4000-8000-000000000000";
const input = {
  accountId: "owner",
  sourceId,
  query: "",
  excludeIds: [],
  index: null,
  signal: new AbortController().signal,
};

it("excludes tags and views before ranking local search results", () => {
  const doc = item("Draft plan", 1, "file");
  const view = item("Draft plans", 2, "view");
  const tag = item("Draft", 3, "tag");
  const data = index(doc, view, tag);
  const empty = { query: "", tagIds: [] };
  const match = { ...empty, query: "draft" };
  for (const type of ["items", "all"] as const)
    expect(
      searchItemIndex(data, { ...match, type }).map((row) => row.id),
    ).toEqual([doc.id]);
  expect(searchItemIndex(data, { ...empty, type: "all" })).toEqual([]);
  for (const type of ["tags", "views"] as const) {
    expect(searchItemIndex(data, { ...empty, type })).toEqual([]);
    expect(searchItemIndex(data, { ...match, type })).toEqual([]);
  }
  expect(
    searchItemIndex(data, {
      ...match,
      type: "all",
      types: ["tags", "views", "files"],
    }).map(({ id }) => id),
  ).toEqual([doc.id]);
  expect(
    searchItemIndex(data, { ...match, type: "files" }).map((row) => row.id),
  ).toEqual([doc.id]);
  expect(searchItemIndex(data, { ...match, type: "tasks" })).toEqual([]);
});

it("filters words, kind and any selected tag, keeping file-first ties", () => {
  const tag = crypto.randomUUID();
  const doc = { ...item("Draft plan", 2, "file"), tagIds: [tag] };
  const task = { ...item("PLAN draft", 2), tagIds: [tag] };
  const data = index(item("Not matching", 3), task, doc, item("Draft Plan", 1));
  const filters = {
    query: "  PLAn\tDrAFt ",
    tagIds: [crypto.randomUUID(), tag],
  };
  expect(queryItemIndex(data, filters).map(({ id }) => id)).toEqual([
    doc.id,
    task.id,
  ]);
  expect(queryItemIndex(data, { ...filters, kind: "task" })).toEqual([
    { kind: task.kind, id: task.id, title: task.title, timestamp: 2 },
  ]);
  expect(queryItemIndex(data, { ...filters, relatedTo: sourceId })).toEqual([]);
});

it("resolves both ends, sorts like SQLite NOCASE and leaves Related uncapped", () => {
  const many = Array.from({ length: searchLimit }, (_, i) => item("notes", i));
  const first = {
    ...item("alpha", 1),
    id: "10000000-0000-4000-8000-000000000000",
  };
  const second = {
    ...item("Bravo", 2, "file"),
    id: "90000000-0000-4000-8000-000000000000",
  };
  const linked = [second, ...many, first];
  const data = {
    ...index(
      { ...item("Source", 4), id: sourceId },
      item("unrelated", 3),
      ...linked,
    ),
    relations: linked.map(({ id }) =>
      id < sourceId
        ? { firstId: id, secondId: sourceId }
        : { firstId: sourceId, secondId: id },
    ),
  };
  const related = relatedItems(data, sourceId);
  expect(related).toHaveLength(linked.length);
  expect(related.map(({ id }) => id)).toEqual([
    first.id,
    second.id,
    ...many.map(({ id }) => id).sort(),
  ]);
  expect(queryItemIndex(data, { relatedTo: sourceId, kind: "file" })).toEqual([
    { kind: second.kind, id: second.id, title: second.title, timestamp: 2 },
  ]);
});

it("excludes self and linked rows before limiting recent picker results locally", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const linked = item("Linked", 101);
  const self = { ...item("Source", 102), id: sourceId };
  const many = Array.from({ length: searchLimit + 1 }, (_, i) =>
    item("Draft", i),
  );
  const rows = await queryItems({
    ...input,
    index: index(self, linked, ...many),
    excludeIds: [linked.id],
  });
  expect(rows.map(({ id }) => id)).toEqual(
    many
      .slice(1)
      .reverse()
      .map(({ id }) => id),
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("applies picker kind before limiting, retaining only unlinked files locally and remotely", async () => {
  const doc = item("Launch notes", 1, "file");
  const linked = item("Launch plan", 2, "file");
  const tasks = Array.from({ length: searchLimit }, (_, index) =>
    item("Launch", index + 3),
  );
  const scoped = {
    ...input,
    query: "Launch",
    kind: "file",
    excludeIds: [linked.id],
  } as const;
  const local = await queryItems({
    ...scoped,
    index: index(...tasks, doc, linked),
  });
  expect(local.map(({ id }) => id)).toEqual([doc.id]);
  const fetch = vi.fn(async (_path: string) =>
    Response.json({
      results: [tasks[0], linked, doc].map((row) => ({
        ...row,
        timestamp: row!.updatedAt,
      })),
      mailIncomplete: false,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await queryItems(scoped)).toEqual(local);
  const params = new URL(fetch.mock.lastCall![0], "https://example.test")
    .searchParams;
  expect(Object.fromEntries(params)).toEqual({
    q: "Launch",
    type: "items",
    linkFrom: sourceId,
    linkKind: "file",
  });
});

it("offers writable relationship targets only when the workspace grant permits writes", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const access = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: false,
    writable: false,
  };
  const target = item("Launch", 1);
  const warm = index(target);
  expect(await queryItems({ ...input, access, index: warm })).toEqual([]);
  expect(await queryItems({ ...input, access })).toEqual([]);
  expect(
    await queryItems({
      ...input,
      access: { ...access, writable: true },
      index: warm,
    }),
  ).toMatchObject([{ id: target.id }]);
  expect(fetch).not.toHaveBeenCalled();
});

it("scopes cold picker searches, including projects and excluding mail", async () => {
  const project = {
    kind: "project",
    id: crypto.randomUUID(),
    title: "Project & notes",
    timestamp: 99,
  };
  const fetch = vi.fn(async (_path: string, _init: RequestInit) =>
    Response.json({
      results: [
        {
          kind: "mail",
          id: "0-0000000000001-00000000-0000-4000-8000-000000000001",
          mailboxId: "personal",
          title: "Project & notes",
          timestamp: 100,
        },
        project,
      ],
      mailIncomplete: false,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const query = "Project & notes";
  expect(await queryItems({ ...input, query })).toEqual([project]);
  const [path, init] = fetch.mock.lastCall!;
  const { pathname, searchParams } = new URL(path, "https://example.test");
  expect(pathname).toBe(searchApi);
  expect(searchParams.get("q")).toBe(query);
  expect(searchParams.get("type")).toBe("items");
  expect(searchParams.get("linkFrom")).toBe(sourceId);
  expect(init.headers).toEqual({
    ...itemReadHeaders,
    [itemsAccountHeader]: input.accountId,
  });
  expect(init.signal).toBe(input.signal);
});

it("distinguishes expired sessions from a temporary query failure", async () => {
  for (const status of [401, 403, 503]) {
    vi.stubGlobal("fetch", async () => new Response(null, { status }));
    if (status === 503)
      await expect(queryItems(input)).rejects.toThrow("Item search failed");
    else
      await expect(queryItems(input)).rejects.toBeInstanceOf(
        ItemQuerySessionExpired,
      );
  }
});

it("keeps every linked row in a collection and refreshes membership on source or index changes", () => {
  const project = item("Launch", 1, "project");
  const tasks = Array.from({ length: searchLimit + 1 }, (_, i) =>
    item("Task", i),
  );
  const data = {
    ...index(project, ...tasks),
    relations: tasks.map(({ id }) => {
      const [firstId, secondId] = [id, project.id].sort();
      return { firstId: firstId!, secondId: secondId! };
    }),
  };
  const selected = relationMembers(data, project.id);
  expect(
    tasks.every(({ id }) => matchesRelation(id, project.id, selected)),
  ).toBe(true);
  expect(relationMembers(data, project.id, selected)).toBe(selected);
  const taskId = tasks[0]!.id;
  expect(matchesRelation(project.id, taskId, selected)).toBe(false);
  expect(relationMembers(data, taskId, selected)?.ids).toEqual({
    [project.id]: true,
  });
  const cleared = { ...data, version: 2, relations: [] };
  expect(relationMembers(cleared, project.id, selected)?.ids).toEqual({});
  expect(matchesRelation(taskId, project.id, null)).toBe(false);
});

it("matches only direct neighbors and applies the relationship before the search limit", () => {
  const tagId = crypto.randomUUID();
  const source = item("Project", 1, "project");
  const direct = { ...item("Release notes", 1, "file"), tagIds: [tagId] };
  const indirect = {
    ...item("Release schedule", 500, "file"),
    tagIds: [tagId],
  };
  const data = {
    ...index(
      ...Array.from({ length: searchLimit }, (_, i) => item("Release", i + 5)),
      source,
      direct,
      indirect,
    ),
    relations: [
      { firstId: source.id, secondId: direct.id },
      { firstId: direct.id, secondId: indirect.id },
    ],
  };
  const filters = {
    query: "",
    tagIds: [],
    type: "all",
    relatedTo: source.id,
  } as const;
  expect(searchItemIndex(data, filters).map((row) => row.id)).toEqual([
    direct.id,
  ]);
  expect(
    searchItemIndex(data, {
      ...filters,
      query: "notes",
      type: "files",
      tagIds: [tagId],
    }),
  ).toHaveLength(1);
  expect(searchItemIndex(data, { ...filters, type: "tasks" })).toEqual([]);
  expect(searchItemIndex(data, { ...filters, query: "schedule" })).toEqual([]);
  expect(
    searchItemIndex(data, { ...filters, tagIds: [crypto.randomUUID()] }),
  ).toEqual([]);
  expect(
    searchItemIndex({ ...data, items: [direct, indirect] }, filters),
  ).toEqual([]);
});

it("browses saved links and keeps tag membership independent of explicit links", () => {
  const tag = item("Reference", 1, "tag");
  const link = item("https://example.org/reference", 3, "link");
  const doc = { ...item("Plan", 2, "file"), tagIds: [tag.id] };
  const data = {
    ...index(doc, tag, link),
    relations: [{ firstId: tag.id, secondId: link.id }],
  };
  const query = { query: "", tagIds: [] };
  expect(
    searchItemIndex(data, { ...query, type: "links" }).map((row) => row.id),
  ).toEqual([link.id]);
  expect(
    searchItemIndex(data, { ...query, type: "all", query: "reference" }).map(
      (row) => row.id,
    ),
  ).toEqual([link.id]);
  expect(
    queryItemIndex(data, { tagIds: [tag.id] }).map((row) => row.id),
  ).toEqual([doc.id]);
  expect(relatedItems(data, tag.id).map((row) => row.id)).toEqual([link.id]);
  expect(relatedItems(data, link.id).map((row) => row.id)).toEqual([tag.id]);
});
