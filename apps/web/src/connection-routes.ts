import { cliConnectionPage } from "@orumai/core/cli-auth";
import { extensionConnectionPage } from "@orumai/core/extension-auth";
import {
  authorizationFromFragment,
  bitwardenSignInPath,
} from "./bitwarden-connection.ts";
import { mcpLoginPath } from "./mcp-access-contract.ts";

export const connectionPages: readonly string[] = [
  cliConnectionPage,
  extensionConnectionPage,
  bitwardenSignInPath,
  mcpLoginPath,
];

// The stock Bitwarden client starts SSO at the server origin.
export const rootBitwardenAuthorization = (url: URL) =>
  url.pathname === "/" ? authorizationFromFragment(url) : null;
