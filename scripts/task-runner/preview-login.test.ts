import { expect, it } from "@effect/vitest";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listenForPreviews } from "./preview-proxy.ts";
import { legacyChatLogin } from "./preview-login.ts";

const host = "one--chat.preview.example";
const name = "__Host-effect-auth-session";
const session = name + "=active; Path=/; Secure; HttpOnly; SameSite=Lax";
const manual = "__Host-oru-login=manual";
const login = { email: "fixture@example.test", password: "only-in-fixture" };
async function fixture(enabled = true) {
  const calls: string[] = [];
  let result = 200;
  let cookie = session;
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      calls.push(path);
      const received = req.headers.get("cookie") ?? "";
      if (
        req.headers.has("cf-access-jwt-assertion") ||
        received.includes("CF_Authorization") ||
        received.includes("__Host-oru-login")
      )
        return new Response(null, { status: 400 });
      if (path === "/api/me")
        return new Response(null, {
          status: received === name + "=active" ? 200 : 401,
        });
      if (path === "/api/auth/signIn") {
        if (
          req.method !== "POST" ||
          received ||
          req.headers.get("x-effect-auth-csrf") !== "1" ||
          req.headers.get("origin") !== new URL(req.url).origin ||
          (await req.text()) !== JSON.stringify({ payload: login })
        )
          return new Response(null, { status: 400 });
        const headers = new Headers({ location: "/unexpected" });
        headers.append("Set-Cookie", "unrelated=value");
        headers.append("Set-Cookie", cookie);
        return new Response("private sign-in body", {
          status: result,
          headers,
        });
      }
      if (path === "/api/auth/signOut")
        return new Response(null, {
          status: result,
          headers: {
            "Set-Cookie": name + "=; Max-Age=0; Secure; HttpOnly; Path=/",
          },
        });
      return new Response("workspace", {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
  const gateway = await listenForPreviews(
    new Map([["one.preview.example", "project"]]),
    0,
    async () => ({
      ready: Promise.resolve({
        url: app.url,
        signal: new AbortController().signal,
        ...(enabled ? { login } : {}),
      }),
      release() {},
    }),
    {
      domain: "preview.example",
      authorized: async (token) => token === "signed",
    },
  );
  const visit = async (
    path = "/app",
    cookie = "",
    extra: Record<string, string> = {},
    method = "GET",
  ) => {
    const response = await fetch("http://127.0.0.1:" + gateway.port + path, {
      method,
      redirect: "manual",
      headers: {
        host,
        "x-forwarded-proto": "https",
        "cf-access-jwt-assertion": "signed",
        accept: "text/html",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        cookie: "CF_Authorization=access; " + cookie,
        ...extra,
      },
    });
    return {
      status: response.status,
      body: await response.text(),
      cookies: response.headers.getSetCookie(),
      location: response.headers.get("location"),
    };
  };
  return {
    visit,
    calls,
    status: (value: number) => {
      result = value;
    },
    cookie: (value: string) => {
      cookie = value;
    },
    async [Symbol.asyncDispose]() {
      gateway.close();
      await app.stop(true);
    },
  };
}

it("uses the real preview auth flow on document visits and reuses valid sessions", async () => {
  await using f = await fixture();
  expect(await f.visit("/app/tasks?view=board", "other=browser")).toMatchObject(
    { status: 200, cookies: [session], body: "workspace" },
  );
  expect(f.calls.splice(0)).toEqual(["/api/auth/signIn", "/app/tasks"]);
  expect((await f.visit("/", name + "=active; other=omit")).cookies).toEqual(
    [],
  );
  expect(f.calls.splice(0)).toEqual(["/api/me", "/"]);
  expect((await f.visit("/app", name + "=stale")).cookies).toEqual([session]);
  expect(f.calls).toEqual(["/api/me", "/api/auth/signIn", "/app"]);
});
it("requires Access and opt-in, skipping API calls, embedded pages and auth screens", async () => {
  await using disabled = await fixture(false);
  expect((await disabled.visit()).cookies).toEqual([]);
  expect(disabled.calls).toEqual(["/app"]);
  await using f = await fixture();
  expect(
    (await f.visit("/app", "", { "cf-access-jwt-assertion": "bad" })).status,
  ).toBe(403);
  expect(f.calls).toEqual([]);
  await f.visit("/app", "", { "sec-fetch-dest": "iframe" });
  await f.visit("/app", "", { "sec-fetch-mode": "cors" });
  await f.visit("/app", "", {}, "POST");
  await f.visit("/api/health");
  await f.visit("/forgot-password");
  expect(f.calls).toEqual([
    "/app",
    "/app",
    "/app",
    "/api/health",
    "/forgot-password",
  ]);
});
it("preserves sign-out and supports switching back to automatic login without losing the deep link", async () => {
  await using f = await fixture();
  const out = await f.visit("/api/auth/signOut", name + "=active", {}, "POST");
  expect(out.cookies).toHaveLength(2);
  expect(out.cookies[1]).toContain(
    manual + "; Secure; HttpOnly; SameSite=Lax; Path=/",
  );
  expect((await f.visit("/app", manual)).cookies).toEqual([]);
  const off = await f.visit("/app?oru-login=manual");
  expect(off.cookies[0]).toContain(manual);
  const on = await f.visit("/app/tasks?oru-login=auto&test=1", manual, {
    "sec-fetch-dest": "empty",
  });
  expect(on.location).toBe("https://" + host + "/app/tasks?test=1");
  expect(on.status).toBe(303);
  expect(on.cookies[0]).toContain("Max-Age=0");
  expect(f.calls).toEqual(["/api/auth/signOut", "/app"]);
  f.status(401);
  expect(
    (await f.visit("/api/auth/signOut", "", {}, "POST")).cookies,
  ).toHaveLength(1);
});
it("leaves the login form available on failure or a redirect, and rejects domain cookies", async () => {
  await using f = await fixture();
  for (const status of [401, 302, 500]) {
    f.status(status);
    expect(await f.visit()).toMatchObject({
      status: 200,
      cookies: [],
      body: "workspace",
    });
  }
  expect(f.calls).not.toContain("/unexpected");
  f.status(200);
  f.cookie(session + "; Domain=preview.example");
  expect((await f.visit()).cookies).toEqual([]);
});
it("limits old chat credentials to the private runner file in the disposable checkout", async () => {
  const run = await mkdtemp(join(tmpdir(), "oru-old-chat-"));
  try {
    const dir = join(run, "checkout", ".alchemy");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "runner.env");
    const password = "a".repeat(43);
    await writeFile(
      file,
      'OWNER_EMAIL="owner@orumai.test"\nOWNER_PASSWORD=' + password + "\n",
      { mode: 0o600 },
    );
    expect((await legacyChatLogin(run, file))?.password).toBe(password);
    expect(
      await legacyChatLogin(run, join(dir, "prod_snapshot.env")),
    ).toBeUndefined();
    await rm(file);
    await symlink(join(run, "checkout"), file);
    expect(await legacyChatLogin(run, file)).toBeUndefined();
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});
