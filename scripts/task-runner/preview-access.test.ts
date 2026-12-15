import { expect, it } from "@effect/vitest";
import { generateKeyPair, SignJWT } from "jose";
import { previewAccess } from "./preview-access.ts";
import { listenForPreviews } from "./preview-proxy.ts";

const config = { domain: "preview.example", team: "test", aud: "a".repeat(64) };
const issuer = "https://test.cloudflareaccess.com";

it("rejects invalid configuration and requires signed, unexpired tokens for this app and team", async () => {
  expect(() => previewAccess({ ...config, team: "example.org/" })).toThrow();
  expect(() => previewAccess({ ...config, aud: "" })).toThrow();
  const key = await generateKeyPair("RS256");
  const auth = previewAccess(config, async () => key.publicKey);
  const token = (fields: Record<string, unknown>, signer = key.privateKey) =>
    new SignJWT({
      iss: issuer,
      aud: [config.aud],
      exp: Math.floor(Date.now() / 1000) + 60,
      ...fields,
    })
      .setProtectedHeader({ alg: "RS256" })
      .sign(signer);
  expect(await auth.authorized(await token({}))).toBe(true);
  for (const value of [
    undefined,
    "invalid",
    await token({ exp: 1 }),
    await token({ exp: undefined }),
    await token({ aud: "wrong" }),
    await token({ iss: "https://other.cloudflareaccess.com" }),
    await token({}, (await generateKeyPair("RS256")).privateKey),
  ])
    expect(await auth.authorized(value)).toBe(false);
});

