import { Schema } from "effect";
import { invalidateReplicaScope } from "./browser-replica-caches.ts";
import { refreshItems } from "./item-replica.ts";
import {
  editorHeaders,
  itemReadHeaders,
  itemsAccessChangedStatus,
  itemsAccountHeader,
  itemsFallbackHeader,
  type ItemSource,
} from "./item-sync-contract.ts";
import { SavedView } from "./saved-views-contract.ts";

export const SavedViews = Schema.Array(SavedView);

export const readViews = async (
  path: string,
  accountId: string,
  signal: AbortSignal,
) => {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    cache: "no-store",
    headers: {
      ...itemReadHeaders,
      [itemsAccountHeader]: accountId,
      [itemsFallbackHeader]: "1",
    },
  });
  if (response.status === 401 || response.status === 403)
    return "session-expired";
  if (!response.ok) return null;
  return Schema.decodeUnknownSync(SavedViews)(await response.json());
};

export const writeView = async (
  path: string,
  accountId: string,
  input: { id: string; _tag: string },
  signal: AbortSignal,
  {
    source,
    noContent,
  }: {
    source?: ItemSource;
    noContent?: boolean;
  } = {},
) => {
  if (globalThis.navigator?.onLine === false) return "offline";
  const response = await fetch(path, {
    method: "POST",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    cache: "no-store",
    headers: {
      ...editorHeaders(source),
      [itemsAccountHeader]: accountId,
      "content-type": "application/json",
      "x-effect-auth-csrf": "1",
    },
    body: JSON.stringify(input),
  });
  if (response.status === 401 || response.status === 403)
    return "session-expired";
  if (source && response.status === itemsAccessChangedStatus) {
    void invalidateReplicaScope(accountId, source);
    return "failed";
  }
  if (source && response.status === 400) return "filters";
  if (response.status === 409 || response.status === 404) {
    refreshItems(accountId, source);
    return "conflict";
  }
  if (!response.ok) return "failed";
  if (noContent) {
    if (response.status !== 204) return "failed";
    refreshItems(accountId, source);
    return "deleted";
  }
  const view = Schema.decodeUnknownSync(SavedView)(await response.json());
  if (view.id !== input.id || view.workspaceId !== source?.workspaceId)
    return "failed";
  refreshItems(accountId, source);
  return view;
};
