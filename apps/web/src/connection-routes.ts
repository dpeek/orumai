import { cliConnectionPage, cliLoginQuery } from "@orumai/core/cli-auth";
import {
  extensionApprovalHash,
  extensionConnectionPage,
  vaultExtensionApprovalHash,
} from "@orumai/core/extension-auth";
import {
  authorizationFromFragment,
  bitwardenSignInPath,
  bitwardenSignInQuery,
} from "./bitwarden-connection.ts";
import { mcpLoginPath, mcpLoginQuery } from "./mcp-access-contract.ts";

export const connectionPages: readonly string[] = [
  cliConnectionPage,
  extensionConnectionPage,
  bitwardenSignInPath,
  mcpLoginPath,
];

export const legacyConnectionTarget = (url: URL) => {
  if (url.pathname !== "/") return null;

  const bitwarden = authorizationFromFragment(url);
  if (bitwarden)
    return url.searchParams.get(bitwardenSignInQuery) === "1"
      ? `${bitwardenSignInPath}${url.hash}`
      : bitwarden;
  if (url.searchParams.get(mcpLoginQuery) === "1") return mcpLoginPath;

  const cli = url.searchParams.get(cliLoginQuery);
  if (cli !== null)
    return `${cliConnectionPage}?${new URLSearchParams({ [cliLoginQuery]: cli })}`;
  if (
    url.hash.startsWith(extensionApprovalHash) ||
    url.hash.startsWith(vaultExtensionApprovalHash)
  )
    return `${extensionConnectionPage}${url.hash}`;
  return null;
};
