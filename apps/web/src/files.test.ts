import { expect, it } from "@effect/vitest";
import { vi } from "vitest";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const menu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    Dialog,
    DropdownMenu:
      await import("../../../packages/ui/src/dropdown-menu-state.ts"),
    ItemActionMenu: {
      ...menu,
      create: () => ({ update: menu.createUpdate() }),
    },
  };
});
import { type StoredFile } from "./files-contract.ts";
import * as CollectionView from "./collection-view.ts";
import {
  fileListScope,
  fileTagGroups,
  reconcileFileFilters,
} from "./file-list-workspaces.ts";
import { filesFromItems } from "./item-files.ts";
import type { ItemIndex, ItemSource } from "./item-sync-contract.ts";
import * as Files from "./files.ts";
import * as RelationFilter from "./relation-filter.ts";
import * as Soup from "./soup.ts";

const accountId = "fixture";
const original: StoredFile = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  name: "Fixture",
  authored: true,
  size: 5,
  mediaType: "text/markdown",
  createdAt: 1,
  updatedAt: 1,
  tagIds: [],
  previewType: null,
};
const updated = { ...original, revision: crypto.randomUUID(), name: "Updated" };
const { Message } = Files;
const replica = (model: Files.Model, version: number, files: StoredFile[]) =>
  Files.update(
    model,
    Message.IndexChanged({ accountId, index: { version, files, tags: [] } }),
  );
const open = () =>
  replica(
    {
      ...Files.initial,
      session: { id: crypto.randomUUID(), accountId },
      selectedId: original.id,
    },
    1,
    [original],
  ).model;

it("loads and saves an embedded document without changing the Files collection", () => {
  const collection = {
    category: "image" as const,
    relatedTo: crypto.randomUUID(),
    collectionView: { ...CollectionView.initial, grouped: true },
  };
  const current = replica(
    {
      ...Files.initial,
      session: { id: crypto.randomUUID(), accountId },
      ...collection,
    },
    1,
    [original],
  ).model;
  const opened = Files.update(
    current,
    Message.OpenedDetail({ id: original.id }),
  ).model;
  expect(opened).toMatchObject(collection);
  expect(opened.request?.operation).toMatchObject({
    _tag: "ReadDocument",
    id: original.id,
  });
  const loaded = Files.update(
    opened,
    Message.LookedUpDocument({
      request: opened.request!.id,
      markdown: "Initial",
    }),
  ).model;
  const edited = Files.update(
    loaded,
    Message.EditedDocument({
      id: original.id,
      field: "markdown",
      value: "Edits",
    }),
  ).model;
  const left = Files.update(edited, Message.LeftDetail());
  expect(left.model).toMatchObject({ ...collection, selectedId: null });
  expect(left.model.request?.operation).toMatchObject({
    _tag: "SaveDocument",
    id: original.id,
    input: { revision: original.revision, markdown: "Edits" },
  });
  expect(left).not.toHaveProperty("outMessage");
  const latest = { file: updated, markdown: "Remote" };
  const conflict = Files.update(
    left.model,
    Message.DocumentSaved({
      request: left.model.request!.id,
      document: latest,
      conflict: true,
    }),
  ).model;
  const reopened = Files.update(
    conflict,
    Message.OpenedDetail({ id: original.id }),
  ).model;
  expect(reopened.documents[original.id]).toMatchObject({
    markdown: "Edits",
    latest,
  });
  expect(Files.hasUnsavedSelectedFile(reopened)).toBe(true);
  expect(reopened.request).toBeNull();
});

it("ignores late reads after switching embedded document editors", () => {
  const other = { ...original, id: crypto.randomUUID(), name: "Other" };
  const first = replica(open(), 2, [original, other]).model;
  const next = Files.update(
    first,
    Message.OpenedDetail({ id: other.id }),
  ).model;
  expect(next.request?.operation).toMatchObject({
    _tag: "ReadDocument",
    id: other.id,
  });
  const late = Files.update(
    next,
    Message.DocumentLoaded({
      request: first.request!.id,
      document: { file: original, markdown: "Late" },
    }),
  ).model;
  expect(late.documents).toEqual({});
  expect(late.request).toEqual(next.request);
  expect(late.selectedId).toBe(other.id);
});

