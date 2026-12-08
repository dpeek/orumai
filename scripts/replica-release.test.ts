import { expect, it } from "@effect/vitest";
import { replicaFormats } from "../apps/web/src/replica-formats.ts";
import {
  replicaProbeHeader,
  replicaProbePath,
  signReplicaProbe,
  verifyReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";
import { replicaRebuilds } from "./replica-release.ts";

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
