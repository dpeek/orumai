import type { ItemSource } from "./item-sync-contract.ts";
import * as Soup from "./soup.ts";

// Read through the shell's Soup owner. An explicit source must never
// fall back to the account's initial workspace.
export const routeItems = (soup: Soup.Model, scope?: ItemSource) => {
  if (scope) {
    const sync = Soup.syncFor(soup, scope);
    return {
      index: Soup.snapshot(soup, scope),
      readable: Soup.readable(soup, scope),
      failed: sync?.status === "unavailable" || sync?.status === "access-lost",
    };
  }
  const initial = Soup.initialSource(soup);
  return {
    index: Soup.snapshot(soup),
    readable: initial ? Soup.readable(soup, initial) : soup.sources === null,
    failed: Soup.initialUnavailable(soup),
  };
};