it("keeps a file deletion open while it is pending or failed and navigates after closing", () => {
  const file = { ...original, authored: false };
  const selected = replica(
    {
      ...Files.initial,
      session: { id: crypto.randomUUID(), accountId },
      selectedId: file.id,
    },
    1,
    [file],
  ).model;
  const opened = Files.update(selected, Message.RequestedDelete()).model;
  const pending = Files.update(opened, Message.ConfirmedDelete()).model;
  expect(Files.update(pending, Message.DismissedDeleteDialog()).model).toBe(
    pending,
  );

  const failed = Files.update(
    pending,
    Message.Failed({ request: pending.request!.id, error: "Try again" }),
  ).model;
  expect(failed.deleteDialogOpen).toBe(true);
  expect(failed.deletion?.error).toBe("Try again");

  const retry = Files.update(failed, Message.ConfirmedDelete()).model;
  const deleted = Files.update(
    retry,
    Message.Deleted({ request: retry.request!.id, id: file.id }),
  );
  expect(deleted.model.deleteDialogOpen).toBe(false);
  expect(deleted.model.deletion?.completed).toBe(true);
  expect(deleted).not.toHaveProperty("outMessage");

  const closed = Files.update(deleted.model, Message.ClosedDeleteDialog());
  expect(closed.model.deletion).toBeNull();
  expect(closed).toMatchObject({
    outMessage: { _tag: "OpenList", mode: "replace" },
  });
});

const view = (model: Files.Model, message: CollectionView.Message) =>
  Files.update(model, Message.GotCollectionView({ message })).model;

it("restores a saved file view without replacing a selection or dropping a missing tag filter", () => {
  const tag = { id: crypto.randomUUID(), name: "Docs" };
  const saved = {
    source: "files",
    query: { category: "document", tagFilter: tag.id },
    layout: "table",
    sort: "updated",
    grouped: true,
    columns: ["name", "type"],
  } as const;
  const current = open();
  const restored = Files.applyView(
    {
      ...current,
      index: { ...current.index!, tags: [tag] },
    },
    saved,
  );
  expect(restored.selectedId).toBe(original.id);
  expect(Files.definition(restored)).toEqual(saved);
  expect(Files.definition(Files.applyView(current, saved))).toEqual(saved);
  expect(Files.applyView(Files.initial, saved).tagFilter).toBe(tag.id);
  const changed = (key: string, visible: boolean) =>
    CollectionView.Message.ChangedColumn({ key, visible });
  const hidden = view(restored, changed("type", false));
  expect(Files.definition(hidden).columns).toEqual(["name"]);
  const shown = view(
    view(hidden, changed("updated", true)),
    changed("type", true),
  );
  expect(Files.definition(shown).columns).toEqual(["name", "type", "updated"]);
});

it("keeps file presentation across navigation and closes menus when the list is hidden", () => {
  const { SelectedLayout, SelectedSort, ChangedGrouping, ChangedOpen } =
    CollectionView.Message;
  expect(Files.initial.collectionView).toMatchObject({
    layout: "list",
    sort: "default",
    grouped: false,
    open: false,
  });
  const table = view(Files.initial, SelectedLayout({ layout: "table" }));
  const sorted = view(table, SelectedSort({ sort: "updated" }));
  const grouped = view(sorted, ChangedGrouping({ grouped: true }));
  const opened = view(grouped, ChangedOpen({ open: true }));
  expect(opened.collectionView.open).toBe(true);
  const preferences = {
    layout: "table",
    sort: "updated",
    grouped: true,
    open: false,
    hiddenColumns: [],
  };
  const category = Files.update(
    opened,
    Message.Opened({
      category: "document",
      id: null,
      refresh: false,
    }),
  ).model;
  expect(category.collectionView).toEqual(preferences);
  expect(Files.update(opened, Message.Left()).model.collectionView).toEqual(
    preferences,
  );
  expect(
    Files.update(opened, Message.Unmounted()).model.collectionView,
  ).toEqual(preferences);
  const narrow = Files.update(
    { ...opened, layout: { wide: true, split: true }, selectedId: original.id },
    Message.ChangedLayoutWidth({ wide: false }),
  ).model;
  expect(narrow.collectionView).toEqual(preferences);
  expect(narrow.selectedId).toBe(original.id);
});

