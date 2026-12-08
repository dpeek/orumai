import type { D1Database } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { replicaObjectName } from "../replica-formats.ts";

type TasksBindings = Pick<WorkerEnv, "DB" | "TASKS_REPLICA">;

export const deliverTasksReplica = async (
  env: TasksBindings,
  accountId: string,
) => {
  try {
    await env.TASKS_REPLICA?.getByName(
      replicaObjectName("tasks", accountId),
    ).project();
  } catch {
    console.warn("Could not deliver Tasks replica changes");
  }
};

export const retryTasksReplicas = async (env: TasksBindings) => {
  if (!env.TASKS_REPLICA) return;
  const { results } = await (env.DB as D1Database)
    .prepare(
      `
      SELECT account_id AS accountId FROM task_changes
      WHERE projected_version < version ORDER BY account_id LIMIT 100
    `,
    )
    .all<{ accountId: string }>();
  await Promise.all(
    results.map(({ accountId }) => deliverTasksReplica(env, accountId)),
  );
};
