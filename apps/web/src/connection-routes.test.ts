import { expect, it } from "@effect/vitest";
import { legacyConnectionTarget } from "./connection-routes.ts";

const origin = "https://orumai.app";
const id = "522f353b-1de7-4595-8b40-11a8d7f66230";
const bitwardenFragment = "#/sso?clientId=browser&state=pending";
const target = (path: string) => legacyConnectionTarget(new URL(path, origin));

it("keeps existing CLI, extension, and MCP browser links working", () => {
  expect(target(`/?connect-cli=${id}`)).toBe(`/connect/cli?connect-cli=${id}`);
  expect(target(`/#connect-extension=${id}`)).toBe(
    `/connect/extension#connect-extension=${id}`,
  );
  expect(target(`/#connect-vault-extension=${id}`)).toBe(
    `/connect/extension#connect-vault-extension=${id}`,
  );
  expect(target("/?connect-mcp=1")).toBe("/connect/mcp");
  expect(target("/#cli-access")).toBeNull();
  expect(target(`/connect/cli?connect-cli=${id}`)).toBeNull();
});

it("leaves the stock Bitwarden entry at the protocol endpoint and resumes old sign-in links", () => {
  const authorization = new URL(target("/" + bitwardenFragment)!, origin);
  expect(authorization.pathname).toBe("/identity/connect/authorize");
  expect(authorization.searchParams.get("client_id")).toBe("browser");
  expect(authorization.searchParams.get("state")).toBe("pending");
  expect(target("/?connectBitwarden=1" + bitwardenFragment)).toBe(
    "/connect/bitwarden" + bitwardenFragment,
  );
});
