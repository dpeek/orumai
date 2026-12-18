import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Story } from "effect/ui/testing";
import { vi } from "vitest";
import {
  catalogFrom,
  Events,
  Message,
  Request,
  requestTags,
  TagSettings,
  tagsFor,
} from "./tag-settings.ts";
import {
  type ItemIndex,
  itemsAccountHeader,
  itemsFallbackHeader,
} from "./item-sync-contract.ts";
import { itemTagCatalog } from "./item-tag-catalog.ts";

vi.mock("@orumai/ui", () => ({}));
vi.mock("@orumai/ui/effect", () => ({}));

const tag = { id: crypto.randomUUID(), name: "Notes" };
const index = (version: number, ...tags: (typeof tag)[]): ItemIndex => ({
  version,
  items: tags.map(({ id, name }) => ({
    kind: "tag",
    id,
    title: name,
    updatedAt: 1,
    tagIds: [],
  })),
  relations: [],
});
const source = (snapshot: ItemIndex | null, unavailable = false) => {
  const catalog = catalogFrom(snapshot);
  return {
    accountId: "owner",
    visible: true,
    readable: true,
    catalog,
    needsFallback: unavailable || catalog?.tags === null,
  };
};
const context = source(index(1, tag));
const gap = source({ ...index(1, tag), tagsComplete: false });
const create = (name: string) =>
  Story.start(TagSettings, context)
    .send(Message.ChangedName({ name }))
    .send(Message.SubmittedCreate());

it("marks only fallback catalog reads and keeps the account header on writes", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  try {
    const args = { accountId: "owner", request: crypto.randomUUID() };
    await Effect.runPromise(
      requestTags({ ...args, operation: { _tag: "Load" } }),
    );
    await Effect.runPromise(
      requestTags({ ...args, operation: { _tag: "Create", name: "First" } }),
    );
    const [, get] = fetch.mock.calls[0]!;
    const [, post] = fetch.mock.calls[1]!;
    expect(get.method).toBe("GET");
    expect(get.headers).toMatchObject({
      [itemsAccountHeader]: "owner",
      [itemsFallbackHeader]: "1",
    });
    expect(post.method).toBe("POST");
    expect(post.headers).toMatchObject({
      [itemsAccountHeader]: "owner",
      "x-effect-auth-csrf": "1",
    });
    expect(new Headers(post.headers).has(itemsFallbackHeader)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reads live tag items directly and keeps unsaved text while another editor changes tags", () => {
  const snapshot = index(1, tag);
  const initial = source(snapshot);
  const screen = Story.start(TagSettings, initial).expectNone();
  expect(tagsFor(screen.model, initial)).toBe(itemTagCatalog(snapshot));

  const renamed = { ...tag, name: "Draft" };
  const changed = source(index(2, renamed));
  screen.send(Message.ChangedName({ name: "draft" })).props(changed);
  expect(screen.model.name).toBe("draft");
  expect(tagsFor(screen.model, changed)).toEqual([renamed]);
  screen.send(Message.SubmittedCreate()).expectNone();
  expect(screen.model.error).toContain("already exists");
});

it("keeps confirmed edits until their item version, then accepts newer renames and deletes", () => {
  const added = { id: crypto.randomUUID(), name: "First" };
  const screen = create(added.name);
  screen.resolve(
    Request,
    Message.Saved({
      request: screen.model.request!.id,
      tag: added,
      itemVersion: 3,
    }),
  );
  const behind = source(index(2, tag));
  screen.props(behind);
  expect(tagsFor(screen.model, behind)).toEqual([added, tag]);

  const renamed = { ...added, name: "Latest" };
  const caughtUp = source(index(4, renamed, tag));
  screen.props(caughtUp);
  expect(screen.model.pending).toEqual([]);
  expect(tagsFor(screen.model, caughtUp)).toEqual([renamed, tag]);

  screen
    .send(Message.PickedAction({ id: renamed.id, action: "Delete" }))
    .send(Message.SubmittedAction());
  screen.resolve(
    Request,
    Message.Deleted({
      request: screen.model.request!.id,
      itemVersion: 5,
    }),
  );
  expect(tagsFor(screen.model, caughtUp)).toEqual([tag]);
  const later = source(index(6, tag));
  screen.props(later);
  expect(screen.model.pending).toEqual([]);
  expect(tagsFor(screen.model, later)).toEqual([tag]);
});

it.each([source(index(1, tag), true), gap])(
  "waits for the first snapshot and ignores late fallback responses when Soup recovers",
  (degraded) => {
    const cold = source(null);
    const screen = Story.start(TagSettings, cold).expectNone();
    expect(tagsFor(screen.model, cold)).toBeNull();

    screen.props(degraded);
    expect(screen.model.request?.operation._tag).toBe("Load");
    const request = screen.model.request!.id;
    screen.keepPending(Request).props(context);
    expect(screen.model.request).toBeNull();
    screen.resolve(Request, Message.Loaded({ request, tags: [] }));
    expect(tagsFor(screen.model, context)).toEqual([tag]);

    screen.props(degraded);
    const response = Message.Loaded({
      request: screen.model.request!.id,
      tags: [],
    });
    screen.resolve(Request, response);
    expect(tagsFor(screen.model, degraded)).toEqual([]);
    screen.props(context);
    expect(screen.model.fallback).toBeNull();
  },
);

it("retains a confirmed edit after a fallback read until the replica catches up", () => {
  const added = { id: crypto.randomUUID(), name: "New" };
  const screen = create(added.name);
  const write = screen.model.request!.id;
  screen.keepPending(Request).props(gap);
  expect(screen.model.request?.id).toBe(write);

  screen.resolve(
    Request,
    Message.Saved({ request: write, tag: added, itemVersion: 3 }),
  );
  expect(screen.model.request?.operation._tag).toBe("Load");
  screen.resolve(
    Request,
    Message.Loaded({ request: screen.model.request!.id, tags: [added, tag] }),
  );
  expect(tagsFor(screen.model, gap)).toEqual([added, tag]);

  const behind = source(index(2, tag));
  screen.props(behind);
  expect(tagsFor(screen.model, behind)).toEqual([added, tag]);
  const caughtUp = source(index(4, tag));
  screen.props(caughtUp);
  expect(tagsFor(screen.model, caughtUp)).toEqual([tag]);
});

it("checks a receipt without a version against the server instead of pinning a stale name", () => {
  const added = { id: crypto.randomUUID(), name: "New" };
  const screen = create(added.name);
  screen.resolve(
    Request,
    Message.Saved({
      request: screen.model.request!.id,
      tag: added,
      itemVersion: null,
    }),
  );
  expect(tagsFor(screen.model, context)).toEqual([added, tag]);
  expect(screen.model.request?.operation._tag).toBe("Load");
  const newer = { ...added, name: "First" };
  screen.resolve(
    Request,
    Message.Loaded({ request: screen.model.request!.id, tags: [newer, tag] }),
  );
  expect(tagsFor(screen.model, context)).toEqual([newer, tag]);
  expect(screen.model.pending).toEqual([]);
});

it("reports session expiry even when a write finishes after leaving Tags", () => {
  const screen = create("New");
  const request = screen.model.request!.id;
  screen
    .keepPending(Request)
    .props({ ...context, visible: false })
    .resolve(Request, Message.SessionExpired({ request }))
    .emitted(Events.SessionExpired());
});
