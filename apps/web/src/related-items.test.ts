import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Dialog } from "@orumai/ui";
import { vi } from "vitest";
import { privateMailRelationsApi } from "./item-relations-contract.ts";
import {
  choices,
  init,
  linkButtonId,
  Message,
  receiveItemIndex,
  unlinkButtonId,
  update,
} from "./related-items.ts";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  return { Dialog };
});

const id = crypto.randomUUID();
const doc = {
  id: crypto.randomUUID(),
  title: "Launch plan",
  kind: "file" as const,
};

it("keeps a scoped picker open across refreshes and resets scope on close", () => {
  const task = {
    id: crypto.randomUUID(),
    kind: "task",
    title: "Prepare for launch",
  } as const;
  const opened = update(
    { ...init("owner", id), items: [] },
    Message.Add({ kind: "file" }),
  ).model;
  expect(opened.kind).toBe("file");
  const refreshed = update(opened, Message.Refresh()).model;
  const indexed = receiveItemIndex(refreshed, {
    version: 1,
    items: [task, doc].map((item) => ({ ...item, tagIds: [], updatedAt: 1 })),
    relations: [],
  });
  expect(indexed.kind).toBe("file");
  const found = update(
    indexed,
    Message.Found({ request: indexed.search!, items: [task, doc] }),
  ).model;
  expect(choices(found)).toEqual([doc]);
  expect(update(found, Message.Link({ id: task.id })).model).toBe(found);
  const closed = update(
    found,
    Message.GotDialog({ message: Dialog.Message.RequestedClose() }),
  ).model;
  expect(closed).toMatchObject({ kind: null, search: null });
  const all = update(closed, Message.Add({})).model;
  expect(all.kind).toBeNull();
  const matches = update(
    all,
    Message.Found({ request: all.search!, items: [task, doc] }),
  ).model;
  expect(choices(matches)).toEqual([task, doc]);
});

