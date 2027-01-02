import { createTotp } from "@orumai/core/totp";
import type { ExtensionVaultLogin } from "@orumai/core/vault";
import { decryptVaultText, type VaultKey } from "@orumai/core/vault-crypto";
import type { FillTarget } from "./vault-fill.ts";

// Generate only the value requested by the visible form. In particular, a
// verification-code field should never receive the setup key or password.
export async function fillValues(
  kind: FillTarget["kind"],
  item: ExtensionVaultLogin,
  key: VaultKey,
) {
  if (kind === "code") {
    if (!item.totp) return null;
    const generator = await createTotp(await decryptVaultText(item.totp, key));
    if (!generator) return null;
    const period = generator.period * 1000;
    const remaining = period - (Date.now() % period);
    if (period >= 10_000 && remaining <= 2000)
      await new Promise((resolve) => setTimeout(resolve, remaining));
    const now = Date.now();
    const code = await generator.codeAt(now);
    if (Math.floor(Date.now() / period) !== Math.floor(now / period))
      return null;
    return { code };
  }
  const values: { username?: string; password?: string } = {};
  if (kind !== "password" && item.username)
    values.username = await decryptVaultText(item.username, key);
  if (kind !== "username" && item.password)
    values.password = await decryptVaultText(item.password, key);
  return values.username || values.password ? values : null;
}
