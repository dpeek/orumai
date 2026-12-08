import type { D1Database } from "@cloudflare/workers-types";
import { ProtocolError } from "@yielded/sync";
import { Server } from "@yielded/sync/server";
import { Effect } from "effect";
import { TaskVersion, TaskVersionSource } from "../tasks-sync-contract.ts";
import {
  AccountSyncObject,
  AccountSyncPrincipal,
  authorizeAccountSync,
} from "./account-sync-object.ts";
import { taskVersion } from "./tasks-store.ts";
import { versionedReplicaDelivery } from "./versioned-replica-delivery.ts";

const unavailable = () =>
  ProtocolError.make({
    reason: "Unavailable",
    message: "Tasks replica unavailable",
  });

const definition = (db: D1Database, accountId: string) =>
  Server.make(TaskVersionSource, {
    principal: AccountSyncPrincipal,
    state: TaskVersion,
    initialize: Effect.tryPromise({
      try: async () => ({ version: await taskVersion(db, accountId) }),
      catch: unavailable,
    }),
    snapshot: (state) => state,
    authorize: authorizeAccountSync(db, accountId, "Tasks replica"),
    actions: {
      project: ({ state, payload }) => {
        const next = payload > state.version ? { version: payload } : state;
        return Effect.succeed(
          Server.commit({
            state: next,
            events: next === state ? [] : [next],
            result: next.version,
          }),
        );
      },
    },
  });

export class TasksReplica extends AccountSyncObject {
  // Start the version source without opening the old collection snapshot.
  protected readonly source = this.openSource("tasks-version", definition);
  private readonly deliverVersion = versionedReplicaDelivery({
    contract: TaskVersionSource,
    source: this.source,
    accountId: this.accountId!,
    actorId: "tasks-projection",
    readVersion: () => taskVersion(this.env.DB, this.accountId!),
    execute: (client, command) =>
      client.execute(TaskVersionSource.actions.project, command),
    acknowledge: (version) =>
      this.env.DB.prepare(
        `
        UPDATE task_changes SET projected_version = ?2
        WHERE account_id = ?1 AND projected_version < ?2 AND version >= ?2
      `,
      )
        .bind(this.accountId!, version)
        .run(),
    unavailable,
  });

  project() {
    return this.withActiveAccount(this.deliverVersion);
  }
}