it("gates checkout and forwarding, preserves HTTPS redirects and isolates Access credentials", async () => {
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/base")
        return new Response(
          '<base href="https://other.example/"><link rel="manifest" href="/manifest.webmanifest">',
          { headers: { "Content-Type": "text/html", ETag: "original" } },
        );
      if (new URL(req.url).pathname === "/app")
        return new Response(
          '<base href="/" /><link rel="manifest" href="/manifest.webmanifest" /><link rel="manifest" href="https://other.example/manifest.webmanifest" />',
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              ETag: "original",
            },
          },
        );
      if (new URL(req.url).pathname === "/module.js")
        return new Response("export const title = 'preview';\n".repeat(1000), {
          headers: { "Content-Type": "text/javascript" },
        });
      if (new URL(req.url).pathname === "/redirect")
        return Response.redirect(new URL("/target", req.url));
      const headers = new Headers({
        "Cache-Control": "public",
        "CDN-Cache-Control": "public",
      });
      const origin = req.headers.get("origin");
      if (origin) {
        headers.set(
          "Access-Control-Allow-Origin",
          new URL(req.url).pathname === "/other"
            ? "https://other.example"
            : origin,
        );
        headers.set("Vary", "Origin");
      }
      headers.append(
        "Set-Cookie",
        "session=yes; Domain=preview.example; Secure",
      );
      headers.append("Set-Cookie", "CF_Authorization=bad");
      return Response.json(Object.fromEntries(req.headers), { headers });
    },
  });
  let starts = 0;
  const proxy = await listenForPreviews(
    new Map([["one.preview.example", "repo"]]),
    0,
    async () => {
      starts++;
      return {
        ready: Promise.resolve({
          url: app.url,
          signal: new AbortController().signal,
        }),
        release() {},
      };
    },
    { domain: config.domain, authorized: async (token) => token === "signed" },
  );
  const host = "one--main.preview.example";
  const visit = (path: string, headers: Record<string, string> = {}) =>
    fetch("http://127.0.0.1:" + proxy.port + path, {
      redirect: "manual",
      headers: {
        host,
        "x-forwarded-proto": "https",
        "cf-access-jwt-assertion": "signed",
        ...headers,
      },
    });
  try {
    expect(
      (await visit("/", { "cf-access-jwt-assertion": "bad" })).status,
    ).toBe(403);
    expect((await visit("/", { "x-forwarded-proto": "http" })).status).toBe(
      403,
    );
    expect((await visit("/", { host: "one.localhost" })).status).toBe(404);
    expect(
      (await visit("/", { host: "one.preview.example.evil.test" })).status,
    ).toBe(404);
    expect(starts).toBe(0);
    const page = await visit("/app", { accept: "text/html" });
    expect(page.headers.get("etag")).toBeNull();
    const html = await page.text();
    expect(html).toContain(
      'href="/manifest.webmanifest" crossorigin="use-credentials"',
    );
    expect(html).toContain(
      '<link rel="manifest" href="https://other.example/manifest.webmanifest" />',
    );
    expect(Number(page.headers.get("content-length"))).toBe(
      Buffer.byteLength(html),
    );
    const external = await visit("/base", { accept: "text/html" });
    expect(external.headers.get("etag")).toBe("original");
    expect(await external.text()).not.toContain("use-credentials");
    const module = await visit("/module.js", { "accept-encoding": "gzip, br" });
    expect(module.headers.get("content-encoding")).toBe("gzip");
    expect(await module.text()).toBe(
      "export const title = 'preview';\n".repeat(1000),
    );
    const identity = await visit("/module.js", {
      "accept-encoding": "gzip;q=0",
    });
    expect(identity.headers.has("content-encoding")).toBe(false);
    const alias = await visit("/deep?oru-branch=feat/Foo", {
      host: "one.preview.example",
    });
    expect(alias.headers.get("location")).toMatch(
      /^https:\/\/branch-[a-f0-9]+\.preview\.example\/deep$/u,
    );
    expect((await visit("/redirect")).headers.get("location")).toBe(
      "https://" + host + "/target",
    );
    const result = await visit("/", {
      origin: "https://" + host,
      "cf-access-authenticated-user-email": "private",
      "cf-access-client-secret": "secret",
      cookie: "CF_Authorization=secret; session=local; __cf_bm=secret",
    });
    expect(result.status).toBe(200);
    expect(result.headers.get("access-control-allow-origin")).toBe(
      "https://" + host,
    );
    expect(result.headers.get("vary")).toBe("Origin");
    expect((await visit("/")).headers.has("access-control-allow-origin")).toBe(
      false,
    );
    expect(
      (await visit("/other", { origin: "https://" + host })).headers.get(
        "access-control-allow-origin",
      ),
    ).toBe("https://other.example");
    expect((await visit("/", { origin: "https://other.example" })).status).toBe(
      403,
    );
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("cdn-cache-control")).toBeNull();
    expect(result.headers.getSetCookie()).toEqual(["session=yes; Secure"]);
    const forwarded = (await result.json()) as Record<string, string>;
    expect(forwarded.cookie).toBe("session=local");
    expect(forwarded.origin).toBe(app.url.origin);
    expect(
      Object.keys(forwarded).filter(
        (name) => name.startsWith("cf-") || name.startsWith("x-forwarded-"),
      ),
    ).toEqual([]);
  } finally {
    proxy.close();
    await app.stop(true);
  }
});

it("queues bursts of browser imports instead of opening every upstream connection at once", async () => {
  let active = 0;
  let peak = 0;
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      peak = Math.max(peak, ++active);
      await Bun.sleep(25);
      active--;
      return new Response("export default true");
    },
  });
  const proxy = await listenForPreviews(
    new Map([["one.preview.example", "repo"]]),
    0,
    async () => ({
      ready: Promise.resolve({
        url: app.url,
        signal: new AbortController().signal,
      }),
      release() {},
    }),
    { domain: config.domain, authorized: async (token) => token === "signed" },
  );
  try {
    const responses = await Promise.all(
      Array.from({ length: 64 }, async (_, i) => {
        const result = await fetch(
          "http://127.0.0.1:" + proxy.port + "/" + i + ".js",
          {
            headers: {
              host: "one.preview.example",
              "x-forwarded-proto": "https",
              "cf-access-jwt-assertion": "signed",
            },
          },
        );
        return result.text();
      }),
    );
    expect(new Set(responses)).toEqual(new Set(["export default true"]));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(24);
  } finally {
    proxy.close();
    await app.stop(true);
  }
});
