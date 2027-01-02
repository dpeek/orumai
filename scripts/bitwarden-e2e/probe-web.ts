import { decodeCipher } from "../../apps/web/src/server/bitwarden/cipher-request.ts";
import {
  openPortableVault,
  readPortableVault,
  sealPortableVault,
  writeProtectedExport,
} from "../../apps/web/src/vault-portable.ts";
import { vaultKdfIterations } from "../../packages/core/src/vault.ts";
import { unlockVault } from "../../packages/core/src/vault-crypto.ts";
import { fixtureEmail } from "./fixture.ts";
import type { ProbeSnapshot } from "./probe-worker.ts";

// Synthetic test only. Exercise the web vault's protected JSON transfer in
// memory. Return only the newly encrypted login to the native recovery client.
export async function checkWebRecovery(
  snapshot: ProbeSnapshot,
  password: string,
  registeredID: string,
): Promise<ProbeSnapshot> {
  const [item] = snapshot.items;
  if (
    snapshot.kdfSalt !== fixtureEmail ||
    snapshot.kdfIterations !== vaultKdfIterations ||
    snapshot.items.length !== 1 ||
    item?.type !== 1 ||
    snapshot.folders.length ||
    snapshot.trash.length
  )
    throw new Error("Expected a disposable vault with one login.");

  const key = await unlockVault(password, snapshot);
  const original = await openPortableVault(snapshot, key);
  const transferPassword = crypto.randomUUID();
  const file = await writeProtectedExport(original, transferPassword);
  const imported = await readPortableVault(file, transferPassword);
  const credentials = imported.items[0]?.details.credentials?.fido2Credentials;
  const passkey = credentials?.[0];
  if (
    credentials?.length !== 1 ||
    passkey?.credentialId !== "b64." + registeredID ||
    passkey.rpId !== "passkeys.orumai.test" ||
    passkey.userName !== "probe@orumai.test" ||
    passkey.keyType !== "public-key" ||
    passkey.keyAlgorithm !== "ECDSA" ||
    passkey.keyCurve !== "P-256"
  )
    throw new Error("Web transfer did not preserve the registered passkey.");

  const pkcs8 = Buffer.from(passkey.keyValue, "base64url");
  try {
    if (pkcs8.toString("base64url") !== passkey.keyValue)
      throw new Error("Expected base64url key material.");
    await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  } finally {
    pkcs8.fill(0);
  }

  const { ciphers } = await sealPortableVault(imported, key);
  const login = decodeCipher(ciphers[0]);
  if (
    ciphers.length !== 1 ||
    login?.type !== 1 ||
    login.wrappedKey === item.wrappedKey ||
    login.details.credentials.fido2Credentials?.length !== 1
  )
    throw new Error("Expected one newly encrypted passkey.");
  const { username, password: loginPassword, uris } = login.details.credentials;
  return {
    ...snapshot,
    items: [
      {
        id: item.id,
        type: 1,
        revision: item.revision,
        attachments: [],
        archivedAt: null,
        folderId: null,
        requiresMasterPassword: false,
        name: login.name,
        wrappedKey: login.wrappedKey,
        details: login.details,
        notes: login.details.notes ?? null,
        username: username ?? null,
        password: loginPassword ?? null,
        uris: (uris ?? []).flatMap(({ uri }) => (uri === null ? [] : [uri])),
      },
    ],
  };
}