it("orders file views by name or update time without changing the date-added order", () => {
  const first = { ...original, id: "1", name: "notes", updatedAt: 2 };
  const second = { ...original, id: "2", name: "Notes", updatedAt: 2 };
  const third = { ...original, id: "3", name: "archive", updatedAt: 3 };
  const rows = [second, first, third];
  expect(Files.fileOrder.default).toBeUndefined();
  expect(rows.toSorted(Files.fileOrder.title)).toEqual([third, first, second]);
  expect(rows.toSorted(Files.fileOrder.updated)).toEqual([
    third,
    second,
    first,
  ]);
  expect(rows).toEqual([second, first, third]);
});

it("retains the selected file and tag when grouping a filtered table", () => {
  const tagFilter = crypto.randomUUID();
  const selected = {
    ...Files.initial,
    selectedId: original.id,
    tagFilter,
    layout: { wide: true, split: true },
  };
  const filtered = Files.update(
    selected,
    Message.ChangedFilterMenu({ open: true }),
  ).model;
  const opened = view(
    filtered,
    CollectionView.Message.ChangedOpen({ open: true }),
  );
  expect(opened.filterMenu.isOpen).toBe(false);
  const table = view(
    opened,
    CollectionView.Message.SelectedLayout({ layout: "table" }),
  );
  const grouped = view(
    table,
    CollectionView.Message.ChangedGrouping({ grouped: true }),
  );
  const next = Files.update(
    grouped,
    Message.ChangedFilterMenu({ open: true }),
  ).model;
  expect(next).toMatchObject({
    selectedId: original.id,
    tagFilter,
    filterMenu: { isOpen: true },
    collectionView: { grouped: true, layout: "table", open: false },
  });
});

it("combines category and tag filters using stored file metadata", () => {
  const tag = crypto.randomUUID();
  const upload = { ...original, authored: false, tagIds: [tag] };
  const files: StoredFile[] = [
    original,
    {
      ...upload,
      mediaType: "application/octet-stream",
      previewType: "image/png",
    },
    { ...upload, mediaType: "image/svg+xml" },
    { ...upload, mediaType: "application/pdf" },
    { ...upload, mediaType: "text/plain" },
    { ...upload, mediaType: "application/msword" },
    { ...upload, mediaType: "application/zip" },
  ];
  const images = { category: "image", tagFilter: tag } as const;
  const documents = { category: "document", tagFilter: null } as const;
  expect(files.filter((file) => Files.matchesFileFilter(file, images))).toEqual(
    files.slice(1, 3),
  );
  expect(
    files.filter((file) => Files.matchesFileFilter(file, documents)),
  ).toEqual([original, ...files.slice(3, 6)]);
  expect(
    files.filter((file) =>
      Files.matchesFileFilter(file, { ...documents, tagFilter: tag }),
    ),
  ).toEqual(files.slice(3, 6));
  expect(Files.fileType(upload)).toBe("document");
});

it("ignores late cache and HTTP results after a revision changes or a file is deleted", () => {
  const first = open();
  const request = first.request!.id;
  const newer = replica(first, 2, [updated]).model;
  expect(newer.request?.id).not.toBe(request);
  expect(
    Files.update(newer, Message.LookedUpDocument({ request, markdown: "Old" }))
      .model,
  ).toBe(newer);
  expect(
    Files.update(
      newer,
      Message.DocumentLoaded({
        request,
        document: { file: original, markdown: "Old" },
      }),
    ).model,
  ).toBe(newer);

  const deleted = replica(newer, 3, []).model;
  const late = Files.update(
    deleted,
    Message.DocumentLoaded({
      request: newer.request!.id,
      document: { file: updated, markdown: "Also old" },
    }),
  );
  expect(late.model.index?.files).toEqual([]);
  expect(late.model.documents).toEqual({});
});

