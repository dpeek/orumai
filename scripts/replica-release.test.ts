import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  replicaProbeHeader,
  replicaProbePath,
  replicaProbeWorkspace,
  signReplicaProbe,
  verifyReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";
import { setupWorker } from "../apps/web/src/server/worker-test-fixture.ts";
import { verifyLiveItemFeed } from "./replica-release.ts";

const healthy = {
  items: true,
  projects: true,
  tasks: true,
  files: true,
  links: true,
  tags: true,
  contacts: true,
};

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

it("reveals only item feed flags with a valid release proof", async () => {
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
  expect(available.status).toBe(200);
  expect(available.headers.get("cache-control")).toBe("no-store");
  expect(await available.json()).toEqual(healthy);
  database.exec(`
    INSERT INTO items VALUES
      ('owner','${crypto.randomUUID()}','project','Private project','r',1,1)
  `);
  const incomplete = await probe(releaseKey);
  expect(incomplete.status).toBe(503);
  expect(await incomplete.json()).toEqual({ ...healthy, projects: false });
  const scope = crypto.randomUUID();
  database.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Audit fixture', 'owner')",
    [scope],
  );
  database.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'file', 'Private file', ?, 1, 1)",
    [scope, crypto.randomUUID(), crypto.randomUUID()],
  );
  const scopedPath = `${replicaProbePath}?${replicaProbeWorkspace}=${scope}`;
  const scopedProof = await signReplicaProbe(
    releaseKey,
    sha,
    Date.now(),
    scope,
  );
  const scoped = await request(scopedPath, {
    method: "POST",
    headers: { [replicaProbeHeader]: scopedProof },
  });
  expect(scoped.status).toBe(503);
  expect(await scoped.json()).toEqual({ ...healthy, files: false });
  expect(
    (
      await request(replicaProbePath, {
        method: "POST",
        headers: { [replicaProbeHeader]: scopedProof },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await request(scopedPath, {
        method: "POST",
        headers: {
          [replicaProbeHeader]: await signReplicaProbe(releaseKey, sha),
        },
      })
    ).status,
  ).toBe(404);
  expect((await request(replicaProbePath, { method: "POST" })).status).toBe(
    404,
  );
  expect((await probe(env.AUTH_SECRET)).status).toBe(404);
  expect((await probe(releaseKey, "b".repeat(40))).status).toBe(404);
  Object.assign(env, { REPLICA_PROBE_KEY: "" });
  expect((await probe(releaseKey)).status).toBe(404);
});

it("retries a stale Worker response and requires a successful, current item feed check", async () => {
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
    if (requests === 2) return Response.json(healthy);
    if (requests === 3) return Response.json({ tasks: true, files: true });
    if (requests === 4) return Response.json({ ...healthy, projects: false });
    return Response.json(healthy, { status: 503 });
  });
  try {
    const verify = () => verifyLiveItemFeed(origin, sha, key, signal);
    await verify();
    expect(requests).toBe(2);
    await expect(verify()).rejects.toThrow(
      "items, projects, links, tags, contacts (HTTP 200)",
    );
    await expect(verify()).rejects.toThrow("projects (HTTP 200)");
    await expect(verify()).rejects.toThrow("HTTP 503");
    expect(requests).toBe(5);
  } finally {
    vi.unstubAllGlobals();
  }
});
