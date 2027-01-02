import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

// A single-account, in-memory RP for PasskeyProbe. No production credential
// storage, generic CBOR decoder or support for other authenticators.
const rpId = "passkeys.orumai.test";
const user = {
  name: "probe@orumai.test",
  displayName: "Orumai Probe",
  id: Buffer.from("orumai-probe-roundtrip-v1").toString("base64url"),
};
const timeout = 300_000;
const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest();
const rpHash = sha256(rpId);

type Mode = "register" | "discover" | "known";
type Pending = { mode: Mode; challenge: string; expires: number };
type Registration = { id: string; key: ReturnType<typeof createPublicKey> };

class Invalid extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Invalid(message);
}

function object(value: unknown) {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    "Expected a JSON object",
  );
  return value as Record<string, unknown>;
}

function bytes(value: unknown) {
  check(
    typeof value === "string" && value.length > 0,
    "Missing credential bytes",
  );
  const data = Buffer.from(value, "base64url");
  check(data.toString("base64url") === value, "Invalid base64url encoding");
  return data;
}

// Accept exactly the probe's none attestation, allowing the browser to reorder
// the three map fields. Its 164-byte authData is 37 header + 18 AAGUID/length
// + 32 credential ID + 77 canonical ES256 COSE key.
function attestedData(attestation: Buffer) {
  const fields = [
    Buffer.from("\x63fmt\x64none", "latin1"),
    Buffer.from("\x67attStmt\xa0", "latin1"),
    Buffer.from("\x68authData\x58\xa4", "latin1"),
  ];
  const seen = new Set<number>();
  check(attestation[0] === 0xa3, "Expected a none attestation");
  let rest = attestation.subarray(1);
  let data: Buffer | undefined;
  for (let i = 0; i < fields.length; i++) {
    const index = fields.findIndex((field) =>
      rest.subarray(0, field.length).equals(field),
    );
    const field = fields[index];
    check(field && !seen.has(index), "Unexpected attestation field");
    seen.add(index);
    rest = rest.subarray(field.length);
    if (index === 2) {
      data = rest.subarray(0, 164);
      rest = rest.subarray(164);
    }
  }
  check(data?.length === 164 && !rest.length, "Invalid attestation length");
  return data;
}

function register(response: Record<string, unknown>, id: Buffer) {
  const data = attestedData(bytes(response.attestationObject));
  checkHeader(data, 0x5d); // UP, UV, fixture BE/BS, attested credential data
  check(data.subarray(37, 53).equals(Buffer.alloc(16)), "Unexpected AAGUID");
  check(
    data.readUInt16BE(53) === 32 && data.subarray(55, 87).equals(id),
    "Attested ID mismatch",
  );
  // COSE EC2 { 1: 2, 3: -7, -1: 1, -2: x, -3: y }.
  const cose = data.subarray(87);
  check(
    cose.subarray(0, 10).equals(Buffer.from("a5010203262001215820", "hex")) &&
      cose.subarray(42, 45).equals(Buffer.from("225820", "hex")),
    "Expected an ES256 P-256 key",
  );
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: cose.subarray(10, 42).toString("base64url"),
      y: cose.subarray(45).toString("base64url"),
    },
  });
  // Chrome also returns the extracted key and authenticator data.
  if (response.authenticatorData !== undefined)
    check(
      bytes(response.authenticatorData).equals(data),
      "Authenticator data mismatch",
    );
  if (response.publicKeyAlgorithm !== undefined)
    check(
      response.publicKeyAlgorithm === -7,
      "Unexpected public key algorithm",
    );
  if (response.publicKey !== undefined)
    check(
      bytes(response.publicKey).equals(
        key.export({ format: "der", type: "spki" }),
      ),
      "Public key mismatch",
    );
  return key;
}

function checkHeader(data: Buffer, flags: number) {
  check(data.subarray(0, 32).equals(rpHash), "RP ID hash mismatch");
  check(data[32] === flags, "Expected UP, UV and fixture BE/BS flags");
  check(data.readUInt32BE(33) === 0, "Unexpected signature counter");
}

