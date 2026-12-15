import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { IncomingHttpHeaders } from "node:http";

export type PreviewAccess = {
  domain: string;
  orumaiFixtureLogin?: string;
  authorized: (assertion: string | string[] | undefined) => Promise<boolean>;
};

// The tunnel also requires Access. Validate independently before resolving
// Git refs, starting processes or forwarding WebSocket upgrades.
export function previewAccess(
  config: unknown,
  keys?: JWTVerifyGetKey,
): PreviewAccess {
  const { domain, team, aud, orumaiFixtureLogin } = (config ?? {}) as Record<
    string,
    unknown
  >;
  if (
    (orumaiFixtureLogin !== undefined &&
      (typeof orumaiFixtureLogin !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(orumaiFixtureLogin))) ||
    typeof domain !== "string" ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(domain) ||
    typeof team !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(team) ||
    typeof aud !== "string" ||
    !/^[a-f0-9]{64}$/u.test(aud)
  )
    throw new Error(
      "Expected domain, team and aud in the Cloudflare Access configuration.",
    );
  const issuer = "https://" + team + ".cloudflareaccess.com";
  const jwks =
    keys ?? createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
  return {
    domain,
    ...(orumaiFixtureLogin ? { orumaiFixtureLogin } : {}),
    async authorized(assertion) {
      if (typeof assertion !== "string" || !assertion) return false;
      try {
        await jwtVerify(assertion, jwks, {
          algorithms: ["RS256"],
          issuer,
          audience: aud,
          requiredClaims: ["exp"],
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

const accessCookie = /^\s*(?:cf_|__cf)/iu;

export function stripAccessHeaders(headers: IncomingHttpHeaders) {
  for (const name of Object.keys(headers)) {
    if (/^(?:cf-|x-forwarded-|forwarded$|true-client-ip$)/iu.test(name))
      delete headers[name];
  }
  const cookies = headers.cookie
    ?.split(";")
    .filter((cookie) => !accessCookie.test(cookie))
    .join(";")
    .trim();
  if (cookies) headers.cookie = cookies;
  else delete headers.cookie;
}

export function privateResponse(headers: IncomingHttpHeaders) {
  delete headers["cf-cache-status"];
  delete headers["cloudflare-cdn-cache-control"];
  delete headers["cdn-cache-control"];
  headers["cache-control"] = "private, no-store";
  // Restrict cookies to this preview, including when the app tries to
  // set a parent domain shared with other branches.
  if (headers["set-cookie"]) {
    headers["set-cookie"] = headers["set-cookie"]
      .filter((cookie) => !accessCookie.test(cookie))
      .map((cookie) => cookie.replace(/;\s*domain\s*=[^;]*/giu, ""));
  }
}
