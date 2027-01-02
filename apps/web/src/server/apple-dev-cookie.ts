import { sessionCookieName } from "./auth.ts";

const devName = "orumai-dev-session";

// WebKit refuses the __Host- prefix over HTTP localhost. Keep the standard
// Secure, HttpOnly cookie inside the Worker and rename only at the boundary
// of the local Mac app's WebView. The UA selects a format, never authority.
export const appleDevCookie = (request: Request, url: URL, origin: string) => {
  if (
    url.protocol !== "http:" ||
    url.hostname !== "localhost" ||
    Number(url.port) < 1024 ||
    origin !== url.origin ||
    !/(?:^|\s)OrumaiDev\/1(?:\s|$)/.test(
      request.headers.get("user-agent") ?? "",
    )
  )
    return;

  const cookie = request.headers.get("cookie");
  if (cookie) {
    const other: string[] = [];
    const sessions: string[] = [];
    for (const pair of cookie.split(";")) {
      const separator = pair.indexOf("=");
      const name = separator < 0 ? "" : pair.slice(0, separator).trim();
      if (name === devName) sessions.push(pair.slice(separator));
      else if (name !== sessionCookieName) other.push(pair.trim());
    }
    // Ignore any competing standard cookie and fail closed for duplicate
    // dev sessions rather than letting header order choose the account.
    if (sessions.length === 1) other.push(sessionCookieName + sessions[0]);
    const headers = new Headers(request.headers);
    if (other.length) headers.set("cookie", other.join("; "));
    else headers.delete("cookie");
    request = new Request(request, { headers });
  }
  return { request, response: renameSession };
};

const renameSession = (response: Response) => {
  const cookies = response.headers.getSetCookie();
  const session = cookies.findLast((value) =>
    value.startsWith(sessionCookieName + "="),
  );
  if (!session) return response;
  const result = new Response(response.body, response);
  result.headers.delete("set-cookie");
  for (const value of cookies) {
    if (
      !value.startsWith(sessionCookieName + "=") &&
      !value.startsWith(devName + "=")
    )
      result.headers.append("set-cookie", value);
  }
  result.headers.append(
    "set-cookie",
    devName + session.slice(sessionCookieName.length),
  );
  return result;
};
