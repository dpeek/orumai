const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const decodeBase32 = (input: string) => {
  const clean = input.replace(/[ \t\r\n\f\v-]/gu, "");
  const symbols = /^([a-zA-Z2-7]+)={0,6}$/u.exec(clean)?.[1];
  if (!symbols || (clean.length !== symbols.length && clean.length % 8 !== 0))
    return undefined;

  // RFC 4648 permits at most four unused bits, all of which must be zero.
  const bits = symbols.length * 5;
  if (bits % 8 > 4) return undefined;
  const bytes = new Uint8Array(Math.floor(bits / 8));
  let pending = 0;
  let count = 0;
  let index = 0;
  for (const symbol of symbols.toUpperCase()) {
    pending = (pending << 5) | alphabet.indexOf(symbol);
    count += 5;
    if (count >= 8) {
      count -= 8;
      bytes[index++] = pending >> count;
      pending &= (1 << count) - 1;
    }
  }
  if (pending === 0) return bytes;
  bytes.fill(0);
  return undefined;
};

const hashes = new Map([
  ["sha1", "SHA-1"],
  ["sha256", "SHA-256"],
  ["sha512", "SHA-512"],
]);

const parameters = (input: string) => {
  if (!input.includes(":"))
    return { secret: input, hash: "SHA-1", digits: 6, period: 30 };
  // Only allow ASCII whitespace around the URI. Reject fragments and controls.
  const uri =
    /^[ \t\r\n\f\v]*otpauth:\/\/totp\/([^?# \p{Cc}]+)\?([^# \p{Cc}]+)[ \t\r\n\f\v]*$/iu.exec(
      input,
    );
  if (!uri || !decodeURIComponent(uri[1]!)) return undefined;

  // URLSearchParams would turn "+" into whitespace and accept malformed escapes.
  const params = new Map<string, string>();
  for (const pair of uri[2]!.split("&")) {
    const equals = pair.indexOf("=");
    if (equals < 1) return undefined;
    const name = decodeURIComponent(pair.slice(0, equals)).toLowerCase();
    if (name === "counter" || params.has(name)) return undefined;
    params.set(name, decodeURIComponent(pair.slice(equals + 1)));
  }
  const secret = params.get("secret");
  const hash = hashes.get((params.get("algorithm") ?? "SHA1").toLowerCase());
  const digits = params.get("digits") ?? "6";
  const period = params.get("period") ?? "30";
  if (
    !secret ||
    !hash ||
    !/^[678]$/u.test(digits) ||
    !/^\d+$/u.test(period) ||
    Number(period) < 1 ||
    Number(period) > 86_400
  )
    return undefined;
  return { secret, hash, digits: Number(digits), period: Number(period) };
};

const generator = (key: CryptoKey, period: number, digits: number) => ({
  period,
  async codeAt(timeMs: number) {
    const step = Math.floor(timeMs / (period * 1000));
    if (!Number.isFinite(step) || step < 0 || step >= 2 ** 64)
      throw new RangeError("Invalid TOTP timestamp");
    const counter = new DataView(new ArrayBuffer(8));
    counter.setBigUint64(0, BigInt(step));
    const mac = new DataView(await crypto.subtle.sign("HMAC", key, counter));
    const offset = mac.getUint8(mac.byteLength - 1) & 0xf;
    const code = (mac.getUint32(offset) & 0x7fff_ffff) % 10 ** digits;
    return String(code).padStart(digits, "0");
  },
});

/** RFC 6238 generator for a Base32 seed or otpauth URI. Period is in seconds. */
export const createTotp = async (input: string) => {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  try {
    const options = parameters(input);
    if (!options) return undefined;
    bytes = decodeBase32(options.secret);
    if (!bytes) return undefined;
    const key = await crypto.subtle.importKey(
      "raw",
      bytes,
      { name: "HMAC", hash: options.hash },
      false,
      ["sign"],
    );
    return generator(key, options.period, options.digits);
  } catch {
    return undefined;
  } finally {
    bytes?.fill(0);
  }
};