it("starts a fresh lookup for a new revision after an unavailable body", () => {
  const first = open();
  const failed = Files.update(
    first,
    Message.Failed({ request: first.request!.id, error: "Unavailable" }),
  ).model;
  expect(Files.documentLoadFailed(failed, original)).toBe(true);
  const newer = replica(failed, 2, [updated]).model;
  expect(newer.documentLoadFailed).toBeNull();
  const cached = Files.update(
    newer,
    Message.LookedUpDocument({ request: newer.request!.id, markdown: "" }),
  );
  expect(cached.model.documents[original.id]?.saved).toEqual({
    file: updated,
    markdown: "",
  });
  expect(cached.commands).toBeUndefined();
});

it("keeps an editable draft when a different revision arrives and applies the existing conflict workflow", () => {
  const first = open();
  const loaded = Files.update(
    first,
    Message.LookedUpDocument({
      request: first.request!.id,
      markdown: "Original",
    }),
  ).model;
  const edited = Files.update(
    loaded,
    Message.EditedDocument({
      id: original.id,
      field: "markdown",
      value: "My draft",
    }),
  ).model;
  const newer = replica(edited, 2, [updated]).model;
  expect(newer.documents[original.id]?.markdown).toBe("My draft");
  expect(newer.request).toBeNull();
  const saving = Files.update(
    newer,
    Message.BlurredDocument({ id: original.id }),
  ).model;
  expect(saving.request?.operation).toMatchObject({
    _tag: "SaveDocument",
    input: { revision: original.revision, markdown: "My draft" },
  });
  const document = { file: updated, markdown: "Other change" };
  const conflict = Files.update(
    saving,
    Message.DocumentSaved({
      request: saving.request!.id,
      conflict: true,
      document,
    }),
  ).model;
  expect(conflict.documents[original.id]).toMatchObject({
    markdown: "My draft",
    latest: document,
  });
});

it("keeps the Related to source in file views and fails closed until its current links are known", () => {
  const source = crypto.randomUUID();
  const tag = crypto.randomUUID();
  const document = { ...original, tagIds: [tag] };
  const filtered = Files.update(
    open(),
    Message.SelectedRelation({ id: source }),
  ).model;
  const saved = Files.definition(filtered);
  expect(saved.query.relatedTo).toBe(source);
  expect(Files.applyView(open(), saved).relatedTo).toBe(source);
  expect(Files.matchesFileFilter(document, filtered)).toBe(false);
  const related = {
    ...filtered,
    relationMembers: {
      source,
      version: 1,
      ids: { [document.id]: true as const },
    },
  };
  expect(Files.matchesFileFilter(document, related)).toBe(true);
  expect(
    Files.matchesFileFilter(document, { ...related, category: "image" }),
  ).toBe(false);
  expect(
    Files.matchesFileFilter(document, {
      ...related,
      tagFilter: crypto.randomUUID(),
    }),
  ).toBe(false);
  expect(
    Files.matchesFileFilter(document, {
      ...related,
      relatedTo: crypto.randomUUID(),
    }),
  ).toBe(false);
  const cleared = Files.update(
    related,
    Message.SelectedRelation({ id: null }),
  ).model;
  expect(Files.definition(cleared)).toEqual(Files.definition(open()));
  expect(Files.matchesFileFilter(original, cleared)).toBe(true);
});

it("waits for the shared index when creating a document and keeps its draft across updates", () => {
  const session = { accountId, id: crypto.randomUUID() };
  const opening = Files.update(
    { ...Files.initial, session },
    Message.OpenedCreate(),
  );
  expect(opening.commands).toBeUndefined();
  expect(opening.model.request).toBeNull();
  const draft = Files.update(
    opening.model,
    Message.EditedCreation({ field: "markdown", value: "Unsaved text" }),
  ).model;
  const after = replica(draft, 2, [original]).model;
  expect(after.creation?.markdown).toBe("Unsaved text");
  expect(after.index?.files).toEqual([original]);
});

