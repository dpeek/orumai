import { expect, it } from "@effect/vitest";
import { embeddedDetailFor } from "./item-selection.ts";
import type { ItemKind } from "./items-contract.ts";
import * as Soup from "./soup.ts";
import type { ItemIndex, ItemSource } from "./item-sync-contract.ts";

const source = {
  workspaceId: crypto.randomUUID(),
  accessRevision: "a".repeat(32),
  initial: true,
  writable: true,
};
const shared: ItemSource = {
  ...source,
  initial: false,
  workspaceId: crypto.randomUUID(),
};
const id = crypto.randomUUID();
const item = { workspaceId: source.workspaceId, id };
const snapshotFor = (kind: ItemKind): ItemIndex => ({
  source,
  version: 1,
  items: [{ id, kind, title: "A record", tagIds: [], updatedAt: 1 }],
  relations: [],
});
const initialSoup = (snapshot: ItemIndex | null): Soup.Model => ({
  ...Soup.initial,
  sources: [source, shared],
  workspaceSync: {
    [source.workspaceId]: { source, status: "ready", progress: 1, snapshot },
  },
});
const state = (kind: ItemKind = "task") => ({
  scopedItem: null,
  searchSelection: item,
  embeddedDetail: null,
  workspaceItem: null,
  soup: initialSoup(snapshotFor(kind)),
});

it.each(["task", "file", "project", "tag", "link"] as const)(
  "opens the same %s detail from Search and a direct workspace link",
  (kind) => {
    const model = state(kind);
    const selected = embeddedDetailFor(model);
    expect(selected).toEqual({ id, kind, source });
    expect(
      embeddedDetailFor({ ...model, scopedItem: item, searchSelection: null }),
    ).toEqual(selected);
    expect(embeddedDetailFor({ ...model, embeddedDetail: selected })).toBe(
      selected,
    );
  },
);

it("keeps the active editor while its delete dialog closes, then releases it", () => {
  const model = state();
  const embeddedDetail = embeddedDetailFor(model);
  const next = {
    ...model,
    embeddedDetail,
    soup: initialSoup({ ...snapshotFor("task"), items: [] }),
  };
  expect(embeddedDetailFor(next)).toBe(embeddedDetail);
  expect(embeddedDetailFor({ ...next, searchSelection: null })).toBeNull();
});

it("does not match the same id from another workspace, even when writable", () => {
  const model = state();
  const embeddedDetail = embeddedDetailFor(model);
  const sameId = { workspaceId: shared.workspaceId, id };
  expect(
    embeddedDetailFor({ ...model, embeddedDetail, searchSelection: sameId }),
  ).toBeNull();
  expect(
    embeddedDetailFor({ ...model, scopedItem: sameId, searchSelection: null }),
  ).toBeNull();
  expect(
    embeddedDetailFor({
      ...model,
      searchSelection: { mailboxId: "personal", id },
    }),
  ).toBeNull();
  expect(embeddedDetailFor(state("view"))).toBeNull();
});

it("drops the editor when access becomes uncertain, read-only or changes revision", () => {
  const model = state();
  const embeddedDetail = embeddedDetailFor(model);
  const select = (sources: ItemSource[]) =>
    embeddedDetailFor({
      ...model,
      embeddedDetail,
      soup: { ...model.soup, sources },
    });
  expect(select([])).toBeNull();
  expect(select([{ ...source, writable: false }])).toBeNull();
  expect(select([{ ...source, accessRevision: "b".repeat(32) }])).toBeNull();
  for (const status of ["checking-access", "access-lost"] as const) {
    const workspaceSync = {
      [source.workspaceId]: {
        source,
        status,
        progress: 0,
        snapshot: snapshotFor("task"),
      },
    };
    expect(
      embeddedDetailFor({
        ...model,
        embeddedDetail,
        soup: { ...model.soup, workspaceSync },
      }),
    ).toBeNull();
  }
});

it("allows a verified direct load to resolve before the initial replica", () => {
  const model = state("file");
  const detail = {
    item: {
      ...item,
      kind: "file" as const,
      title: "Notes",
      timestamp: 1,
      workspaceName: "Personal",
    },
    initial: true,
    canEdit: true,
    description: null,
    url: null,
    related: [],
    dependsOn: [],
    blocks: [],
  };
  const cold = {
    ...model,
    soup: initialSoup(null),
    workspaceItem: { source, detail },
  };
  expect(embeddedDetailFor(cold)).toEqual({ id, kind: "file", source });
  for (const kind of ["tag", "link"] as const)
    expect(
      embeddedDetailFor({
        ...cold,
        workspaceItem: {
          source,
          detail: { ...detail, item: { ...detail.item, kind } },
        },
      }),
    ).toBeNull();
  expect(
    embeddedDetailFor({ ...cold, workspaceItem: { source: shared, detail } }),
  ).toBeNull();
  expect(
    embeddedDetailFor({
      ...cold,
      workspaceItem: { source, detail: { ...detail, canEdit: false } },
    }),
  ).toBeNull();
});

