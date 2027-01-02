import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { expect, it, vi } from "vitest";
import { makeProbeRP } from "./probe-rp.ts";

const origin = "https://passkeys.orumai.test:8844";
const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest();
const rpHash = hash("passkeys.orumai.test");
const userHandle = Buffer.from("orumai-probe-roundtrip-v1").toString(
  "base64url",
);

function fixture() {
  const rp = makeProbeRP(origin);
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const id = Buffer.concat([Buffer.from("ORUPRB01"), randomBytes(24)]);
  const rawId = id.toString("base64url");
  const base = { type: "public-key", id: rawId, rawId };
  const post = (
    path: string,
    mode: string,
    credential?: unknown,
    from = origin,
  ) =>
    rp.handle(
      new Request(origin + path, {
        method: "POST",
        headers: { origin: from, "content-type": "application/json" },
        body: JSON.stringify({ mode, credential }),
      }),
    );
  const options = async (mode: string) => {
    const response = await post("/options", mode);
    expect(response.status).toBe(200);
    return (await response.json()) as { challenge: string; timeout: number };
  };
  const verify = (mode: string, credential: unknown) =>
    post("/verify", mode, credential);
  const register = (challenge: string) => {
    const { x, y } = publicKey.export({ format: "jwk" });
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.create", origin, challenge }),
    ).toString("base64url");
    const data = Buffer.concat([
      rpHash,
      Buffer.from([0x5d]),
      Buffer.alloc(4 + 16),
      Buffer.from([0, 32]),
      id,
      Buffer.from("a5010203262001215820", "hex"),
      Buffer.from(x!, "base64url"),
      Buffer.from("225820", "hex"),
      Buffer.from(y!, "base64url"),
    ]);
    const attestationObject = Buffer.concat([
      Buffer.from(
        "a363666d74646e6f6e656761747453746d74a068617574684461746158a4",
        "hex",
      ),
      data,
    ]).toString("base64url");
    return {
      ...base,
      response: {
        clientDataJSON,
        attestationObject,
        authenticatorData: data.toString("base64url"),
        publicKeyAlgorithm: -7,
        publicKey: publicKey
          .export({ format: "der", type: "spki" })
          .toString("base64url"),
      },
    };
  };
  const enroll = async () => {
    const request = await options("register");
    expect(request).toMatchObject({
      user: { id: userHandle, name: "probe@orumai.test" },
      attestation: "none",
    });
    expect(
      await (await verify("register", register(request.challenge))).json(),
    ).toEqual({ verified: true, mode: "register" });
  };
  const assertion = (
    challenge: string,
    fields: Record<string, unknown> = {},
    flags = 0x1d,
  ) => {
    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        origin,
        challenge,
        crossOrigin: false,
        ...fields,
      }),
    );
    const data = Buffer.concat([rpHash, Buffer.from([flags]), Buffer.alloc(4)]);
    const signature = sign(
      "sha256",
      Buffer.concat([data, hash(clientData)]),
      privateKey,
    );
    return {
      ...base,
      response: {
        clientDataJSON: clientData.toString("base64url"),
        authenticatorData: data.toString("base64url"),
        signature: signature.toString("base64url"),
        userHandle,
      },
    };
  };
  return { post, options, verify, register, enroll, assertion, rawId };
}

it("verifies repeat discoverable and ID-specific signatures, rejecting replays", async () => {
  const f = fixture();
  expect((await f.post("/options", "discover")).status).toBe(400);
  await f.enroll();
  expect((await f.post("/options", "register")).status).toBe(400);
  for (const mode of ["discover", "known", "discover"]) {
    const request = await f.options(mode);
    if (mode === "known")
      expect(request).toMatchObject({
        allowCredentials: [{ id: f.rawId, transports: ["internal"] }],
      });
    else expect(request).not.toHaveProperty("allowCredentials");
    const credential = f.assertion(request.challenge);
    expect(await (await f.verify(mode, credential)).json()).toEqual({
      verified: true,
      mode,
    });
    expect((await f.verify(mode, credential)).status).toBe(400);
  }
});

