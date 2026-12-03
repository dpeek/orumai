import { Schema } from "effect";

const storageKey = "vaultSession";
export const lockVaultMessage = "lock-orumai-vault";

const VaultSession = Schema.Struct({
  id: Schema.String,
  unlock: Schema.NullOr(
    Schema.Struct({
      binding: Schema.String,
      key: Schema.String,
    }),
  ),
});
type VaultSession = typeof VaultSession.Type;
type VaultUnlock = NonNullable<VaultSession["unlock"]>;
const isVaultSession = Schema.is(VaultSession);

export const withExtensionLock = <T>(work: () => Promise<T>) =>
  navigator.locks.request("orumai-extension-connection", work);

export const readVaultSession = async () => {
  // Chrome limits session storage to trusted extension contexts by default.
  const stored = (await chrome.storage.session.get(storageKey))[storageKey];
  return isVaultSession(stored) ? stored : { id: null, unlock: null };
};

// Call under the extension lock. Every write replaces the session ID so an
// operation started before a lock cannot commit afterward, even if re-unlocked.
export const writeVaultSession = async (unlock: VaultUnlock | null) => {
  const session = { id: crypto.randomUUID(), unlock };
  await chrome.storage.session.set({ [storageKey]: session });
  return session.id;
};

export const withVaultSession = <T>(
  id: string | null,
  work: () => Promise<T>,
) =>
  withExtensionLock(async () => {
    if ((await readVaultSession()).id === id) return work();
  });

export const lockVaultSession = () =>
  withExtensionLock(() => writeVaultSession(null));

export const requestVaultLock = async () => {
  if ((await chrome.runtime.sendMessage(lockVaultMessage)) !== true)
    throw new Error("Could not lock the vault");
};

export const watchVaultSession = (onReplaced: (id: string) => void) => {
  const changed = (changes: Record<string, { oldValue?: unknown }>) => {
    const previous = changes[storageKey]?.oldValue;
    if (isVaultSession(previous)) onReplaced(previous.id);
  };
  chrome.storage.session.onChanged.addListener(changed);
  return () => chrome.storage.session.onChanged.removeListener(changed);
};