it("holds an upload through an older download and accepts a later confirmed rename", () => {
  const session = { accountId, id: crypto.randomUUID() };
  const start = replica({ ...Files.initial, session }, 1, []).model;
  const pending = Files.update(
    start,
    Message.PickedFile({ selected: true }),
  ).model;
  const loading = replica(pending, 2, []).model;
  expect(loading.request).toEqual(pending.request);
  const upload = { ...original, authored: false };
  const saved = Files.update(
    loading,
    Message.Uploaded({
      request: pending.request!.id,
      file: upload,
      filesVersion: 4,
    }),
  ).model;
  expect(saved.index?.files).toEqual([upload]);
  const older = replica(saved, 3, []).model;
  expect(older.index?.files).toEqual([upload]);
  const renamed = { ...upload, name: "Later", revision: crypto.randomUUID() };
  expect(replica(older, 5, [renamed]).model.index?.files).toEqual([renamed]);
});

it("uses a confirmed snapshot that arrived before the write response", () => {
  const session = { accountId, id: crypto.randomUUID() };
  const start = replica({ ...Files.initial, session }, 1, []).model;
  const pending = Files.update(
    start,
    Message.PickedFile({ selected: true }),
  ).model;
  const upload = { ...original, authored: false };
  const newer = {
    ...upload,
    name: "Changed in another tab",
    revision: crypto.randomUUID(),
  };
  const index = { version: 4, files: [newer], tags: [] };
  const confirmed = replica(pending, 4, [newer]).model;
  const saved = Files.update(
    confirmed,
    Message.Uploaded({
      request: pending.request!.id,
      file: upload,
      filesVersion: 3,
    }),
    index,
  );
  expect(saved.model.index?.files).toEqual([newer]);
  expect(saved.model.index?.version).toBe(4);
});

it("scopes native file categories and keeps duplicate IDs and tags in their workspace", () => {
  const model = { ...open(), category: "document" as const };
  const mine = {
    id: crypto.randomUUID(),
    name: "Mine",
    initial: true,
    index: model.index,
  };
  const tag = { id: crypto.randomUUID(), name: "Shared tag" };
  const shared = {
    ...original,
    name: "Team doc",
    createdAt: 2,
    tagIds: [tag.id],
  };
  const image = {
    ...original,
    id: crypto.randomUUID(),
    authored: false,
    name: "Example.png",
    mediaType: "image/png",
  };
  const team = {
    id: crypto.randomUUID(),
    name: "Team",
    initial: false,
    index: { files: [shared, image], tags: [tag], version: 1 },
  };
  const rows = Files.categoryRows(model, [mine, team]);
  expect(rows.map((row) => [row.name, row.workspaceName])).toEqual([
    ["Team doc", "Team"],
    ["Fixture", "Mine"],
  ]);
  expect(rows[0]?.workspaceId).toBe(team.id);
  expect(rows[0]?.workspaceTags?.get(tag.id)).toBe(tag.name);
  expect(rows[1]?.workspaceId).toBeUndefined();
  expect(
    Files.categoryRows({ ...model, category: "image" }, [team]).map((row) => [
      row.name,
      row.workspaceName,
    ]),
  ).toEqual([["Example.png", undefined]]);
  expect(Files.categoryRows({ ...model, tagFilter: tag.id }, [team])).toEqual(
    [],
  );
  expect(Files.categoryRows(model, [])).toEqual([]);
  expect(Files.selectedFile(model)).toStrictEqual(original);
});

