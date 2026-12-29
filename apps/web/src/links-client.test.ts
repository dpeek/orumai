import { afterEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import { itemsFallbackHeader, itemsVersionHeader } from "./item-sync-contract.ts";
import {
  deleteLink,
  parseLinkInput,
  readLinks,
  saveLink,
  webLinkHref,
} from "./links-client.ts";

afterEach(() => vi.unstubAllGlobals());

const link = {
  id: crypto.randomUUID(),
  url: "https://example.org",
  savedAt: 1,
};

it("uses the item version on reads, saves, deletes and retried deletes independently of the Links sequence", async () => {
  const headers = (version: number) => ({
    "x-orumai-items-version": String(version),
    "x-orumai-links-sequence": "741",
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json([], { headers: headers(0) }))
    .mockResolvedValueOnce(
      Response.json(link, { status: 201, headers: headers(4) }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 204, headers: headers(8) }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 404, headers: headers(11) }),
    );
  vi.stubGlobal("fetch", request);
  expect(await Effect.runPromise(readLinks("pilot"))).toEqual({
    links: [],
    itemVersion: 0,
  });
  expect(await Effect.runPromise(saveLink("pilot", link.url))).toEqual({
    link,
    itemVersion: 4,
  });
  expect(await Effect.runPromise(deleteLink("pilot", link.id))).toEqual({
    itemVersion: 8,
  });
  expect(await Effect.runPromise(deleteLink("pilot", link.id))).toEqual({
    itemVersion: 11,
  });
  for (const [, init] of request.mock.calls) {
    const headers = new Headers(init.headers);
    expect(headers.get("x-orumai-links-account")).toBe("pilot");
    expect(headers.get(itemsFallbackHeader)).toBe(
      (init.method ?? "GET") === "GET" ? "1" : null,
    );
  }
});

it.each([null, "", "-1", "1.5", "1e3", "1, 2", "9007199254740992"])(
  "rejects a successful Links list with version %j",
  async (version) => {
    const headers = new Headers({ "x-orumai-links-sequence": "99" });
    if (version !== null) headers.set(itemsVersionHeader, version);
    vi.stubGlobal("fetch", async () => Response.json([link], { headers }));
    await expect(Effect.runPromise(readLinks("owner"))).rejects.toHaveProperty(
      "cause.message",
      "Invalid Links list version",
    );
  },
);

it.each([1, Number.MAX_SAFE_INTEGER])(
  "accepts Links list version %s",
  async (itemVersion) => {
    vi.stubGlobal("fetch", async () =>
      Response.json([link], {
        headers: { [itemsVersionHeader]: String(itemVersion) },
      }),
    );
    expect(await Effect.runPromise(readLinks("owner"))).toEqual({
      links: [link],
      itemVersion,
    });
  },
);

it("allows unversioned save and delete responses", async () => {
  const headers = { "x-orumai-links-sequence": "99" };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(link, { headers }))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers })),
  );
  expect(await Effect.runPromise(saveLink("owner", link.url))).toEqual({
    link,
    itemVersion: null,
  });
  expect(await Effect.runPromise(deleteLink("owner", link.id))).toEqual({
    itemVersion: null,
  });
});

it.each([401, 403])("invalidates a Links session on %s", async (status) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status }));
  expect(await Effect.runPromise(readLinks("owner"))).toBeNull();
  expect(await Effect.runPromise(saveLink("owner", link.url))).toBeNull();
  expect(await Effect.runPromise(deleteLink("owner", link.id))).toBeNull();
});

it.each([
  [" example.com/path?q=one#two ", "https://example.com/path?q=one#two"],
  ["example.com:8443", "https://example.com:8443"],
  ["example.com/", "https://example.com"],
  ["https://example.com/docs/", "https://example.com/docs/"],
  ["//example.com/path", "https://example.com/path"],
  ["localhost:3000", "https://localhost:3000"],
  ["127.0.0.1:8080", "https://127.0.0.1:8080"],
  ["[::1]:8080", "https://[::1]:8080"],
  ["http://example.com/path", "http://example.com/path"],
  ["HTTPS://example.com", "HTTPS://example.com"],
])("parses %s as %s", (input, url) => {
  expect(parseLinkInput(input)).toEqual({ url });
});

it.each([
  "",
  "example",
  "/example.com/path",
  "example.com/with spaces",
  "example.com:65536",
  "user:password@example.com",
  "https://user:password@example.com",
  "ftp://example.com",
  "javascript:alert(1)",
])("rejects %j", (input) => {
  expect(parseLinkInput(input)).toBeNull();
});

it.each([
  [
    "example.com:8443/settings#account",
    "https://example.com:8443/settings#account",
  ],
  ["http://localhost:8080/login", "http://localhost:8080/login"],
  [
    `https://example.com/${"a".repeat(2048)}`,
    `https://example.com/${"a".repeat(2048)}`,
  ],
])("opens saved web address %s", (input, href) => {
  expect(webLinkHref(input)).toBe(href);
});

it.each([
  "androidapp://com.example.app",
  "javascript:alert(1)",
  "data:text/html,example",
  "https://user:password@example.com",
])("does not open stored URI %s", (input) => {
  expect(webLinkHref(input)).toBeUndefined();
});
