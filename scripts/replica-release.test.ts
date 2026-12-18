import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  replicaProbeHeader,
  replicaProbeIndependent,
  replicaProbePath,
  replicaProbeWorkspace,
  signReplicaProbe,
  verifyReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";
import { setupWorker } from "../apps/web/src/server/worker-test-fixture.ts";
import { itemPageRecords } from "../apps/web/src/item-sync-contract.ts";
import { verifyLiveItemFeed } from "./replica-release.ts";

const healthy = {
  items: true,
  projects: true,
  tasks: true,
  files: true,
  links: true,
  tags: true,
  contacts: true,
  relationships: true,
  dependencies: true,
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
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe(replicaProbePath);
    expect(request.method).toBe("POST");
    expect(await verifyReplicaProbe(request, key, sha)).toBe(true);
    requests++;
    if (requests === 1) return new Response(null, { status: 404 });
    if (requests === 3)
      expect(url.searchParams.get(replicaProbeWorkspace)).toBe(
        replicaProbeIndependent,
      );
    else expect(url.search).toBe("");
    if (requests <= 3) return Response.json(healthy);
    if (requests === 4) return Response.json({ tasks: true, files: true });
    if (requests === 5) return Response.json({ ...healthy, projects: false });
    return Response.json(healthy, { status: 503 });
  });
  try {
    const verify = () => verifyLiveItemFeed(origin, sha, key, signal);
    await verify();
    expect(requests).toBe(3);
    await expect(verify()).rejects.toThrow(
      "items, projects, links, tags, contacts, relationships, dependencies (HTTP 200)",
    );
    await expect(verify()).rejects.toThrow("projects (HTTP 200)");
    await expect(verify()).rejects.toThrow("HTTP 503");
    expect(requests).toBe(6);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("stops verification when the release is cancelled between scopes", async () => {
  const stop = new AbortController();
  const request = vi.fn(() => {
    stop.abort();
    return Promise.resolve(Response.json(healthy));
  });
  vi.stubGlobal("fetch", request);
  try {
    await expect(
      verifyLiveItemFeed(
        "https://orumai.test",
        "a".repeat(40),
        "key",
        stop.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("verifies a signed release against the available workspaces and fails on real feed drift", async () => {
  using sqlite = new Database(":memory:");
  const { env, origin, request } = await setupWorker(sqlite);
  const key = "fixture-release-key";
  const sha = "a".repeat(40);
  Object.assign(env, { RELEASE_SHA: sha, REPLICA_PROBE_KEY: key });
  const seen: (string | null)[] = [];
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    seen.push(url.searchParams.get(replicaProbeWorkspace));
    return request(url, init);
  });
  try {
    const verify = () =>
      verifyLiveItemFeed(origin, sha, key, AbortSignal.timeout(10_000));
    await verify();
    expect(seen).toEqual([null, replicaProbeIndependent]);

    const [first, second] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
    ].sort() as [string, string];
    const workspace = crypto.randomUUID();
    const inaccessible = "00000000-0000-4000-8000-000000000000";
    sqlite.exec(`
      INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
      INSERT INTO teams (id, name, owner_id) VALUES
        ('${workspace}', 'Private workspace name', 'other'),
        ('${inaccessible}', 'Inaccessible workspace', 'other');
      INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
        VALUES ('${workspace}', 'owner', 'accepted-fixture', 1);
      INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES ('${workspace}', 'owner');
      INSERT INTO workspace_items VALUES
        ('${inaccessible}', '${first}', 'file', 'Broken file outside grants', 'r', 1, 1);
    `);
    for (const id of [first, second]) {
      sqlite.run(
        "INSERT INTO items VALUES ('owner', ?, 'task', 'Initial task', ?, 1, 1)",
        [id, crypto.randomUUID()],
      );
      sqlite.run(
        "INSERT INTO tasks (account_id, item_id) VALUES ('owner', ?)",
        [id],
      );
      sqlite.run(
        "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Private task name', ?, 1, 1)",
        [workspace, id, crypto.randomUUID()],
      );
      sqlite.run(
        "INSERT INTO workspace_tasks (workspace_id, item_id) VALUES (?, ?)",
        [workspace, id],
      );
    }
    sqlite.run("INSERT INTO item_edges VALUES ('owner', 'dependency', ?, ?)", [
      first,
      second,
    ]);
    for (let n = 0; n < itemPageRecords; n++) {
      sqlite.run("INSERT INTO workspace_tags VALUES (?, ?, ?, ?)", [
        workspace,
        crypto.randomUUID(),
        "Tag " + n,
        "tag " + n,
      ]);
    }
    sqlite.run(
      "INSERT INTO workspace_item_edges VALUES (?, 'dependency', ?, ?)",
      [workspace, second, first],
    );
    sqlite.run("INSERT INTO workspace_item_relations VALUES (?, ?, ?)", [
      workspace,
      first,
      second,
    ]);
    sqlite.exec("PRAGMA query_only = ON");
    await verify();
    sqlite.exec("PRAGMA query_only = OFF");

    const independentPath = `${replicaProbePath}?${replicaProbeWorkspace}=${replicaProbeIndependent}`;
    const independentProof = await signReplicaProbe(
      key,
      sha,
      Date.now(),
      replicaProbeIndependent,
    );
    const signedRequest = (path: string, proof: string) =>
      request(path, {
        method: "POST",
        headers: { [replicaProbeHeader]: proof },
      });
    expect(
      (await signedRequest(replicaProbePath, independentProof)).status,
    ).toBe(404);
    expect(
      (await signedRequest(independentPath, await signReplicaProbe(key, sha)))
        .status,
    ).toBe(404);

    sqlite.run(
      "DELETE FROM workspace_item_changes WHERE workspace_id = ? AND resource = 'dependency'",
      [workspace],
    );
    await expect(verify()).rejects.toThrow(
      /^Production independent workspace item feed check failed for dependencies \(HTTP 503\)\.$/,
    );
    const mismatch = await signedRequest(independentPath, independentProof);
    expect(await mismatch.json()).toEqual({ ...healthy, dependencies: false });

    sqlite.run(
      "DELETE FROM team_memberships WHERE team_id = ? AND account_id = 'owner'",
      [workspace],
    );
    const scopedProof = await signReplicaProbe(key, sha, Date.now(), workspace);
    expect(
      (
        await signedRequest(
          `${replicaProbePath}?${replicaProbeWorkspace}=${workspace}`,
          scopedProof,
        )
      ).status,
    ).toBe(503);
    await verify();

    sqlite.exec("DROP TABLE workspace_item_readers");
    const brokenDiscovery = await signedRequest(
      independentPath,
      independentProof,
    );
    expect(brokenDiscovery.status).toBe(503);
    expect(
      Object.values(await brokenDiscovery.json()).every(
        (flag) => flag === false,
      ),
    ).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
