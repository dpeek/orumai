import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import { initial, Message, tagsFor, update } from "./tag-settings.ts";
import {
  type ItemIndex,
  itemsAccountHeader,
  itemsFallbackHeader,
} from "./item-sync-contract.ts";
import { itemTagCatalog } from "./item-tag-catalog.ts";

// Render the shared Foldkit controls in Vitest without compiling StyleX.
vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);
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
const context = {
  accountId: "owner",
  visible: true,
  index: index(1, tag),
  failed: false,
};
const requested = Message.Requested();

it("marks only fallback catalog reads and keeps the account header on writes", async () => {
  const read = update(initial, requested, { ...context, failed: true });
  const create = update(
    { ...initial, name: "First" },
    Message.SubmittedCreate(),
    context,
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  try {
    await Effect.runPromise(read.commands![0]!.effect);
    await Effect.runPromise(create.commands![0]!.effect);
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

it("reads live tag items directly and keeps unsaved text while another tab edits tags", () => {
  const opened = update(initial, requested, context);
  expect(opened.commands).toBeUndefined();
  expect(tagsFor(opened.model, context.index)).toBe(
    itemTagCatalog(context.index),
  );
  const model = { ...opened.model, name: "draft" };
  const changed = index(2, { ...tag, name: "Draft" });
  const next = update(model, Message.Source(), { ...context, index: changed });
  expect(next.model.name).toBe("draft");
  expect(tagsFor(next.model, changed)).toEqual([{ ...tag, name: "Draft" }]);
  const duplicate = update(next.model, Message.SubmittedCreate(), {
    ...context,
    index: changed,
  });
  expect(duplicate.model.error).toContain("already exists");
  expect(duplicate.commands).toBeUndefined();
});

it("keeps confirmed edits until their item version, then accepts newer renames and deletes", () => {
  const added = { id: crypto.randomUUID(), name: "First" };
  const creating = update(
    { ...initial, name: added.name },
    Message.SubmittedCreate(),
    context,
  );
  const saved = update(
    creating.model,
    Message.Saved({
      request: creating.model.request!.id,
      tag: added,
      itemVersion: 3,
    }),
    context,
  );
  expect(tagsFor(saved.model, index(2, tag))).toEqual([added, tag]);
  const renamed = { ...added, name: "Latest" };
  const source = { ...context, index: index(4, renamed, tag) };
  const caughtUp = update(saved.model, Message.Source(), source);
  expect(caughtUp.model.pending).toEqual([]);
  expect(tagsFor(caughtUp.model, source.index)).toEqual([renamed, tag]);
  const request = crypto.randomUUID();
  const deleting = {
    ...caughtUp.model,
    request: {
      id: request,
      operation: { _tag: "Delete" as const, id: renamed.id },
    },
  };
  const deleted = update(
    deleting,
    Message.Deleted({ request, itemVersion: 5 }),
    source,
  );
  expect(tagsFor(deleted.model, source.index)).toEqual([tag]);
  expect(tagsFor(deleted.model, index(5, tag))).toEqual([tag]);
});

it("waits for the first snapshot, falls back on gaps, and ignores stale HTTP loads on recovery", () => {
  const cold = update(initial, requested, { ...context, index: null });
  expect(cold.commands).toBeUndefined();
  expect(tagsFor(cold.model, null)).toBeNull();
  for (const degraded of [
    { ...context, failed: true },
    { ...context, index: { ...context.index, tagsComplete: false } },
  ]) {
    const loading = update(cold.model, Message.Source(), degraded);
    expect(loading.model.request?.operation._tag).toBe("Load");
    const response = Message.Loaded({
      request: loading.model.request!.id,
      tags: [],
    });
    const fallback = update(loading.model, response, degraded);
    expect(tagsFor(fallback.model, degraded.index)).toEqual([]);
    const recovered = update(loading.model, Message.Source(), context);
    expect(recovered.model.request).toBeNull();
    const late = update(recovered.model, response, context);
    expect(tagsFor(late.model, context.index)).toEqual([tag]);
    expect(
      update(fallback.model, Message.Source(), context).model.fallback,
    ).toBeNull();
  }
});

it("recovers when the shared catalog becomes incomplete during a write", () => {
  const added = { id: crypto.randomUUID(), name: "New" };
  const creating = update(
    { ...initial, name: added.name },
    Message.SubmittedCreate(),
    context,
  );
  const gap = { ...context, index: { ...context.index, tagsComplete: false } };
  const waiting = update(creating.model, Message.Source(), gap);
  expect(waiting.model.request).toEqual(creating.model.request);
  const saved = update(
    waiting.model,
    Message.Saved({
      request: creating.model.request!.id,
      tag: added,
      itemVersion: 2,
    }),
    gap,
  );
  expect(saved.model.request?.operation._tag).toBe("Load");
  const read = update(
    saved.model,
    Message.Loaded({
      request: saved.model.request!.id,
      tags: [added, tag],
    }),
    gap,
  );
  expect(tagsFor(read.model, gap.index)).toEqual([added, tag]);
});

it("checks a receipt without a version against the server instead of pinning a stale name", () => {
  const added = { id: crypto.randomUUID(), name: "New" };
  const creating = update(
    { ...initial, name: added.name },
    Message.SubmittedCreate(),
    context,
  );
  const saved = update(
    creating.model,
    Message.Saved({
      request: creating.model.request!.id,
      tag: added,
      itemVersion: null,
    }),
    context,
  );
  expect(tagsFor(saved.model, context.index)).toEqual([added, tag]);
  expect(saved.model.request?.operation._tag).toBe("Load");
  const newer = { ...added, name: "First" };
  const loaded = update(
    saved.model,
    Message.Loaded({
      request: saved.model.request!.id,
      tags: [newer, tag],
    }),
    context,
  );
  expect(tagsFor(loaded.model, context.index)).toEqual([newer, tag]);
  expect(loaded.model.pending).toEqual([]);
});