function validate(
  input: unknown,
  origin: string,
  issued: Pending,
  saved?: Registration,
) {
  const credential = object(input);
  check(
    credential.type === "public-key" && credential.id === credential.rawId,
    "Invalid credential",
  );
  const id = bytes(credential.rawId);
  check(
    id.length === 32 && id.subarray(0, 8).equals(Buffer.from("ORUPRB01")),
    "Expected a PasskeyProbe credential",
  );
  const response = object(credential.response);
  const clientData = bytes(response.clientDataJSON);
  const client = object(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientData)),
  );
  const creating = issued.mode === "register";
  check(
    client.type === (creating ? "webauthn.create" : "webauthn.get"),
    "Wrong ceremony",
  );
  check(client.challenge === issued.challenge, "Challenge mismatch");
  check(
    client.origin === origin &&
      (client.crossOrigin === undefined || client.crossOrigin === false) &&
      client.topOrigin === undefined,
    "Unexpected client origin",
  );
  if (creating)
    return { id: id.toString("base64url"), key: register(response, id) };
  check(saved && saved.id === credential.rawId, "Credential ID mismatch");
  check(response.userHandle === user.id, "User handle mismatch");
  const data = bytes(response.authenticatorData);
  check(data.length === 37, "Invalid assertion length");
  checkHeader(data, 0x1d); // UP + UV + fixture BE/BS
  check(
    verify(
      "sha256",
      Buffer.concat([data, sha256(clientData)]),
      saved.key,
      bytes(response.signature),
    ),
    "Signature verification failed",
  );
  return saved;
}

function options(mode: Mode, challenge: string, saved?: Registration) {
  if (mode === "register") {
    check(!saved, "Already registered for this session");
    return {
      challenge,
      timeout,
      rp: { id: rpId, name: "Orumai Probe" },
      user,
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
      attestation: "none",
    };
  }
  check(saved, "Register with PasskeyProbe first");
  const request = { challenge, timeout, rpId, userVerification: "required" };
  if (mode === "discover") return request;
  const match = { id: saved.id, type: "public-key", transports: ["internal"] };
  return { ...request, allowCredentials: [match] };
}

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export function makeProbeRP(origin: string) {
  const url = new URL(origin);
  check(
    url.origin === origin && url.protocol === "https:" && url.hostname === rpId,
    "Invalid probe origin",
  );
  let saved: Registration | undefined;
  let pending: Pending | undefined;
  return {
    async handle(req: Request): Promise<Response> {
      const { origin: requested, pathname } = new URL(req.url);
      if (
        req.method !== "POST" ||
        requested !== origin ||
        req.headers.get("origin") !== origin ||
        req.headers.get("content-type")?.split(";")[0]?.trim() !==
          "application/json"
      )
        return reply({ error: "Expected a same-origin JSON POST" }, 403);
      if (pathname !== "/options" && pathname !== "/verify")
        return reply({ error: "Not found" }, 404);
      try {
        const body = await req.text();
        // Consume before parsing, with no awaits between this and verification.
        const issued = pending;
        if (pathname === "/verify") pending = undefined;
        const { mode, credential } = object(JSON.parse(body));
        check(
          mode === "register" || mode === "discover" || mode === "known",
          "Unknown ceremony",
        );
        if (pathname === "/options") {
          const challenge = randomBytes(32).toString("base64url");
          const request = options(mode, challenge, saved);
          pending = { mode, challenge, expires: Date.now() + timeout };
          return reply(request);
        }
        check(
          issued && issued.mode === mode && Date.now() < issued.expires,
          "Missing, expired or already used challenge",
        );
        saved = validate(credential, origin, issued, saved);
        return reply({ verified: true, mode });
      } catch (error) {
        return reply(
          {
            error:
              error instanceof Invalid
                ? error.message
                : "Malformed WebAuthn response",
          },
          400,
        );
      }
    },
  };
}
