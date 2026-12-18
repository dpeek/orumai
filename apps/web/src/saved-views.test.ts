import { afterEach, expect, it } from "@effect/vitest";
import { Dialog, ItemActionMenu } from "@orumai/ui";
import { Effect } from "effect";
import { vi } from "vitest";
import { refreshItems } from "./item-replica.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import {
  personalViewsApi,
  savedViewHref,
  savedViewsApi,
  type SavedView,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import { initial, Message, toDialog, toSheet, update } from "./saved-views.ts";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const menu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    Dialog,
    ItemActionMenu: {
      ...menu,
      create: () => ({ update: menu.createUpdate() }),
    },
  };
});
vi.mock("./item-replica.ts", () => ({ refreshItems: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const view: SavedView = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  createdAt: 10,
  updatedAt: 10,
  name: "Briefs",
  definition: {
    source: "files",
    query: { category: "document", tagFilter: null },
    layout: "list",
    grouped: false,
    sort: "title",
    columns: ["name", "updated"],
  },
};
const definition: SavedViewDefinition = {
  source: "search",
  query: { query: "Launch", type: "all", tagIds: [] },
  layout: "table",
  grouped: true,
  sort: "default",
  columns: ["title", "date"],
};
const edited = { ...view.definition, layout: "table" } as const;
const existing = { accountId: "owner", view, definition: edited };
const submit = Message.Submit();
const close = toDialog(Dialog.Message.RequestedClose());
const complete = async (result: ReturnType<typeof update>) =>
  update(result.model, await Effect.runPromise(result.commands![0]!.effect));

it("adds and opens an untitled personal view with the current search in one step", async () => {
  const search = {
    ...definition,
    query: { ...definition.query, workspaceIds: [] },
  };
  const add = Message.Create({
    accountId: "pilot",
    definition: search,
    untitled: true,
  });
  const pending = update(initial, add);
  expect(pending.model.dialog.isOpen).toBe(false);
  expect(pending.model.pending).not.toBeNull();
  expect(update(pending.model, add).commands).toBeUndefined();
  const draft = pending.model.draft;
  const id = draft?._tag === "Create" ? draft.id : null;
  const saved = { ...view, id, name: "Untitled View", definition: search };
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(saved),
  );
  vi.stubGlobal("fetch", post);
  const result = await complete(pending);
  const [url, init] = post.mock.calls[0]!;
  expect(url).toBe(personalViewsApi);
  expect(JSON.parse(String(init.body))).toEqual({
    _tag: "Create",
    id,
    name: "Untitled View",
    definition: search,
  });
  expect(result.outMessage).toEqual({
    _tag: "Saved",
    view: saved,
    created: true,
  });
});

it("edits a saved search from the drawer without opening the desktop menu", () => {
  const row = { ...view, definition };
  const sheet = update(initial, toSheet(Dialog.Message.RequestedOpen())).model;
  const action = (message: (typeof ItemActionMenu.Message.Type)["message"]) =>
    Message.GotMenu({
      surface: "sheet",
      accountId: "pilot",
      view: row,
      definition,
      message: ItemActionMenu.Message.GotMenu({
        key: savedViewHref(row),
        message,
      }),
    });
  const opened = update(sheet, action({ _tag: "Opened" })).model;
  expect(opened.menus.sheet.row?.menu.isOpen).toBe(true);
  expect(opened.menus.sidebar.row).toBeNull();
  const selected = update(
    opened,
    action({ _tag: "SelectedItem", item: "edit" }),
  ).model;
  expect(selected.dialog.isOpen).toBe(true);
  expect(selected.draft).toMatchObject({ _tag: "Rename", view: row });
  expect(selected.menus.sheet.row?.menu.isOpen).toBe(false);
  expect(
    update(sheet, toSheet(Dialog.Message.RequestedClose())).model.sheet.isOpen,
  ).toBe(false);
});

it("validates a name and saves the captured search definition with account and CSRF headers", async () => {
  const opened = update(
    initial,
    Message.Create({ accountId: "pilot", definition }),
  ).model;
  expect(opened.dialog.isOpen).toBe(true);
  const invalid = update(
    update(opened, Message.ChangedName({ name: "  " })).model,
    submit,
  );
  expect(invalid.model.error).toBe("invalid");
  const named = update(
    invalid.model,
    Message.ChangedName({ name: " Launch   " }),
  ).model;
  const pending = update(named, submit);
  expect(update(pending.model, submit).model).toBe(pending.model);
  expect(update(pending.model, close).model).toBe(pending.model);
  const id = named.draft?._tag === "Create" ? named.draft.id : null;
  const saved = { ...view, id, name: "Launch", definition };
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(saved),
  );
  vi.stubGlobal("fetch", post);
  const done = await complete(pending);
  const [url, init] = post.mock.calls[0]!;
  expect(url).toBe(savedViewsApi);
  expect(init).toMatchObject({
    method: "POST",
    headers: { [itemsAccountHeader]: "pilot", "x-effect-auth-csrf": "1" },
  });
  expect(JSON.parse(String(init.body))).toEqual({
    _tag: "Create",
    id,
    name: "Launch",
    definition,
  });
  expect(refreshItems).toHaveBeenCalledWith("pilot", undefined);
  expect(done.outMessage).toEqual({
    _tag: "Saved",
    view: saved,
    created: true,
  });
  expect(done.model.dialog.isOpen).toBe(false);
});

