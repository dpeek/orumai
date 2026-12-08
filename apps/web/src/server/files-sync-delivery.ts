import type { D1Database } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { replicaObjectName } from "../replica-formats.ts";

type FilesBindings = Pick<WorkerEnv, "DB" | "FILES_INDEX">;

export const deliverFilesIndex = async (
  env: FilesBindings,
  accountId: string,
) => {
  try {
    await env.FILES_INDEX?.getByName(
      replicaObjectName("files", accountId),
    ).project();
  } catch {
    console.warn("Could not deliver Files index changes");
  }
};

export const retryFilesIndexes = async (env: FilesBindings) => {
  if (!env.FILES_INDEX) return;
  const { results } = await (env.DB as D1Database)
    .prepare(
      `
      SELECT account_id AS accountId FROM file_changes
      WHERE projected_version < version ORDER BY account_id LIMIT 100
    `,
    )
    .all<{ accountId: string }>();
  await Promise.all(
    results.map(({ accountId }) => deliverFilesIndex(env, accountId)),
  );
};
