import { afterEach, expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { fileIndexFallback, needsFileFallback } from "./file-index-fallback.ts";
import { filesAccountHeader, filesApi } from "./files-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { itemsFallbackHeader } from "./item-sync-contract.ts";

afterEach(() => vi.unstubAllGlobals());
const empty = { version: 4, items: [], relations: [], filesVersion: 0 };

it("waits for a cold start and only falls back when a snapshot is incomplete or sync fails", () => {
  expect(needsFileFallback(null, false)).toBe(false);
  expect(needsFileFallback(empty, false)).toBe(false);
  expect(needsFileFallback(empty, true)).toBe(true);
  expect(needsFileFallback({ ...empty, filesVersion: null }, false)).toBe(true);
  expect(needsFileFallback({ ...empty, tagsComplete: false }, false)).toBe(
    true,
  );
});

it("checks the fallback on the same invalidations, scopes it to the account and stops when denied", async () => {
  vi.stubGlobal("window", { setInterval: vi.fn(), clearInterval: vi.fn() });
  const first = { version: 5, tags: [], files: [] };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const changes = await Effect.runPromise(
    fileIndexFallback("owner").pipe(
      Stream.tap(() => Effect.sync(() => refreshItems("owner"))),
      Stream.runCollect,
    ),
  );
  expect(changes).toEqual([first, "session-expired"]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    filesApi,
    filesApi + "?since=5",
  ]);
  for (const [, init] of request.mock.calls) {
    expect(new Headers(init.headers).get(filesAccountHeader)).toBe("owner");
    expect(new Headers(init.headers).get(itemsFallbackHeader)).toBe("1");
    expect(init.cache).toBe("no-store");
  }
  expect(window.clearInterval).toHaveBeenCalledOnce();
});