const personal: ItemSource = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  accessRevision: "a".repeat(32),
  name: "Personal",
  initial: true,
};
const shared: ItemSource = {
  ...personal,
  workspaceId: "00000000-0000-4000-8000-000000000002",
  name: "Team",
  initial: false,
  writable: false,
};
const sharedTag = crypto.randomUUID();
const sharedImage = crypto.randomUUID();
const itemSnapshot = (source: ItemSource): ItemIndex => ({
  source,
  version: 1,
  filesVersion: 1,
  items: [
    { id: sharedTag, kind: "tag", title: "Review", tagIds: [], updatedAt: 1 },
    {
      id: original.id,
      kind: "file",
      title: "Checklist",
      tagIds: [sharedTag],
      updatedAt: 1,
      file: original,
    },
    {
      id: sharedImage,
      kind: "file",
      title: "Mockup",
      tagIds: [sharedTag],
      updatedAt: 1,
      file: { ...original, authored: false, mediaType: "image/png" },
    },
  ],
  relations: [
    { firstId: sharedTag, secondId: original.id },
    { firstId: sharedTag, secondId: sharedImage },
  ],
});
const setSync = (
  soup: Soup.Model,
  source: ItemSource,
  status: "ready" | "unavailable" | "syncing" | "access-lost",
  snapshot = itemSnapshot(source),
) => Soup.receive(soup, { source, status, snapshot, progress: 0 });
const fileFixture = () => {
  const index = itemSnapshot(personal);
  const soup = setSync(
    setSync(
      Soup.receive(Soup.initial, { sources: [personal, shared] }),
      personal,
      "ready",
      index,
    ),
    shared,
    "ready",
  );
  const files = {
    ...Files.initial,
    category: "document" as const,
    index: filesFromItems(index),
  };
  return { soup, files };
};

it("binds tag and relationship choices to exact workspaces and orders tied rows consistently", () => {
  const { soup, files } = fileFixture();
  const scope = fileListScope(files, soup, null, false);
  const rows = Files.categoryRows(files, scope.workspaces);
  expect(rows.map(({ workspaceName }) => workspaceName)).toEqual([
    "Personal",
    "Team",
  ]);
  expect(rows.map(({ id }) => id)).toEqual([original.id, original.id]);
  expect(Files.categoryRows(files, [...scope.workspaces].reverse())).toEqual(
    rows,
  );
  for (const compare of [Files.fileOrder.title, Files.fileOrder.updated])
    expect([...rows].reverse().sort(compare)).toEqual(rows);
  expect(
    fileTagGroups(scope).map(({ label, tags }) => [label, tags[0]?.id]),
  ).toEqual([
    ["Personal", sharedTag],
    ["Team", sharedTag],
  ]);
  const choices = RelationFilter.workspaceChoices(
    scope.workspaces.map(({ items, ...workspace }) => ({
      ...workspace,
      index: items,
    })),
    "Review",
  );
  expect(choices.items.map(({ id, workspaceId }) => [id, workspaceId])).toEqual(
    [
      [sharedTag, undefined],
      [sharedTag, shared.workspaceId],
    ],
  );
  const tagged = Files.update(
    files,
    Message.SelectedTagFilter({
      value: sharedTag,
      source: shared,
    }),
  ).model;
  const related = Files.update(
    tagged,
    Message.SelectedRelation({
      id: sharedTag,
      source: shared,
    }),
  ).model;
  for (const ids of [null, [shared.workspaceId]]) {
    for (const model of [tagged, related]) {
      const active = fileListScope(model, soup, ids, false);
      const current = reconcileFileFilters(model, active, false);
      expect(
        Files.categoryRows(current, active.workspaces).map(
          ({ workspaceId }) => workspaceId,
        ),
      ).toEqual([shared.workspaceId]);
      expect(
        Files.categoryRows(
          { ...current, category: "image" },
          active.workspaces,
        ).map(({ id }) => id),
      ).toEqual([sharedImage]);
      expect(
        Files.categoryRows(current, active.workspaces, new Set([original.id])),
      ).toEqual([]);
    }
  }
  const saved = Files.definition(related);
  expect(saved.query).toEqual({
    category: "document",
    tagFilter: null,
    workspaceTag: { workspaceId: shared.workspaceId, id: sharedTag },
    workspaceRelated: { workspaceId: shared.workspaceId, id: sharedTag },
  });
  const reopened = Files.applyView(files, saved);
  const reopenedScope = fileListScope(reopened, soup, null, false);
  expect(
    Files.categoryRows(
      reconcileFileFilters(reopened, reopenedScope, true),
      reopenedScope.workspaces,
    ).map(({ workspaceId }) => workspaceId),
  ).toEqual([shared.workspaceId]);
  const revoked = fileListScope(
    reopened,
    setSync(soup, shared, "access-lost"),
    null,
    false,
  );
  const blocked = reconcileFileFilters(reopened, revoked, true);
  expect(Files.categoryRows(blocked, revoked.workspaces)).toEqual([]);
  expect(Files.definition(blocked)).toEqual(saved);
  const legacy = Files.applyView(related, {
    ...Files.definition(files),
    query: { category: "document", tagFilter: sharedTag, relatedTo: sharedTag },
  });
  const legacyScope = fileListScope(legacy, soup, null, true);
  const restored = reconcileFileFilters(legacy, legacyScope, true);
  expect(Files.categoryRows(restored, legacyScope.workspaces)).toEqual(
    files.index?.files.filter(({ id }) => id === original.id),
  );
  expect(Files.definition(restored).query).toEqual({
    category: "document",
    tagFilter: sharedTag,
    relatedTo: sharedTag,
  });
});

