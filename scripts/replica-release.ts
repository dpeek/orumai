import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Schema } from "effect";
import {
  replicaFormats,
  type ReplicaKind,
} from "../apps/web/src/replica-formats.ts";
import {
  replicaProbeHeader,
  replicaProbePath,
  signReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";

const commonProjection = "apps/web/src/server/account-sync-object.ts";
const versionedDelivery = "apps/web/src/server/versioned-replica-delivery.ts";
const inputs = {
  tasks: [
    "apps/web/src/tasks-sync-contract.ts",
    "apps/web/src/task-page-contract.ts",
    "apps/web/src/tasks-contract.ts",
    "apps/web/src/items-contract.ts",
    "apps/web/src/server/tasks-sync-object.ts",
    "apps/web/src/server/tasks-store.ts",
    commonProjection,
    versionedDelivery,
  ],
  files: [
    "apps/web/src/files-sync-contract.ts",
    "apps/web/src/files-contract.ts",
    "apps/web/src/items-contract.ts",
    "apps/web/src/server/files-sync-object.ts",
    "apps/web/src/server/files-store.ts",
    commonProjection,
    versionedDelivery,
  ],
  links: [
    "apps/web/src/links-sync-contract.ts",
    "apps/web/src/links-contract.ts",
    "packages/core/src/links.ts",
    "apps/web/src/server/links-sync-object.ts",
    "apps/web/src/server/links-outbox.ts",
    commonProjection,
  ],
} satisfies Record<ReplicaKind, readonly string[]>;
const kinds = ["tasks", "files", "links"] as const;
const reviewFile = "scripts/replica-formats.review.json";
const Format = Schema.Struct({
  storageVersion: Schema.Natural,
  cacheVersion: Schema.Natural,
  namespace: Schema.NonEmptyString,
});
export const ReplicaFormats = Schema.Struct({
  tasks: Format,
  files: Format,
  links: Format,
});
type Formats = typeof ReplicaFormats.Type;
const legacyFormats: Formats = {
  tasks: { storageVersion: 0, cacheVersion: 1, namespace: "tasks-version" },
  files: { storageVersion: 0, cacheVersion: 2, namespace: "files-index-v2" },
  links: { storageVersion: 0, cacheVersion: 1, namespace: "saved-links-v1" },
};

const fingerprints = async (checkout: string) =>
  Object.fromEntries(
    await Promise.all(
      kinds.map(async (kind) => {
        const hash = createHash("sha256");
        for (const path of inputs[kind]) {
          hash.update(path).update("\0");
          hash
            .update(await Bun.file(resolve(checkout, path)).bytes())
            .update("\0");
        }
        return [kind, hash.digest("hex")];
      }),
    ),
  );

export const verifyReplicaReview = async (checkout: string) => {
  const recorded = await Bun.file(resolve(checkout, reviewFile)).json();
  const actual = await fingerprints(checkout);
  const changed = kinds.filter((kind) => recorded[kind] !== actual[kind]);
  if (changed.length > 0)
    throw new Error(
      `Review the replica changes for ${changed.join(", ")}. Keep the storage version if existing replicas remain compatible, or advance storageVersion and cacheVersion together to rebuild from D1. Then run bun scripts/replica-release.ts --review.`,
    );
};

export const replicaRebuilds = (after: Formats, before = legacyFormats) =>
  kinds.filter((kind) => {
    const previous = before[kind];
    const next = after[kind];
    if (
      next.storageVersion < previous.storageVersion ||
      next.cacheVersion < previous.cacheVersion
    )
      throw new Error(`The ${kind} replica format would go backwards.`);
    if (
      next.storageVersion === previous.storageVersion &&
      next.namespace !== previous.namespace
    )
      throw new Error(
        `Changing the ${kind} SQLite namespace requires a new storage version.`,
      );
    if (next.storageVersion === previous.storageVersion) return false;
    if (next.cacheVersion <= previous.cacheVersion)
      throw new Error(`A ${kind} rebuild must also increase cacheVersion.`);
    return true;
  });

export const verifyLiveReplicaSockets = async (
  origin: string,
  sha: string,
  secret: string,
  signal: AbortSignal,
) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(new URL(replicaProbePath, origin), {
      method: "POST",
      redirect: "error",
      headers: { [replicaProbeHeader]: await signReplicaProbe(secret, sha) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (response.status === 404) {
      // The probe may reach an older Worker while the new release propagates.
      await response.body?.cancel();
      if (attempt === 4)
        throw new Error(
          "Production did not accept the replica release proof (HTTP 404).",
        );
      await setTimeout(2_000, undefined, { signal });
      continue;
    }
    const health = await response.json().catch(() => undefined);
    if (response.ok && health?.tasks === true && health?.files === true) return;
    const failed = [
      ...(health?.tasks === true ? [] : ["Tasks"]),
      ...(health?.files === true ? [] : ["Files"]),
    ];
    throw new Error(
      `Production replica check failed for ${failed.join(" and ") || "the release"} (HTTP ${response.status}).`,
    );
  }
};

if (import.meta.main) {
  const checkout = process.cwd();
  if (process.argv[2] === "--review")
    await Bun.write(
      resolve(checkout, reviewFile),
      JSON.stringify(await fingerprints(checkout), null, 2) + "\n",
    );
  else {
    await verifyReplicaReview(checkout);
    replicaRebuilds(replicaFormats, replicaFormats);
  }
}
