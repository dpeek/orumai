import { expect, it } from "@effect/vitest";
import { decodeCipher } from "./cipher-request.ts";

const encrypted = (bytes: number) => {
  const block = (size: number) => Buffer.alloc(size, 1).toString("base64");
  return `2.${block(16)}|${block(bytes)}|${block(32)}`;
};
const value = encrypted(16);
const credential = {
  credentialId: value,
  keyType: value,
  keyAlgorithm: value,
  keyCurve: value,
  keyValue: value,
  rpId: value,
  counter: value,
  discoverable: value,
  userHandle: value,
  userName: value,
  userDisplayName: value,
  rpName: value,
};
const cipher = (creationDate: string) => ({
  type: 1,
  name: value,
  key: encrypted(80),
  login: { fido2Credentials: [{ ...credential, creationDate }] },
  lastKnownRevisionDate: "2026-12-16T22:16:29Z",
});

it.each([
  "2026-12-16T22:16:29.123Z",
  "2026-12-16T22:16:29+00:00",
  "2026-12-16T22:16:29.123+00:00",
  "2024-02-29T00:00:00.123456789+00:00",
])("preserves encrypted Bitwarden passkeys with creation date %s", (date) => {
  const request = cipher(date);
  expect(
    decodeCipher(request, true)?.details.credentials?.fido2Credentials,
  ).toEqual(request.login.fido2Credentials);
});

it("preserves the SDK's other UTC metadata and login preferences", () => {
  const date = "2026-12-16T22:16:29.123+00:00";
  const request = {
    ...cipher("2026-12-16T22:16:29Z"),
    archivedDate: date,
    passwordHistory: [{ lastUsedDate: date, password: value }],
    login: { passwordRevisionDate: date, httpAuthenticationEnabled: true },
  };
  expect(decodeCipher(request, true)).toMatchObject({
    archivedDate: date,
    details: {
      credentials: request.login,
      passwordHistory: request.passwordHistory,
    },
  });
});

it.each([
  "2026-02-29T00:00:00Z",
  "2026-12-16T24:00:00+00:00",
  "2026-12-16T24:00:00Z",
  "2026-12-16T22:16:29.1234567890Z",
  "2026-12-16T22:16:29+00:01",
  "2026-12-16T22:16:29-00:00",
  "2026-12-16T22:16:29",
  "2026-12-16T22:16:29Zextra",
])("rejects invalid UTC dates %s", (date) => {
  expect(decodeCipher(cipher(date), true)).toBeNull();
});

it("still requires encrypted passkey material", () => {
  const request = cipher("2026-12-16T22:16:29+00:00");
  request.login.fido2Credentials[0]!.keyValue = "plaintext";
  expect(decodeCipher(request, true)).toBeNull();
});

it("only infers passkey removal from a complete legacy login on edit", () => {
  const login = {
    username: value,
    password: value,
    uris: [],
    totp: null,
    passwordRevisionDate: "2026-12-16T22:16:29+00:00",
  };
  const request = { type: 1, name: value, key: encrypted(80), login };
  expect(decodeCipher(request)?.details.credentials).toEqual(login);
  expect(decodeCipher(request, true)?.details.credentials).toEqual({
    ...login,
    fido2Credentials: [],
  });
});