it("keeps available rows during sync and incomplete coverage, and updates membership at the same cursor", () => {
  const { soup, files } = fileFixture();
  const incomplete = {
    ...itemSnapshot(shared),
    tagsComplete: false,
    filesVersion: null,
  };
  const partial = fileListScope(
    files,
    setSync(soup, shared, "ready", incomplete),
    null,
    false,
  );
  expect(partial.unavailable).toEqual(["Team"]);
  expect(Files.categoryRows(files, partial.workspaces)).toHaveLength(2);
  expect(filesFromItems(incomplete)).toBeNull();
  const loading = fileListScope(
    files,
    Soup.receive(soup, {
      source: shared,
      status: "syncing",
      snapshot: null,
      progress: 0,
    }),
    null,
    false,
  );
  expect(loading.loading).toBe(true);
  expect(Files.categoryRows(files, loading.workspaces)).toHaveLength(1);
  const related = { ...files, relatedTo: sharedTag, relationSource: shared };
  const before = reconcileFileFilters(related, partial, false);
  expect(Files.categoryRows(before, partial.workspaces)).toHaveLength(1);
  const removed = setSync(soup, shared, "ready", {
    ...incomplete,
    relations: [],
  });
  const next = fileListScope(before, removed, null, false);
  expect(
    Files.categoryRows(
      reconcileFileFilters(before, next, false),
      next.workspaces,
    ),
  ).toEqual([]);
});

it("drops revoked rows, choices and filters and ignores a late snapshot from a retired grant", () => {
  const { soup, files } = fileFixture();
  const filtered = {
    ...files,
    tagFilter: sharedTag,
    tagSource: shared,
    relatedTo: sharedTag,
    relationSource: shared,
  };
  const lost = setSync(soup, shared, "access-lost");
  const revoked = fileListScope(filtered, lost, null, false);
  const current = reconcileFileFilters(filtered, revoked, false);
  expect(current).toMatchObject({
    tagFilter: null,
    tagSource: null,
    relatedTo: null,
    relationSource: null,
    relationMembers: null,
  });
  expect(fileTagGroups(revoked).map(({ id }) => id)).toEqual([
    personal.workspaceId,
  ]);
  expect(Files.categoryRows(current, revoked.workspaces)).toHaveLength(1);

  const replacement = { ...shared, accessRevision: "b".repeat(32) };
  const inventory = Soup.receive(lost, { sources: [personal, replacement] });
  const late = setSync(inventory, shared, "ready");
  expect(late).toBe(inventory);
  const scope = fileListScope(filtered, late, null, false);
  expect(
    scope.workspaces.find(({ id }) => id === shared.workspaceId)?.items,
  ).toBeNull();
  expect(reconcileFileFilters(filtered, scope, false)).toMatchObject({
    tagFilter: null,
    relatedTo: null,
  });
});
