import { expect, it } from "@effect/vitest";
import { createTotp } from "./totp.ts";

// RFC 6238, appendices A and B. The three HMAC keys are 20, 32 and 64 bytes.
const sha1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const sha256 = sha1 + "GEZDGNBVGY3TQOJQGEZA";
const sha512 = sha1.repeat(3) + "GEZDGNA";
const uri = "otpauth://totp/Example:alice?secret=";

it.each([
  [59, "94287082", "46119246", "90693936"],
  [1111111109, "07081804", "68084774", "25091201"],
  [1111111111, "14050471", "67062674", "99943326"],
  [1234567890, "89005924", "91819424", "93441116"],
  [2000000000, "69279037", "90698825", "38618901"],
  [20000000000, "65353130", "77737706", "47863826"],
] as const)("matches RFC 6238 at %i seconds", async (seconds, a, b, c) => {
  for (const [algorithm, secret, expected] of [
    ["SHA1", sha1, a],
    ["SHA256", sha256, b],
    ["SHA512", sha512, c],
  ]) {
    const totp = await createTotp(
      `${uri}${secret}&algorithm=${algorithm}&digits=8`,
    );
    expect(await totp?.codeAt(seconds * 1000)).toBe(expected);
  }
});

it("defaults raw seeds to six digits and rolls over every 30 seconds", async () => {
  const totp = await createTotp(" gezd-gnbv\tgy3t qoJQ\nGEZDGNBVGY3TQOJQ ");
  expect(totp?.period).toBe(30);
  expect(await totp?.codeAt(0)).toBe("755224");
  expect(await totp?.codeAt(29_999)).toBe("755224");
  expect(await totp?.codeAt(30_000)).toBe("287082");
  expect(await totp?.codeAt(2 ** 32 * 30_000)).toBe("999456");
  expect(JSON.stringify(totp)).toBe('{"period":30}');
});

it("reads encoded URI fields and honors a custom period and digit count", async () => {
  const totp = await createTotp(
    ` OTPAUTH://TOTP/Example%20Co:alice?%53ECRET=${sha1}&Issuer=Example%20Co&Algorithm=sha1&DIGITS=7&period=045 `,
  );
  expect(totp?.period).toBe(45);
  expect(await totp?.codeAt(44_999)).toBe("4755224");
  expect(await totp?.codeAt(45_000)).toBe("4287082");
});

it.each([1, 86_400])("supports a period of %i seconds", async (period) => {
  const totp = await createTotp(`${uri}${sha1}&period=${period}`);
  expect(totp?.period).toBe(period);
  expect(await totp?.codeAt(period * 1000)).toBe("287082");
});

it("rejects timestamps outside the supported counter range", async () => {
  const totp = await createTotp(sha1);
  for (const time of [-1, Number.NaN, Infinity, 2 ** 64 * 30_000])
    await expect(totp?.codeAt(time)).rejects.toThrow(RangeError);
});

it.each([
  ["MY======", "531249"],
  ["MZXQ====", "429512"],
  ["MZXW6===", "937425"],
  ["MZXW6YQ=", "819306"],
  ["MZXW6YTB", "564898"],
])("supports RFC 4648 padding for %s", async (secret, expected) => {
  const raw = await createTotp(secret.replaceAll("=", ""));
  const encoded = await createTotp(uri + encodeURIComponent(secret));
  expect(await raw?.codeAt(0)).toBe(expected);
  expect(await encoded?.codeAt(0)).toBe(expected);
});

it.each([
  "",
  " - ",
  "0",
  "A",
  "AAA",
  "AAAAAA",
  "MZ",
  "MZ======",
  "MY=",
  "MY=======",
  "M=Y",
  "MY\u00a0",
  "ＭＹ",
  "ſY",
  "MY+",
  "steam://MY",
  "https://totp/example?secret=MY",
  "otpauth://hotp/example?secret=MY",
  "otpauth://user@totp/example?secret=MY",
  "otpauth://totp:80/example?secret=MY",
  "otpauth://totp/?secret=MY",
  "otpauth://totp/%xx?secret=MY",
  "otpauth://totp/example?issuer=ACME",
  uri,
  uri + "M Y",
  uri + "M+Y",
  uri + "M%EF%BC%B9",
  uri + "MY#",
  uri + "MY&secret=MY",
  uri + "MY&%53ecret=MY",
  uri + "MY&issuer=a&ISSUER=b",
  uri + "MY&Counter=0",
  uri + "MY&issuer=%FF",
  uri + "MY&issuer=Example Co",
  uri + "MY&issuer",
  uri + "MY&=1",
  uri + "MY&algorithm=MD5",
  uri + "MY&digits=9",
  uri + "MY&digits=06",
  uri + "MY&period=0",
  uri + "MY&period=86401",
  uri + "MY&period=1.5",
  uri + "MY&period=1e2",
  uri + "MY&period=+5",
])("rejects invalid or ambiguous input %#", async (input) => {
  expect(await createTotp(input)).toBeUndefined();
});
