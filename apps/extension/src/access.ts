import { defaultServerUrl } from "@orumai/core";
import {
  currentExtensionPath,
  extensionCodesConnectionHash,
  extensionConnectionPage,
  ExtensionRequestId,
  ExtensionSecret,
  extensionScopeHeader,
} from "@orumai/core/extension-auth";
import { Schema } from "effect";
import { Base64Url } from "effect/encoding";
import {
  readVaultSession,
  withExtensionLock,
  withVaultSession,
  writeVaultSession,
} from "./vault-session.ts";

const storageKey = "extensionConnection";
const legacyStorageKeys = ["connection", "vaultConnection"];
const Connection = Schema.Struct({
  id: ExtensionRequestId,
  secret: ExtensionSecret,
  approvalTab: Schema.Int,
  pendingUntil: Schema.Int,
});
const isConnection = Schema.is(Connection);
export type Connection = typeof Connection.Type;

export async function readConnection() {
  const connection = (await chrome.storage.local.get(storageKey))[storageKey];
  return isConnection(connection) ? connection : undefined;
}

export const readLegacyConnectionIds = async () => {
  const legacy = await Promise.all(
    legacyStorageKeys.map(
      async (key) => (await chrome.storage.local.get(key))[key],
    ),
  );
  return legacy.flatMap((connection) =>
    isConnection(connection) ? [connection.id] : [],
  );
};

const sameConnection = (a?: Connection, b?: Connection) =>
  a?.id === b?.id && a?.secret === b?.secret;

export const clearConnection = (connection: Connection) =>
  withExtensionLock(async () => {
    if (sameConnection(await readConnection(), connection)) {
      await writeVaultSession(null);
      await chrome.storage.local.remove(storageKey);
    }
  });

export const withVaultAccess = <T>(
  sessionId: string | null,
  connection: Connection,
  work: () => Promise<T>,
) =>
  withVaultSession(sessionId, async () => {
    if (sameConnection(await readConnection(), connection)) return work();
  });

export const clearVaultAccess = (connection?: Connection) =>
  withExtensionLock(async () => {
    if (
      sameConnection(await readConnection(), connection) &&
      (connection || (await readVaultSession()).unlock)
    )
      await writeVaultSession(null);
  });

export const serverRequest = (
  path: string,
  secret: string,
  init: RequestInit,
  signal: AbortSignal,
) => {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${secret}`);
  return fetch(new URL(path, defaultServerUrl), {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal,
  });
};

export const connect = () =>
  withExtensionLock(async () => {
    if (await readConnection()) return;
    const tab = await chrome.tabs.create({ active: false, url: "about:blank" });
    if (tab.id === undefined) throw new Error("Could not open approval tab");
    const connection: Connection = {
      id: crypto.randomUUID(),
      secret: `one_ext_${Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)))}`,
      approvalTab: tab.id,
      pendingUntil: Date.now() + 5 * 60 * 1000,
    };
    await chrome.storage.local.setAccessLevel({
      accessLevel: "TRUSTED_CONTEXTS",
    });
    await writeVaultSession(null);
    await chrome.storage.local.set({ [storageKey]: connection });
    try {
      await chrome.tabs.update(tab.id, {
        active: true,
        url: `${defaultServerUrl}${extensionConnectionPage}${extensionCodesConnectionHash}${connection.id}`,
      });
    } catch (error) {
      await chrome.storage.local.remove(storageKey);
      throw error;
    }
  });

type ConnectionStatus = "connected" | "links-only" | "disconnected" | "pending";

export async function connectionStatus(
  signal: AbortSignal,
): Promise<ConnectionStatus> {
  const connection = await readConnection();
  if (!connection) {
    await clearVaultAccess();
    return "disconnected";
  }
  const response = await serverRequest(
    currentExtensionPath,
    connection.secret,
    {},
    signal,
  );
  if (response.status === 204) {
    const scope = response.headers.get(extensionScopeHeader);
    if (
      scope !== "links-vault-and-codes" &&
      scope !== "links-and-vault" &&
      scope !== "links"
    )
      throw new Error("Unknown extension permissions");
    if (scope === "links") await clearVaultAccess(connection);
    if (connection.pendingUntil !== 0) {
      await withExtensionLock(async () => {
        if (!sameConnection(await readConnection(), connection)) return;
        await Promise.all(
          legacyStorageKeys.map((key) => chrome.storage.local.remove(key)),
        );
        await chrome.storage.local.set({
          [storageKey]: { ...connection, pendingUntil: 0 },
        });
      });
    }
    return scope === "links" ? "links-only" : "connected";
  }
  if (response.status !== 401)
    throw new Error("Could not check extension access");
  if (Date.now() < connection.pendingUntil) return "pending";
  await clearConnection(connection);
  return "disconnected";
}