it("requires a contact detail from the selected workspace and grant", () => {
  const model = state("contact");
  expect(embeddedDetailFor(model)).toBeNull();
  const detail = {
    item: {
      ...item,
      kind: "contact" as const,
      title: "Company",
      timestamp: 1,
      workspaceName: "Personal",
    },
    initial: true,
    canEdit: true,
    contact: {
      id,
      revision: crypto.randomUUID(),
      kind: "company" as const,
      name: "Company",
      self: false,
      photo: null,
      addresses: [],
      managedAddresses: [],
    },
    description: null,
    url: null,
    related: [],
    dependsOn: [],
    blocks: [],
  };
  const opened = { ...model, workspaceItem: { source, detail } };
  const selected = embeddedDetailFor(opened);
  expect(selected).toEqual({ id, kind: "contact", source });
  expect(
    embeddedDetailFor({
      ...opened,
      searchSelection: null,
      scopedItem: item,
      soup: initialSoup(null),
    }),
  ).toEqual(selected);
  expect(
    embeddedDetailFor({
      ...opened,
      embeddedDetail: selected,
      searchSelection: { id, workspaceId: shared.workspaceId },
    }),
  ).toBeNull();
  expect(
    embeddedDetailFor({
      ...opened,
      embeddedDetail: selected,
      soup: {
        ...initialSoup(null),
        sources: [{ ...source, accessRevision: "b".repeat(32) }],
      },
    }),
  ).toBeNull();
  expect(
    embeddedDetailFor({
      ...opened,
      workspaceItem: {
        source,
        detail: { ...detail, contact: { ...detail.contact, self: true } },
      },
    }),
  ).toBeNull();
});

it("uses a complete writable workspace snapshot even when the private item has a different kind", () => {
  const model = state("project");
  const selection = { id, workspaceId: shared.workspaceId };
  const snapshot = {
    ...snapshotFor("project"),
    source: shared,
    tasksVersion: 1,
    items: [
      {
        id,
        title: "Team task",
        tagIds: [],
        updatedAt: 1,
        kind: "task" as const,
        task: {
          revision: crypto.randomUUID(),
          description: "",
          status: "not-started" as const,
          createdAt: 1,
          author: "owner" as const,
          assignee: null,
          priority: null,
          dueOn: null,
          latestRun: null,
        },
      },
    ],
  };
  const sync = {
    source: shared,
    status: "ready" as const,
    progress: 1,
    snapshot,
  };
  const soup = {
    ...model.soup,
    workspaceSync: { [shared.workspaceId]: sync },
  };
  const selected = { ...model, soup, searchSelection: selection };
  const detail = { id, kind: "task", source: shared } as const;
  expect(embeddedDetailFor(selected)).toEqual(detail);
  const native = {
    ...selected,
    searchSelection: null,
    taskSelection: selection,
  };
  expect(embeddedDetailFor(native)).toEqual(detail);
  expect(embeddedDetailFor({ ...native, taskSelection: item })).toBeNull();
  const projects = {
    ...sync,
    snapshot: { ...snapshotFor("project"), source: shared },
  };
  expect(
    embeddedDetailFor({
      ...native,
      soup: { ...soup, workspaceSync: { [shared.workspaceId]: projects } },
    }),
  ).toBeNull();
  expect(
    embeddedDetailFor({
      ...selected,
      scopedItem: selection,
      searchSelection: null,
    }),
  ).toEqual(detail);
  expect(
    embeddedDetailFor({
      ...selected,
      soup: {
        ...soup,
        workspaceSync: {
          [shared.workspaceId]: {
            ...sync,
            snapshot: { ...snapshot, tasksVersion: null },
          },
        },
      },
    }),
  ).toBeNull();
  for (const changed of [
    { ...shared, writable: false },
    { ...shared, accessRevision: "f".repeat(32) },
  ])
    expect(
      embeddedDetailFor({
        ...selected,
        embeddedDetail: detail,
        soup: { ...soup, sources: [source, changed] },
      }),
    ).toBeNull();
});
