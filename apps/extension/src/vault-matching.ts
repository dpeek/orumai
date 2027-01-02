import { hostUriMatch, type ExtensionVaultLogin } from "@orumai/core/vault";
import {
  decryptVaultText,
  unwrapVaultKey,
  type VaultKey,
  websiteChecksum,
} from "@orumai/core/vault-crypto";

export const httpsPage = (address: string | undefined) => {
  if (!address || !/^https:\/\//iu.test(address)) return null;
  const url = URL.parse(address);
  return url?.protocol === "https:" && !url.username && !url.password
    ? url
    : null;
};

export const matchesLoginUri = (
  page: URL,
  uri: string,
  match?: number | null,
) => {
  // These saved modes provide no usable HTTPS origin in this popup.
  if (match === 4 || match === 5) return false;
  const saved = httpsPage(uri);
  if (!saved || saved.origin !== page.origin) return false;

  switch (match ?? hostUriMatch) {
    case 0: // Base domain
    case hostUriMatch:
      return true;
    case 2: // Starts with
      return page.href.startsWith(uri);
    case 3: // Exact
      return page.href === saved.href;
    default:
      return false;
  }
};

export const matchingKey = async (
  item: ExtensionVaultLogin,
  key: VaultKey,
  page: URL,
) => {
  if (!item.uris.some(({ uri }) => uri !== null)) return null;
  const itemKey = await unwrapVaultKey(item.wrappedKey, key);
  let copyOnly = false;
  for (const { uri, match, uriChecksum } of item.uris) {
    if (!uri || match === 4 || match === 5) continue;
    const website = await decryptVaultText(uri, itemKey);
    if (!matchesLoginUri(page, website, match)) continue;
    if (!uriChecksum) {
      // Older servers and some imported logins lack website checksums.
      copyOnly = true;
      continue;
    }
    const checksum = await decryptVaultText(uriChecksum, itemKey);
    if (checksum === (await websiteChecksum(new TextEncoder().encode(website))))
      return { itemKey, canFill: true };
  }
  return copyOnly ? { itemKey, canFill: false } : null;
};