it("renames the saved definition without persisting unrelated local edits", async () => {
  const opened = update(initial, Message.Rename(existing)).model;
  const named = update(opened, Message.ChangedName({ name: "Docs" })).model;
  const updated = { ...view, name: "Docs", revision: crypto.randomUUID() };
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(updated),
  );
  vi.stubGlobal("fetch", post);
  const done = await complete(update(named, submit));
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({
    _tag: "Update",
    id: view.id,
    revision: view.revision,
    name: "Docs",
    definition: view.definition,
  });
  expect(done.outMessage).toEqual({
    _tag: "Saved",
    view: updated,
    created: false,
  });
});

it("preserves local changes on conflict and can switch to saving a separate copy", async () => {
  const post = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 409 }),
  );
  vi.stubGlobal("fetch", post);
  const pending = update(initial, Message.Save(existing));
  const conflict = await complete(pending);
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({
    _tag: "Update",
    id: view.id,
    revision: view.revision,
    name: view.name,
    definition: edited,
  });
  expect(conflict.model.error).toBe("conflict");
  expect(conflict.model.dialog.isOpen).toBe(true);
  expect(conflict.outMessage).toBeUndefined();
  const copy = update(conflict.model, submit).model;
  expect(copy.draft).toMatchObject({ _tag: "Create", definition: edited });
  expect(copy.name).toBe(view.name);
  expect(copy.pending).toBeNull();
  expect(post).toHaveBeenCalledOnce();
});

it("requires confirmation to delete, rejects offline writes, and ignores stale responses", async () => {
  const post = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", post);
  const opened = update(initial, Message.Delete(existing)).model;
  expect(opened.deleteDialogOpen).toBe(true);
  expect(opened.pending).toBeNull();
  const dismissed = update(opened, Message.DismissedDeleteDialog()).model;
  expect(dismissed.deleteDialogOpen).toBe(false);
  expect(
    update(dismissed, Message.ClosedDeleteDialog()).model.draft,
  ).toBeNull();
  vi.stubGlobal("navigator", { onLine: false });
  const offline = await complete(update(opened, submit));
  expect(offline.model.error).toBe("offline");
  expect(post).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { onLine: true });
  const pending = update(offline.model, submit);
  expect(update(pending.model, Message.DismissedDeleteDialog()).model).toBe(
    pending.model,
  );
  expect(
    update(pending.model, Message.SessionExpired({ request: "stale" })).model,
  ).toBe(pending.model);
  const done = await complete(pending);
  expect(done.model.deleteDialogOpen).toBe(false);
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({
    _tag: "Delete",
    id: view.id,
    revision: view.revision,
  });
  expect(done.outMessage).toBeUndefined();
  const closed = update(done.model, Message.ClosedDeleteDialog());
  expect(closed.outMessage).toEqual({ _tag: "Deleted", view });
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);
});

it("expires the matching session when the server rejects the account", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
  const done = await complete(update(initial, Message.Save(existing)));
  expect(done.outMessage).toEqual({ _tag: "SessionExpired" });
  expect(done.model).toBe(initial);
});
