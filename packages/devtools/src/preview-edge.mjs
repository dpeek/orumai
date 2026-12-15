// This module runs on Cloudflare. All aliases, routes and assets share this gate.
function uncached(response) {
  const result = new Response(response.body, response);
  result.headers.delete("Cloudflare-CDN-Cache-Control");
  result.headers.delete("CDN-Cache-Control");
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}

function forwardedRequest(request) {
  const headers = new Headers(request.headers);
  for (const key of request.headers.keys()) {
    if (key.startsWith("cf-access-")) headers.delete(key);
  }
  const cookies = headers
    .get("Cookie")
    ?.split(";")
    .filter((cookie) => !/^\s*CF_Authorization\s*=/i.test(cookie))
    .join(";");
  if (cookies) headers.set("Cookie", cookies);
  else headers.delete("Cookie");
  return new Request(request, { headers });
}

// Static Assets use a router that does not propagate ctx.access. Verify the
// Access assertion against the configured team's keys, on every alias.
function decode(part) {
  const bytes = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(bytes, (c) => c.charCodeAt(0));
}

function parse(part) {
  return JSON.parse(new TextDecoder().decode(decode(part)));
}

async function authorized(request, { team, aud }) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [header, payload, signature] = parts;
  const { alg, kid } = parse(header);
  if (alg !== "RS256" || typeof kid !== "string" || !kid) return false;
  const issuer = "https://" + team + ".cloudflareaccess.com";
  const { iss, aud: audiences, exp, nbf } = parse(payload);
  const now = Date.now() / 1000;
  if (
    iss !== issuer ||
    !Array.isArray(audiences) ||
    !audiences.includes(aud) ||
    !Number.isSafeInteger(exp) ||
    exp <= now ||
    (nbf !== undefined && (!Number.isSafeInteger(nbf) || nbf > now))
  )
    return false;

  const result = await fetch(issuer + "/cdn-cgi/access/certs", {
    redirect: "manual",
    cf: { cacheEverything: true, cacheTtl: 300 },
  });
  if (!result.ok) return false;
  const { keys } = await result.json();
  const jwk = keys.find((key) => key.kid === kid && key.kty === "RSA");
  if (!jwk) return false;
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, [
    "verify",
  ]);
  return crypto.subtle.verify(
    algorithm,
    key,
    decode(signature),
    new TextEncoder().encode(header + "." + payload),
  );
}

export function preview(app, expires, access) {
  return {
    async fetch(request, env, ctx) {
      if (Date.now() >= expires)
        return uncached(new Response("Preview expired.", { status: 410 }));
      const allowed = access
        ? await authorized(request, access).catch(() => false)
        : ctx.access;
      if (!allowed)
        return uncached(new Response("Access required.", { status: 403 }));
      const forwarded = forwardedRequest(request);
      return uncached(
        typeof app === "function"
          ? await new app(ctx, env).fetch(forwarded)
          : await app.fetch(forwarded, env, ctx),
      );
    },
  };
}
