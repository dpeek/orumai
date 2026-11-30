import { Schema } from "effect";
import type { VaultKey } from "./vault-crypto.ts";

export const VaultAutoLock = Schema.Literals(["navigation", "sign-out"]);
export type VaultAutoLock = typeof VaultAutoLock.Type;
const isVaultAutoLock = Schema.is(VaultAutoLock);
const preferenceKey = (accountId: string) =>
  `orumai.vault.autoLock.${accountId}`;

export const readVaultAutoLock = (accountId: string): VaultAutoLock => {
  try {
    const value = localStorage.getItem(preferenceKey(accountId));
    if (isVaultAutoLock(value)) return value;
  } catch {
    // Use the default if storage is unavailable.
  }
  return "navigation";
};

export const saveVaultAutoLock = (accountId: string, value: VaultAutoLock) => {
  try {
    localStorage.setItem(preferenceKey(accountId), value);
  } catch {
    // The preference still applies in this tab.
  }
};

type RememberedKey = { key: VaultKey; keyId: string };
let rememberedKey: RememberedKey | undefined;

export const rememberedVaultKey = () => rememberedKey;

export const rememberVaultKey = (key: RememberedKey) => {
  rememberedKey = key;
};

export const forgetVaultKey = () => {
  rememberedKey = undefined;
};
