import { expect, it } from "@effect/vitest";
import {
  authorizationFromFragment,
  bitwardenSignInUrl,
} from "./bitwarden-connection.ts";
import {
  connectionPages,
  rootBitwardenAuthorization,
} from "./connection-routes.ts";

const origin = "https://orumai.app";
const id = "522f353b-1de7-4595-8b40-11a8d7f66230";
const bitwardenFragment = "#/sso?clientId=browser&state=pending";
const target = (path: string) =>
  rootBitwardenAuthorization(new URL(path, origin));

it("serves connection pages at their dedicated paths", () => {
  expect(connectionPages).toEqual([
    "/connect/cli",
    "/connect/extension",
    "/connect/bitwarden",
    "/connect/mcp",
  ]);
});

it("does not redirect retired root connection links to connection pages", () => {
  for (const path of [
    `/?connect-cli=${id}`,
    `/#connect-extension=${id}`,
    `/#connect-vault-extension=${id}`,
    "/?connect-mcp=1",
    "/#cli-access",
  ]) {
    expect(target(path)).toBeNull();
  }
});

it("keeps stock Bitwarden SSO and the dedicated sign-in handoff working", () => {
  const authorization = new URL(target("/" + bitwardenFragment)!, origin);
  expect(authorization.pathname).toBe("/identity/connect/authorize");
  expect(authorization.searchParams.get("client_id")).toBe("browser");
  expect(authorization.searchParams.get("state")).toBe("pending");
  expect(target("/?connectBitwarden=1" + bitwardenFragment)).toBe(
    authorization.pathname + authorization.search,
  );
  const signIn = bitwardenSignInUrl(authorization);
  expect(signIn.pathname).toBe("/connect/bitwarden");
  expect(rootBitwardenAuthorization(signIn)).toBeNull();
  expect(authorizationFromFragment(signIn)).toBe(
    authorization.pathname + authorization.search,
  );
});
