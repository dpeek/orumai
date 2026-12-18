import { setTimeout } from "node:timers/promises";
import {
  replicaProbeHeader,
  replicaProbeIndependent,
  replicaProbePath,
  replicaProbeWorkspace,
  signReplicaProbe,
} from "../apps/web/src/replica-release-proof.ts";

const checks = [
  "items",
  "projects",
  "tasks",
  "files",
  "links",
  "tags",
  "contacts",
  "relationships",
  "dependencies",
] as const;

const verifyItemFeedScope = async (
  origin: string,
  sha: string,
  secret: string,
  signal: AbortSignal,
  scope?: typeof replicaProbeIndependent,
) => {
  const url = new URL(replicaProbePath, origin);
  const label = scope ? "independent workspace item feed" : "item feed";
  if (scope) url.searchParams.set(replicaProbeWorkspace, scope);
  for (let attempt = 0; attempt < 5; attempt++) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        [replicaProbeHeader]: await signReplicaProbe(
          secret,
          sha,
          Date.now(),
          scope,
        ),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    }).catch(() => {
      signal.throwIfAborted();
      throw new Error(`Production ${label} check could not be completed.`);
    });
    if (response.status === 404) {
      // The probe may reach an older Worker while the new release propagates.
      await response.body?.cancel().catch(() => undefined);
      if (attempt === 4)
        throw new Error(
          `Production did not accept the ${label} release proof (HTTP 404).`,
        );
      await setTimeout(2_000, undefined, { signal });
      continue;
    }
    const health = await response.json().catch(() => undefined);
    signal.throwIfAborted();
    if (health?.items === false)
      throw new Error(
        `Production ${label} check could not be completed (HTTP ${response.status}).`,
      );
    const failed = checks.filter((check) => health?.[check] !== true);
    if (response.ok && !failed.length) return;
    throw new Error(
      `Production ${label} check failed for ${failed.join(", ") || "the release"} (HTTP ${response.status}).`,
    );
  }
};

export const verifyLiveItemFeed = async (
  origin: string,
  sha: string,
  secret: string,
  signal: AbortSignal,
) => {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  await verifyItemFeedScope(origin, sha, secret, budget);
  await verifyItemFeedScope(
    origin,
    sha,
    secret,
    budget,
    replicaProbeIndependent,
  );
};
