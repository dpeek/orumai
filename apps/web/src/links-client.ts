import { workspacePath } from "@orumai/core";
import {
  Link,
  LinkList,
  linkPath,
  linksPath,
  normalizeLinkUrl,
  SaveLink,
} from "@orumai/core/links";
import { Effect, Schema } from "effect";

import {
  linksAccountHeader,
  linksSequenceHeader,
} from "./links-sync-contract.ts";

export const linksPage = `${workspacePath}/links`;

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

const sequenceOf = (response: Response) =>
  Number(response.headers.get(linksSequenceHeader) ?? 0);

export const readLinks = (accountId: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(linksPath, {
      signal,
      cache: "no-store",
      headers: { [linksAccountHeader]: accountId },
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error("Could not load links");
    return {
      sequence: sequenceOf(response),
      links: Schema.decodeUnknownSync(LinkList)(await response.json()),
    };
  });

export const saveLink = (accountId: string, url: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(linksPath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [linksAccountHeader]: accountId,
      },
      body: JSON.stringify({ url }),
      signal,
    });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Could not save link");
    return {
      link: Schema.decodeUnknownSync(Link)(await response.json()),
      sequence: sequenceOf(response),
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
    if (response.status === 401) return null;
    if (response.status !== 204 && response.status !== 404)
      throw new Error("Could not delete link");
    return sequenceOf(response);
  });
