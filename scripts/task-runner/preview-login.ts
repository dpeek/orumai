import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
} from "node:http";
import { isWorkspacePath } from "../../packages/core/src/index.ts";
import { devFixtureEmail, devFixturePassword } from "../dev-fixture-login.ts";

const sessionName = "__Host-effect-auth-session";
const preference = "__Host-oru-login";
const manual = preference + "=manual; Secure; HttpOnly; SameSite=Lax; Path=/";
const automatic =
  preference + "=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";

type Target = { url: URL; socketPath?: string; signal: AbortSignal };
export type FixtureLogin = { email: string; password: string };
export const seededLogin: FixtureLogin = {
  email: devFixtureEmail,
  password: devFixturePassword,
};

// The original project chat snapshot predates fixtureLogin. It generates a
// random owner password in the disposable checkout. Never follow a path
// supplied by a session or look in a developer's working tree.
export async function legacyChatLogin(run: string, declared?: string) {
  const root = await realpath(run);
  const relative = "checkout/.alchemy/runner.env";
  const file = join(root, relative);
  if (declared !== file && declared !== join(run, relative)) return;
  if ((await realpath(file)) !== file) return;
  await using handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const stat = await handle.stat();
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 4096 ||
    (stat.mode & 0o077) !== 0 ||
    (await lstat(file)).ino !== stat.ino ||
    (await realpath(file)) !== file
  )
    return;
  const env = await handle.readFile("utf8");
  const password = /^OWNER_PASSWORD=([A-Za-z0-9_-]{43})$/mu.exec(env)?.[1];
  if (password && env.includes('OWNER_EMAIL="owner@orumai.test"\n'))
    return { email: devFixtureEmail, password };
}

// Use only the session transport. In particular, never fall back to a recorded
// TCP port for live tasks, follow a redirect, or forward a visitor's headers.
function authRequest(target: Target, auth: string | FixtureLogin) {
  const check = typeof auth === "string";
  const body = check ? undefined : JSON.stringify({ payload: auth });
  return new Promise<{ status: number; cookies: string[] }>(
    (resolve, reject) => {
      const req = request(
        target.url,
        {
          ...(target.socketPath ? { socketPath: target.socketPath } : {}),
          agent: false,
          method: check ? "GET" : "POST",
          path: check ? "/api/me" : "/api/auth/signIn",
          signal: AbortSignal.any([target.signal, AbortSignal.timeout(5000)]),
          headers: {
            origin: target.url.origin,
            ...(target.socketPath ? { connection: "keep-alive" } : {}),
            ...(check
              ? { cookie: auth }
              : {
                  "content-type": "application/json",
                  "content-length": String(Buffer.byteLength(body!)),
                  "x-effect-auth-csrf": "1",
                }),
          },
        },
        (response) => {
          response.on("error", reject);
          response.resume();
          resolve({
            status: response.statusCode ?? 0,
            cookies: response.headers["set-cookie"] ?? [],
          });
        },
      );
      req.once("error", reject);
      req.end(body);
    },
  );
}

export function loginNavigation(req: IncomingMessage, origin: string) {
  if (
    req.method !== "GET" ||
    req.headers["sec-fetch-mode"] !== "navigate" ||
    // Chrome preserves navigate but changes document to empty when the
    // workspace service worker forwards fetch(event.request).
    (req.headers["sec-fetch-dest"] !== "document" &&
      req.headers["sec-fetch-dest"] !== "empty") ||
    !req.headers.accept?.includes("text/html")
  )
    return;
  const url = new URL(req.url!, origin);
  if (
    url.origin === origin &&
    (isWorkspacePath(url.pathname) || url.pathname === "/")
  )
    return url;
}

export function loginPreference(url: URL) {
  const mode = url.searchParams.get("oru-login");
  if (mode !== "manual" && mode !== "auto") return;
  url.searchParams.delete("oru-login");
  return {
    location: url.href,
    "cache-control": "private, no-store",
    "set-cookie": mode === "manual" ? manual : automatic,
  };
}

export function takeLoginPreference(headers: IncomingHttpHeaders) {
  const cookies = headers.cookie?.split(";").map((c) => c.trim()) ?? [];
  const app = cookies.filter((c) => !c.startsWith(preference + "="));
  if (app.length) headers.cookie = app.join("; ");
  else delete headers.cookie;
  return cookies.includes(preference + "=manual");
}

export function rememberSignOut(
  req: IncomingMessage,
  response: IncomingMessage,
  headers: IncomingHttpHeaders,
) {
  if (
    req.method === "POST" &&
    req.url?.split("?")[0] === "/api/auth/signOut" &&
    response.statusCode &&
    response.statusCode >= 200 &&
    response.statusCode < 300
  )
    (headers["set-cookie"] ??= []).push(manual);
}

export async function signInPreview(
  target: Target,
  login: FixtureLogin,
  cookie?: string,
) {
  const session = cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(sessionName + "="));
  if (session) {
    const check = await authRequest(target, session);
    if (check.status !== 401 && check.status !== 403) return;
  }
  const result = await authRequest(target, login);
  if (result.status < 200 || result.status >= 300) return;
  // Let the app own session expiry, and keep all other cookies out of the exchange.
  return result.cookies.find(
    (c) =>
      c.startsWith(sessionName + "=") &&
      !c.startsWith(sessionName + "=;") &&
      /;\s*Secure(?:;|$)/iu.test(c) &&
      /;\s*HttpOnly(?:;|$)/iu.test(c) &&
      /;\s*Path=\/(?:;|$)/iu.test(c) &&
      !/;\s*Domain=/iu.test(c),
  );
}