it("requires an exact request origin and isolates registrations between sessions", async () => {
  const f = fixture();
  expect(
    (
      await f.post(
        "/options",
        "register",
        undefined,
        "https://passkeys.orumai.test",
      )
    ).status,
  ).toBe(403);
  await f.enroll();
  expect((await fixture().post("/options", "known")).status).toBe(400);
});

it("rejects invalid, mismatched and non-fixture attestations before storing a key", async () => {
  const f = fixture();
  for (const [byte, error] of [
    [1, "Unexpected attestation field"],
    [30, "RP ID hash mismatch"],
    [62, "Expected UP, UV and fixture BE/BS flags"],
    [63, "Unexpected signature counter"],
    [67, "Unexpected AAGUID"],
    [85, "Attested ID mismatch"],
    [93, "Attested ID mismatch"],
    [121, "Expected an ES256 P-256 key"],
  ] as const) {
    const { challenge } = await f.options("register");
    const c = f.register(challenge);
    const attestation = Buffer.from(c.response.attestationObject, "base64url");
    attestation[byte] = attestation.readUInt8(byte) ^ 1;
    c.response.attestationObject = attestation.toString("base64url");
    expect(await (await f.verify("register", c)).json()).toEqual({ error });
  }
  const { challenge } = await f.options("register");
  const foreign = f.register(challenge);
  foreign.id = foreign.rawId = randomBytes(32).toString("base64url");
  expect(await (await f.verify("register", foreign)).json()).toEqual({
    error: "Expected a PasskeyProbe credential",
  });
  await f.enroll();
});

it("checks the signed origin, challenge, operation, and UP/UV flags even for valid signatures", async () => {
  const f = fixture();
  await f.enroll();
  for (const fields of [
    { origin: "https://other.test" },
    { crossOrigin: true },
    { challenge: "wrong" },
    { type: "webauthn.create" },
  ]) {
    const { challenge } = await f.options("known");
    expect(
      (await f.verify("known", f.assertion(challenge, fields))).status,
    ).toBe(400);
  }
  for (const flags of [0x19, 0x1c, 0x05, 0x0d, 0x15]) {
    const { challenge } = await f.options("known");
    expect(
      (await f.verify("known", f.assertion(challenge, {}, flags))).status,
    ).toBe(400);
  }
});

it("checks assertion account, ID, RP hash, and signature and consumes failed attempts", async () => {
  const f = fixture();
  await f.enroll();
  for (const [field, error] of [
    ["userHandle", "User handle mismatch"],
    ["rawId", "Credential ID mismatch"],
    ["authenticatorData", "RP ID hash mismatch"],
    ["signature", "Signature verification failed"],
  ] as const) {
    const { challenge } = await f.options("discover");
    const c = f.assertion(challenge);
    if (field === "rawId") c.rawId = c.id = fixture().rawId;
    else if (field === "signature")
      c.response.signature = fixture().assertion(challenge).response.signature;
    else if (field === "userHandle") c.response.userHandle = "unknown";
    else c.response.authenticatorData = Buffer.alloc(37).toString("base64url");
    expect(await (await f.verify("discover", c)).json()).toEqual({ error });
    expect((await f.verify("discover", f.assertion(challenge))).status).toBe(
      400,
    );
  }
});

it("rejects superseded and expired challenges", async () => {
  const f = fixture();
  const old = await f.options("register");
  const next = await f.options("register");
  expect(old.challenge).not.toBe(next.challenge);
  expect((await f.verify("register", f.register(old.challenge))).status).toBe(
    400,
  );
  const { challenge, timeout } = await f.options("register");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + timeout);
  try {
    expect((await f.verify("register", f.register(challenge))).status).toBe(
      400,
    );
  } finally {
    clock.mockRestore();
  }
});
