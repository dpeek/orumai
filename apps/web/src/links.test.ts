import { afterEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
vi.mock("@orumai/ui", async () => {
  const state =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const { trashIconPaths } = await import("../../../packages/ui/src/icons.ts");
  return {
    trashIconPaths,
    ItemActionMenu: {
      ...state,
      create: () => ({ update: state.createUpdate() }),
    },
  };
});
vi.mock("./item-replica.ts", () => ({ refreshItems: vi.fn() }));
import { ItemActionMenu } from "@orumai/ui";
import { refreshItems } from "./item-replica.ts";
import { itemsVersionHeader, type ItemIndex } from "./item-sync-contract.ts";
import { initial, Message, update, linksFor } from "./links.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const link = {
  id: crypto.randomUUID(),
  url: "https://example.com",
  savedAt: 2,
};

it("copies the URL opened from the item index before the Links list has loaded", () => {
  const { commands } = update(
    initial,
    Message.RequestedCopyUrl({ url: link.url }),
  );
  expect(commands?.[0]?.args).toEqual({ url: link.url });
  for (const copied of [true, false])
    expect(
      update(initial, Message.CopiedUrl({ copied })).outMessage,
    ).toMatchObject({
      _tag: "Notify",
      notification: { variant: copied ? "Success" : "Error" },
    });
});

const older = {
  id: crypto.randomUUID(),
  url: "https://example.org",
  savedAt: 1,
};
const index = (version: number, ...links: (typeof link)[]): ItemIndex => ({
  version,
  relations: [],
  linksComplete: true,
  items: links.map(({ id, url, savedAt }) => ({
    id,
    kind: "link",
    title: url,
    updatedAt: 100 - savedAt,
    savedAt,
    tagIds: [],
  })),
});
const source = Message.Source({ failed: false });
const openedCreation = (model = initial) =>
  update(model, Message.OpenedCreate()).model;

const submittedCreation = (model = initial) => {
  const edited = update(
    openedCreation(model),
    Message.EditedCreateUrl({ url: " example.com/ " }),
  ).model;
  return update(edited, Message.SubmittedCreate());
};

it("refreshes the correct account's item index only on confirmed writes", async () => {
  const model = { ...initial, accountId: "reader" };
  const save = submittedCreation(model).commands![0]!;
  const remove = update(
    model,
    Message.RequestedDeletion({ id: link.id }),
    index(1, link),
  ).commands![0]!;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(link))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  expect((await Effect.runPromise(save.effect))._tag).toBe("Saved");
  expect(refreshItems).toHaveBeenCalledExactlyOnceWith("reader", undefined);
  expect((await Effect.runPromise(remove.effect))._tag).toBe("Deleted");
  expect(refreshItems).toHaveBeenNthCalledWith(2, "reader");
  expect((await Effect.runPromise(save.effect))._tag).toBe("SessionExpired");
  expect((await Effect.runPromise(remove.effect))._tag).toBe("Failed");
  expect(refreshItems).toHaveBeenCalledTimes(2);
});

it("uses the full verified item index in saved-date order, with no second copy or network read", () => {
  const links = Array.from({ length: 70 }, (_, i) => ({
    ...link,
    id: crypto.randomUUID(),
    savedAt: i + 1,
  }));
  const items = index(100, ...links);
  const entered = update(initial, source, items);
  expect(entered.commands ?? []).toEqual([]);
  expect(entered.model).toBe(initial);
  expect(linksFor(initial, items)).toEqual(links.toReversed());
  expect(linksFor(initial, null)).toBeNull();
  expect(update(initial, source, null).commands ?? []).toEqual([]);
  expect(linksFor(initial, index(1))).toEqual([]);
});

it("keeps a confirmed save while the shared index catches up and honors a newer remote delete", () => {
  const { model: pending, commands } = submittedCreation();
  expect(commands?.[0]?.args).toMatchObject({ url: link.url });
  expect(update(pending, Message.SubmittedCreate()).commands).toBeUndefined();
  const saved = Message.Saved({
    request: pending.request!.id,
    link,
    itemVersion: 3,
  });
  const { model, outMessage } = update(pending, saved);
  expect(model.creation).toBeNull();
  expect(outMessage?._tag).toBe("Created");
  expect(update(model, saved).outMessage).toBeUndefined();
  expect(linksFor(model, null)).toBeNull();
  expect(linksFor(model, index(2, older))).toEqual([link, older]);
  const next = update(model, source, index(3, link, older)).model;
  expect(next.pending).toEqual([]);
  expect(linksFor(next, index(3, older, link))).toEqual([link, older]);
  expect(linksFor(next, index(4, older))).toEqual([older]);
  const late = update(pending, saved, index(4, older)).model;
  expect(linksFor(late, index(4, older))).toEqual([older]);
});

