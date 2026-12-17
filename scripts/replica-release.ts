import { setTimeout } from "node:timers/promises";
import {
  replicaProbeHeader,
  replicaProbePath,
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
] as const;

export const verifyLiveItemFeed = async (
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
          "Production did not accept the item feed release proof (HTTP 404).",
        );
      await setTimeout(2_000, undefined, { signal });
      continue;
    }
    const health = await response.json().catch(() => undefined);
    const failed = checks.filter((check) => health?.[check] !== true);
    if (response.ok && !failed.length) return;
    throw new Error(
      `Production item feed check failed for ${failed.join(", ") || "the release"} (HTTP ${response.status}).`,
    );
  }
};
