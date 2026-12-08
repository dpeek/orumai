import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { replicaFormats } from "../apps/web/src/replica-formats.ts";
import {
  replicaProbeHeader,
  replicaProbePath,
  signReplicaProbe,
  verifyReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";
import { setupWorker } from "../apps/web/src/server/worker-test-fixture.ts";
import {
  replicaRebuilds,
  verifyLiveReplicaSockets,
} from "./replica-release.ts";

it("rebuilds the legacy Tasks and Files objects once and keeps current formats on subsequent releases", () => {
  expect(replicaRebuilds(replicaFormats)).toEqual(["tasks", "files"]);
  expect(replicaRebuilds(replicaFormats, replicaFormats)).toEqual([]);
  expect(() =>
    replicaRebuilds(
      {
        ...replicaFormats,
        tasks: { ...replicaFormats.tasks, namespace: "different" },
      },
      replicaFormats,
    ),
  ).toThrow("requires a new storage version");
  expect(() =>
    replicaRebuilds(
      {
        ...replicaFormats,
        files: {
          ...replicaFormats.files,
          storageVersion: replicaFormats.files.storageVersion + 1,
        },
      },
      replicaFormats,
    ),
  ).toThrow("must also increase cacheVersion");
});

it("accepts only a short-lived release proof for the expected SHA", async () => {
  const now = Date.now();
  const proof = await signReplicaProbe("fixture-secret", "candidate", now);
  const request = new Request("https://orumai.test" + replicaProbePath, {
    method: "POST",
    headers: { [replicaProbeHeader]: proof },
  });
  expect(
    await verifyReplicaProbe(request, "fixture-secret", "candidate", now),
  ).toBe(true);
  expect(
    await verifyReplicaProbe(request, "fixture-secret", "previous", now),
  ).toBe(false);
  expect(
    await verifyReplicaProbe(request, "wrong-secret", "candidate", now),
  ).toBe(false);
  expect(
    await verifyReplicaProbe(
      request,
      "fixture-secret",
      "candidate",
      now + 31_000,
    ),
  ).toBe(false);
});

it("checks replica availability with the release key independently of the app auth secret", async () => {
  using database = new Database(":memory:");
  const { env, request } = await setupWorker(database);
  const releaseKey = "fixture-release-key";
  const sha = "a".repeat(40);
  Object.assign(env, { RELEASE_SHA: sha, REPLICA_PROBE_KEY: releaseKey });
  const probe = async (key: string, target = sha) =>
    request(replicaProbePath, {
      method: "POST",
      headers: { [replicaProbeHeader]: await signReplicaProbe(key, target) },
    });

  const available = await probe(releaseKey);
  // No replica bindings are installed in this fixture. Only an authorized
  // probe can reach the checks and receive the per-replica results.
  expect(available.status).toBe(503);
  expect(await available.json()).toEqual({ tasks: false, files: false });
  expect((await probe(env.AUTH_SECRET)).status).toBe(404);
  expect((await probe(releaseKey, "b".repeat(40))).status).toBe(404);
  Object.assign(env, { REPLICA_PROBE_KEY: "" });
  expect((await probe(releaseKey)).status).toBe(404);
});

it("retries a stale Worker response and still requires both snapshots", async () => {
  const origin = "https://orumai.test";
  const key = "release-key";
  const sha = "a".repeat(40);
  const signal = AbortSignal.timeout(10_000);
  let requests = 0;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    expect(request.url).toBe(origin + replicaProbePath);
    expect(request.method).toBe("POST");
    expect(await verifyReplicaProbe(request, key, sha)).toBe(true);
    requests++;
    if (requests === 1) return new Response(null, { status: 404 });
    if (requests === 2) return Response.json({ tasks: true, files: true });
    return Response.json({ tasks: true, files: false }, { status: 503 });
  });
  try {
    await verifyLiveReplicaSockets(origin, sha, key, signal);
    expect(requests).toBe(2);
    await expect(
      verifyLiveReplicaSockets(origin, sha, key, signal),
    ).rejects.toThrow("Production replica check failed for Files (HTTP 503).");
    expect(requests).toBe(3);
  } finally {
    vi.unstubAllGlobals();
  }
});