it.each([true, false])(
  "returns focus to the corresponding link action after unlinking (scoped %s)",
  async (scoped) => {
    const activeElement = { id: unlinkButtonId(id, doc.id) };
    const focus = vi.fn();
    const getElementById = vi.fn(() => ({ focus }));
    vi.stubGlobal("document", { activeElement, getElementById });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    try {
      const unlink = update(
        { ...init("owner", id), items: [doc] },
        Message.Unlink(scoped ? { id: doc.id, kind: "file" } : { id: doc.id }),
      );
      await Effect.runPromise(unlink.commands![0]!.effect);
      expect(linkButtonId(id, "file")).not.toBe(linkButtonId(id));
      expect(getElementById).toHaveBeenCalledWith(
        scoped ? linkButtonId(id, "file") : linkButtonId(id),
      );
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("projects links from a confirmed index and ignores late detail and picker responses", () => {
  const cold = update(init("owner", id), Message.Refresh()).model;
  const self = { id, kind: "task" as const, title: "Plan launch" };
  const index = {
    version: 1,
    items: [self, doc].map((item) => ({ ...item, tagIds: [], updatedAt: 1 })),
    relations: [],
  };
  const ready = receiveItemIndex(cold, index);
  expect(ready.items).toEqual([]);
  expect(
    update(ready, Message.Loaded({ request: cold.load!, items: [doc] })).model,
  ).toBe(ready);
  const opened = update(ready, Message.Add({})).model;
  const linked = receiveItemIndex(opened, {
    ...index,
    version: 2,
    relations: [{ firstId: id, secondId: doc.id }],
  });
  expect(linked.items).toEqual([doc]);
  expect(linked.dialog.isOpen).toBe(true);
  expect(
    update(linked, Message.Found({ request: opened.search!, items: [doc] }))
      .model,
  ).toBe(linked);
  const pending = update(linked, Message.Unlink({ id: doc.id })).model;
  const saved = update(
    pending,
    Message.Saved({ request: pending.write!, success: true }),
  ).model;
  expect(saved.load).toBeNull();
  expect(receiveItemIndex(saved, { ...index, version: 3 }).items).toEqual([]);
});

it("ignores older loads when navigating or refreshing after another tab changes a link", () => {
  const first = update(init("owner", id), Message.Refresh()).model;
  const next = update(first, Message.Refresh()).model;
  const loaded = update(
    next,
    Message.Loaded({ request: next.load!, items: [doc] }),
  ).model;
  const late = Message.Loaded({ request: first.load!, items: [] });
  expect(update(loaded, late).model.items).toEqual([doc]);
  const switched = update(init("owner", doc.id), Message.Refresh()).model;
  expect(update(switched, late).model).toBe(switched);
});

it("only offers unlinked items and reconciles a successful link with the server", () => {
  const self = { id, title: "Confirm date", kind: "task" as const };
  const other = { ...self, id: crypto.randomUUID(), title: "Schedule meeting" };
  const opened = update(
    { ...init("owner", id), items: [doc] },
    Message.Add({}),
  ).model;
  const found = update(
    opened,
    Message.Found({ request: opened.search!, items: [self, doc, other] }),
  ).model;
  expect(choices(found)).toEqual([other]);
  expect(update(found, Message.Link({ id: doc.id })).model).toBe(found);
  const pending = update(found, Message.Link({ id: other.id })).model;
  expect(pending.write).toBeTruthy();
  const linked = update(
    pending,
    Message.Saved({ request: pending.write!, success: true }),
  ).model;
  expect(linked.dialog.isOpen).toBe(false);
  expect(linked.load).toBeTruthy();
  const confirmed = update(
    linked,
    Message.Loaded({ request: linked.load!, items: [doc, other] }),
  ).model;
  expect(confirmed.items).toEqual([doc, other]);
});

it("refreshes the open picker after remote changes and drops late search results", () => {
  const opened = update(
    { ...init("owner", id), items: [] },
    Message.Add({}),
  ).model;
  const initial = Message.Found({ request: opened.search!, items: [doc] });
  const found = update(opened, initial).model;
  const typed = update(found, Message.ChangedQuery({ query: "future" })).model;
  expect(typed.query).toBe("future");
  expect(typed.matches).toBeNull();
  expect(typed.search).not.toBe(opened.search);
  expect(update(typed, initial).model).toBe(typed);
  expect(update(typed, Message.Link({ id: doc.id })).model).toBe(typed);
  const refreshed = update(typed, Message.Refresh()).model;
  expect(refreshed.query).toBe("future");
  expect(refreshed.search).not.toBe(typed.search);
  const empty = update(
    refreshed,
    Message.Found({ request: refreshed.search!, items: [] }),
  ).model;
  expect(choices(update(empty, initial).model)).toEqual([]);
  expect(update(empty, Message.Link({ id: doc.id })).model).toBe(empty);
});

it("keeps the last confirmed links on errors and can retry an unlink", () => {
  const linked = { ...init("owner", id), items: [doc] };
  const unlink = Message.Unlink({ id: doc.id });
  const pending = update(linked, unlink).model;
  expect(update(pending, unlink).model).toBe(pending);
  const failed = update(
    pending,
    Message.Saved({ request: pending.write!, success: false }),
  ).model;
  expect(failed.writeError).toMatch(/unlink/);
  const offline = update(
    failed,
    Message.Loaded({ request: failed.load!, items: null }),
  ).model;
  expect(offline.items).toEqual([doc]);
  expect(offline.loadError).toBe(true);
  const retry = update(offline, unlink).model;
  expect(retry.writeError).toBeNull();
  const removed = update(
    retry,
    Message.Saved({ request: retry.write!, success: true }),
  ).model;
  const final = update(
    removed,
    Message.Loaded({ request: removed.load!, items: [] }),
  ).model;
  expect(final.items).toEqual([]);
  expect(final.loadError).toBe(false);
});

it("only expires the session for requests from the active detail", () => {
  const owner = update(init("owner", id), Message.Refresh()).model;
  const other = update(init("other", id), Message.Refresh()).model;
  const expired = Message.SessionExpired({ request: owner.load! });
  expect(update(owner, expired).outMessage).toBe("session-expired");
  expect(update(other, expired).outMessage).toBeUndefined();
});

it("refetches private links after a lost write response without committing a local link", async () => {
  const source = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "1".repeat(32),
    initial: true,
  };
  const origin = {
    source: "workspace",
    workspaceId: source.workspaceId,
    id,
  } as const;
  const reference = {
    source: "mail",
    mailboxId: "personal",
    conversationItemId: crypto.randomUUID(),
  } as const;
  const conversation = {
    id: reference.conversationItemId,
    kind: "mail-conversation",
    title: "Planning notes",
    href: "/app/mail/all",
    reference,
    canUnlink: true,
  } as const;
  const model = {
    ...init("owner", id, source, origin),
    endpoint: origin,
    canWrite: true,
    items: [],
  };
  const opened = update(
    model,
    Message.Add({ kind: "mail-conversation" }),
  ).model;
  const found = update(
    opened,
    Message.Found({ request: opened.search!, items: [conversation] }),
  ).model;
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce(
      Response.json({ origin, canWrite: true, items: [conversation] }),
    );
  vi.stubGlobal("fetch", fetch);
  try {
    const pending = update(found, Message.Link({ id: conversation.id }));
    const saved = await Effect.runPromise(pending.commands![0]!.effect);
    const failed = update(pending.model, saved);
    expect(failed.model.dialog.isOpen).toBe(true);
    expect(failed.model.writeError).toBe(
      "Could not link this item. Try again.",
    );
    expect(failed.model.items).toBeNull();
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      privateMailRelationsApi,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ source: origin, target: reference }),
      }),
    );
    const loaded = await Effect.runPromise(failed.commands![0]!.effect);
    const refreshed = update(failed.model, loaded).model;
    expect(refreshed.items).toEqual([conversation]);
    expect(choices(refreshed)).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});