it("targets the open menu by id after reordering and keeps deletes visible across stale snapshots", () => {
  const menu = (
    model: typeof initial,
    message: typeof ItemActionMenu.Message.Type,
    items: ItemIndex,
  ) => update(model, Message.GotActionMenu({ message }), items).model;
  const opened = menu(
    initial,
    ItemActionMenu.Message.GotMenu({
      key: older.id,
      message: { _tag: "Opened" },
    }),
    index(1, older),
  );
  const items = index(2, link, older);
  const select = (key: string) =>
    ItemActionMenu.Message.GotMenu({
      key,
      message: { _tag: "SelectedItem", item: "delete" },
    });
  expect(menu(opened, select(link.id), items).actions).toBe(opened.actions);
  const pending = menu(opened, select(older.id), items);
  expect(pending.request?.linkId).toBe(older.id);
  const { model, commands } = update(
    pending,
    Message.Deleted({
      request: pending.request!.id,
      id: older.id,
      itemVersion: 5,
    }),
    items,
  );
  expect(linksFor(model, items)).toEqual([link]);
  expect(model.actions.row).toBeNull();
  expect(commands?.[0]?.args).toEqual({ neighborId: link.id });
  expect(update(model, source, index(5, link)).model.pending).toEqual([]);
});

it("falls back to HTTP on incomplete coverage, preserves legacy IDs and drops stale loads after recovery", () => {
  const legacy = { ...older, id: "legacy" };
  const partial = { ...index(2, link), linksComplete: false };
  expect(linksFor(initial, partial)).toBeNull();
  const first = update(initial, source, partial);
  expect(first.commands).toHaveLength(1);
  const response = Message.LoadedFallback({
    load: first.model.load!,
    snapshot: { links: [link, legacy], itemVersion: 3 },
  });
  const fallback = update(first.model, response, partial).model;
  expect(linksFor(fallback, partial)).toEqual([link, legacy]);
  const recovered = update(fallback, source, index(4, link)).model;
  expect(recovered.fallback).toBeNull();
  expect(linksFor(recovered, index(4, link))).toEqual([link]);
  expect(update(recovered, response, index(4, link)).model).toBe(recovered);
  const obsolete = update(first.model, source, index(4, link)).model;
  expect(
    update(obsolete, Message.FallbackDenied({ load: first.model.load! }))
      .outMessage,
  ).toBeUndefined();
  expect(
    update(first.model, Message.FallbackDenied({ load: first.model.load! }))
      .outMessage?._tag,
  ).toBe("SessionExpired");
});

it("never renders an unsafe or undated item as a saved link and handles cold failures", () => {
  const rows = index(2, link);
  for (const items of [
    [{ ...rows.items[0]!, title: "javascript:alert(1)" }],
    [{ ...rows.items[0]!, savedAt: undefined }],
  ]) {
    const bad = { ...rows, items } as ItemIndex;
    expect(linksFor(initial, bad)).toBeNull();
    expect(update(initial, source, bad).commands).toHaveLength(1);
  }
  const cold = update(initial, Message.Source({ failed: true }));
  expect(cold.commands).toHaveLength(1);
  const failed = update(
    cold.model,
    Message.LoadedFallback({ load: cold.model.load!, snapshot: null }),
  );
  expect(failed.model.loadError).toBeTruthy();
  expect(update(failed.model, Message.Retried()).commands).toHaveLength(1);
});

it("checks the authoritative list during an outage even with a warm cache and keeps the newer snapshot", () => {
  const cached = index(1, older);
  const outage = Message.Source({ failed: true });
  const loading = update(initial, outage, cached);
  expect(loading.commands).toHaveLength(1);
  expect(update(loading.model, outage, cached)).toEqual({
    model: loading.model,
  });
  expect(linksFor(loading.model, cached)).toEqual([older]);
  const read = update(
    loading.model,
    Message.LoadedFallback({
      load: loading.model.load!,
      snapshot: { itemVersion: 2, links: [link, older] },
    }),
    cached,
  );
  expect(linksFor(read.model, cached)).toEqual([link, older]);
  expect(update(read.model, source, cached).model.fallback).toBeTruthy();
  expect(
    update(read.model, source, index(2, link, older)).model.fallback,
  ).toBeNull();
});

