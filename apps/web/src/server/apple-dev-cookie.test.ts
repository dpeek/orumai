import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { appleDevCookie } from "./apple-dev-cookie.ts";
import { sessionCookieName } from "./auth.ts";
import { email, password, setupWorker } from "./worker-test-fixture.ts";

const origin = "http://localhost:1337";
const agent = "Mozilla/5.0 AppleWebKit/605.1.15 OrumaiDev/1";
const dev = "orumai-dev-session";
const adapter = (cookie: string, host = origin, server = host, ua = agent) => {
  const url = new URL("/api/me", host);
  const req = new Request(url, { headers: { cookie, "user-agent": ua } });
  return appleDevCookie(req, url, server);
};

it("leaves every other origin and client on the standard cookie", () => {
  for (const host of [
    "https://orumai.app",
    "https://localhost:1337",
    "http://127.0.0.1:1337",
    "http://localhost.example:1337",
    "http://localhost",
    "http://localhost:1023",
  ])
    expect(adapter("", host)).toBeUndefined();
  expect(adapter("", origin, "http://localhost:1444")).toBeUndefined();
  for (const ua of ["", "OrumaiDev/10", "XOrumaiDev/1", "OrumaiDev/1.1"])
    expect(adapter("", origin, origin, ua)).toBeUndefined();
});

it("preserves unrelated cookies and rejects ambiguous dev sessions", async () => {
  const standard = sessionCookieName + "=native";
  const cookie = `theme=dark; ${standard}; ${dev}=web; ${dev}-extra=x`;
  const adapterForDev = adapter(cookie)!;
  expect(adapterForDev.request.headers.get("cookie")).toBe(
    `theme=dark; ${dev}-extra=x; ${sessionCookieName}=web`,
  );
  expect(adapter(standard)?.request.headers.get("cookie")).toBeNull();
  expect(
    adapter(cookie + "; " + dev + "=other")?.request.headers.get("cookie"),
  ).toBe(`theme=dark; ${dev}-extra=x`);

  const other = "theme=dark; Expires=Fri, 31 Dec 2038 23:59:59 GMT";
  const expiry = "=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax";
  const response = new Response("expired", {
    status: 401,
    statusText: "Expired",
  });
  response.headers.append("set-cookie", other);
  response.headers.append("set-cookie", standard);
  response.headers.append("set-cookie", sessionCookieName + expiry);
  const result = adapterForDev.response(response);
  expect(result.headers.getSetCookie()).toEqual([other, dev + expiry]);
  expect(result.status).toBe(401);
  expect(result.statusText).toBe("Expired");
  expect(await result.text()).toBe("expired");
});

it("signs the local WebView in and out without changing other clients", async () => {
  using sqlite = new Database(":memory:");
  const { request, signIn, cookies, finishWork } = await setupWorker(sqlite, {
    APP_ORIGIN: origin,
  });
  const web = (path: string, cookie: string, body?: object) =>
    request(path, {
      method: body ? "POST" : "GET",
      headers: {
        origin,
        cookie,
        "user-agent": agent,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const login = await web("/api/auth/signIn", "", {
    payload: { email, password },
  });
  expect(login.status).toBe(200);
  const cookie = cookies(login);
  expect(cookie).toMatch(/^orumai-dev-session=/);
  const header = login.headers.getSetCookie()[0]!;
  for (const attribute of [
    "Secure",
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=",
  ])
    expect(header).toContain(attribute);
  expect((await web("/api/me", cookie)).status).toBe(200);
  expect((await request("/api/me", { headers: { cookie } })).status).toBe(401);
  const native = cookies(await signIn(password));
  expect(native.startsWith(sessionCookieName + "=")).toBe(true);
  expect((await web("/api/me", native)).status).toBe(401);
  const logout = await web("/api/auth/signOut", cookie, {});
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie()[0]).toMatch(
    /^orumai-dev-session=;.*Max-Age=0/,
  );
  expect((await web("/api/me", cookie)).status).toBe(401);
  expect(
    (await request("/api/me", { headers: { cookie: native } })).status,
  ).toBe(200);
  await finishWork();
});
