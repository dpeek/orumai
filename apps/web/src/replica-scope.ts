import { Schema } from "effect";
import { ItemSource } from "./item-sync-contract.ts";

const prefix = "orumai-soup:";
const Scope = Schema.Tuple([
  Schema.String,
  ItemSource.fields.workspaceId,
  ItemSource.fields.accessRevision,
]);
const decodeScope = Schema.decodeUnknownOption(Schema.fromJsonString(Scope));

export const replicaScope = (accountId: string, source: ItemSource) =>
  prefix +
  JSON.stringify([accountId, source.workspaceId, source.accessRevision]);

export const parseReplicaScope = (key: unknown) => {
  if (typeof key !== "string" || !key.startsWith(prefix)) return null;
  const decoded = decodeScope(key.slice(prefix.length));
  return decoded._tag === "Some" ? decoded.value : null;
};

export const cacheViewer = (key: unknown) => parseReplicaScope(key)?.[0] ?? key;

const revoked = new Set<string>();
const channel = new EventTarget();
export const scopeRevoked = (scope: string) => {
  if (revoked.has(scope)) return true;
  try {
    return localStorage.getItem(scope) === "revoked";
  } catch {
    return false;
  }
};

export const revokeScope = (scope: string) => {
  revoked.add(scope);
  try {
    localStorage.setItem(scope, "revoked");
  } catch {
    // Storage can be unavailable. Still fence requests and feeds in this tab.
  }
  channel.dispatchEvent(new Event(scope));
};

export const onScopeRevoked = (scope: string, stop: () => void) => {
  const storage = (event: StorageEvent) => {
    if (event.key === scope && event.newValue === "revoked") stop();
  };
  channel.addEventListener(scope, stop);
  globalThis.addEventListener?.("storage", storage);
  return () => {
    channel.removeEventListener(scope, stop);
    globalThis.removeEventListener?.("storage", storage);
  };
};