it("keeps confirmed rows and pending writes after a versionless refresh and retries against D1", async () => {
  const legacy = { ...older, id: "legacy", savedAt: 0 };
  const retained = { ...older, id: crypto.randomUUID(), savedAt: 1 };
  const partial = { ...index(1, older, retained), linksComplete: false };
  const initialFallback = { links: [older, retained], itemVersion: 2 };
  const creating = submittedCreation({
    ...initial,
    fallback: initialFallback,
  }).model;
  const saved = update(
    creating,
    Message.Saved({ request: creating.request!.id, link, itemVersion: 4 }),
    partial,
  ).model;
  const deleting = update(
    saved,
    Message.RequestedDeletion({ id: older.id }),
    partial,
  ).model;
  const refresh = update(
    deleting,
    Message.Deleted({
      request: deleting.request!.id,
      id: older.id,
      itemVersion: 5,
    }),
    partial,
  );

  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json([older, retained, legacy], {
          headers: { [itemsVersionHeader]: "3" },
        }),
      ),
  );
  const failed = update(
    refresh.model,
    await Effect.runPromise(refresh.commands![0]!.effect),
    partial,
  ).model;
  expect(failed.loadError).toBe("Could not load links. Try again.");
  expect(failed.fallback).toBe(initialFallback);
  expect(failed.pending).toEqual(refresh.model.pending);
  expect(linksFor(failed, partial)).toEqual([link, retained]);

  const retry = update(failed, Message.Retried(), partial);
  const loaded = update(
    retry.model,
    await Effect.runPromise(retry.commands![0]!.effect),
    partial,
  ).model;
  expect(loaded.loadError).toBeNull();
  expect(linksFor(loaded, partial)).toEqual([link, retained, legacy]);
  expect(update(loaded, source, index(2, older, retained)).model).toBe(loaded);

  const recovered = index(3, older, retained);
  const usingFeed = update(loaded, source, recovered).model;
  expect(usingFeed.fallback).toBeNull();
  expect(linksFor(usingFeed, recovered)).toEqual([link, retained]);
  expect(
    update(usingFeed, source, index(5, link, retained)).model.pending,
  ).toEqual([]);
});

it("does not regress an unversioned HTTP write when reopening with an older cached index", () => {
  const cached = index(2, older);
  const saving = submittedCreation().model;
  const saved = update(
    saving,
    Message.Saved({ request: saving.request!.id, link, itemVersion: null }),
    cached,
  ).model;
  expect(linksFor(saved, cached)).toEqual([link, older]);
  const loaded = update(
    saved,
    Message.LoadedFallback({
      load: saved.load!,
      snapshot: { links: [link, older], itemVersion: 3 },
    }),
    cached,
  ).model;
  const reopened = update(loaded, source, cached).model;
  expect(linksFor(reopened, cached)).toEqual([link, older]);
  const ready = index(4, older, link);
  expect(update(reopened, source, ready).model.fallback).toBeNull();
});

it("rejects a fallback started before a legacy delete even without a new Soup version", () => {
  const legacy = { ...older, id: "legacy" };
  const incomplete = { ...index(4, link), linksComplete: false };
  const loading = update(
    { ...initial, fallback: { itemVersion: 4, links: [link, legacy] } },
    source,
    incomplete,
  ).model;
  const deleting = update(
    loading,
    Message.RequestedDeletion({ id: legacy.id }),
    incomplete,
  ).model;
  const deleted = update(
    deleting,
    Message.Deleted({
      request: deleting.request!.id,
      id: legacy.id,
      itemVersion: 4,
    }),
    incomplete,
  ).model;
  expect(linksFor(deleted, incomplete)).toEqual([link]);
  expect(deleted.load).not.toEqual(loading.load);
  const stale = Message.LoadedFallback({
    load: loading.load!,
    snapshot: loading.fallback,
  });
  expect(update(deleted, stale, incomplete).model).toBe(deleted);
});
