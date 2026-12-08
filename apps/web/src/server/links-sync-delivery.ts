import type { D1Database } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { replicaObjectName } from "../replica-formats.ts";

type LinksBindings = Pick<WorkerEnv, "DB" | "SAVED_LINKS">;

export const deliverSavedLinks = async (
  env: LinksBindings,
  accountId: string,
) => {
  if (!env.SAVED_LINKS) return;
  try {
    await env.SAVED_LINKS.getByName(
      replicaObjectName("links", accountId),
    ).project();
  } catch {
    // D1 retains changes through failed deliveries. The scheduled worker retries them.
    console.warn("Could not deliver saved link changes");
  }
};

export const retrySavedLinks = async (env: LinksBindings) => {
  if (!env.SAVED_LINKS) return;
  const { results } = await (env.DB as D1Database)
    .prepare(
      `
    SELECT owner_id AS accountId FROM link_changes
    GROUP BY owner_id ORDER BY MIN(sequence) LIMIT 100
  `,
    )
    .all<{ accountId: string }>();
  await Promise.all(
    results.map(({ accountId }) => deliverSavedLinks(env, accountId)),
  );
};
