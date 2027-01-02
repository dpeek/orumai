import type { ExtensionVaultLogin } from "@orumai/core/vault";
import {
  encryptNewItem,
  encryptVaultText,
  encryptWebsite,
  stretchVaultKey,
  unwrapVaultKey,
} from "@orumai/core/vault-crypto";
import { afterEach, expect, it, vi } from "vitest";
import { matchingKey } from "./vault-matching.ts";
import { fillValues } from "./vault-values.ts";

const fixture = async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const vault = await stretchVaultKey(bytes, "decrypt");
  const page = new URL("https://login.example.test/sign-in");
  const item: ExtensionVaultLogin = {
    id: "example",
    revision: 1,
    requiresMasterPassword: false,
    ...(await encryptNewItem(
      await stretchVaultKey(bytes, "encrypt"),
      async (key) => ({
        name: await encryptVaultText("Example", key),
        username: await encryptVaultText("Alice", key),
        password: await encryptVaultText("test password", key),
        totp: await encryptVaultText("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", key),
        uris: [
          await encryptWebsite("https://LOGIN.example.test:443", key),
          await encryptWebsite("https://other.example.test", key),
        ],
      }),
    )),
  };
  return {
    vault,
    page,
    item,
    key: await unwrapVaultKey(item.wrappedKey, vault),
  };
};

afterEach(() => vi.useRealTimers());

it("checks the original encrypted website before offering Fill", async () => {
  const { vault, page, item } = await fixture();
  const saved = item.uris[0]!;
  const other = item.uris[1]!;
  const match = (uris: ExtensionVaultLogin["uris"]) =>
    matchingKey({ ...item, uris }, vault, page);
  expect((await match([saved]))?.canFill).toBe(true);
  expect(
    await match([{ ...saved, uriChecksum: other.uriChecksum }]),
  ).toBeNull();
  expect(await match([{ ...saved, match: 3 }])).toBeNull();
  expect(await match([{ ...saved, match: 5 }])).toBeNull();
  expect((await match([{ uri: saved.uri }, other]))?.canFill).toBe(false);
  expect((await match([{ uri: saved.uri }, saved]))?.canFill).toBe(true);
});

it("only decrypts the fields requested by the current step", async () => {
  const { item, key } = await fixture();
  const broken = "invalid ciphertext";
  expect(
    await fillValues("username", { ...item, password: broken }, key),
  ).toEqual({ username: "Alice" });
  expect(
    await fillValues("password", { ...item, username: broken }, key),
  ).toEqual({ password: "test password" });
  expect(await fillValues("login", { ...item, totp: broken }, key)).toEqual({
    username: "Alice",
    password: "test password",
  });
  expect(await fillValues("code", { ...item, totp: null }, key)).toBeNull();
  expect(
    await fillValues("code", { ...item, totp: item.password }, key),
  ).toBeNull();
  expect(
    await fillValues("password", { ...item, password: null }, key),
  ).toBeNull();
});

it("waits for rollover and sends only the next verification code", async () => {
  const { item, key } = await fixture();
  vi.useFakeTimers({ now: 28_500 });
  const result = fillValues(
    "code",
    { ...item, username: "unused", password: "unused" },
    key,
  );
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  await vi.advanceTimersByTimeAsync(1500);
  expect(await result).toEqual({ code: "287082" });
});
