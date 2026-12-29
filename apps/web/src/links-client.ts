import {
  type CreationBinding,
  creationError,
  creationHeaders,
} from "./creation-destination.ts";
import {
  Link,
  LinkList,
  linkPath,
  linksPath,
  normalizeLinkUrl,
  SaveLink,
} from "@orumai/core/links";
import { Effect, Schema } from "effect";

import { itemsFallbackHeader, itemVersionOf } from "./item-sync-contract.ts";
import { linksAccountHeader } from "./links-contract.ts";

export { linksPage } from "./items-contract.ts";

const isSaveLink = Schema.is(SaveLink);
const bareWebAddress =
  /^(?:localhost|\[[^\]]+\]|[^./:?#\\\s]+(?:\.[^./:?#\\\s]+)+)\.?(?::\d+)?(?:[/?#]|$)/i;

const withDefaultWebProtocol = (value: string) => {
  const text = value.trim();
  const address = text.replace(/^\/\//, "");
  return bareWebAddress.test(address) && !address.includes("\\")
    ? `https://${address}`
    : text;
};

export const webLinkHref = (value: string) => {
  const address = withDefaultWebProtocol(value);
  const url = /^https?:\/\//iu.test(address) ? URL.parse(address) : null;
  return url && !url.username && !url.password ? url.href : undefined;
};

export const parseLinkInput = (value: string): typeof SaveLink.Type | null => {
  const input = { url: withDefaultWebProtocol(value) };
  return isSaveLink(input) ? { url: normalizeLinkUrl(input.url) } : null;
};

export const readLinks = (accountId: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(linksPath, {
      signal,
      cache: "no-store",
      headers: { [linksAccountHeader]: accountId, [itemsFallbackHeader]: "1" },
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error("Could not load links");
    const itemVersion = itemVersionOf(response);
    if (itemVersion === null) throw new Error("Invalid Links list version");
    return {
      itemVersion,
      links: Schema.decodeUnknownSync(LinkList)(await response.json()),
    };
  });

export const saveLink = (
  accountId: string,
  url: string,
  destination?: CreationBinding,
  requestId?: string,
) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(linksPath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [linksAccountHeader]: accountId,
        ...creationHeaders(destination),
      },
      body: JSON.stringify({ url, requestId }),
      signal,
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok)
      throw new Error(await creationError(response, "Could not save link"));
    return {
      link: Schema.decodeUnknownSync(Link)(await response.json()),
      itemVersion: itemVersionOf(response),
    };
  });

export const deleteLink = (accountId: string, id: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(linkPath(id), {
      method: "DELETE",
      headers: {
        "x-effect-auth-csrf": "1",
        [linksAccountHeader]: accountId,
      },
      signal,
    });
    if (response.status === 401 || response.status === 403) return null;
    if (response.status !== 204 && response.status !== 404)
      throw new Error("Could not delete link");
    return { itemVersion: itemVersionOf(response) };
  });
