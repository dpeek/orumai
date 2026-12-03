import type { D1Database } from "@cloudflare/workers-types";
import { ProtocolError } from "@yielded/sync";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { Server } from "@yielded/sync/server";
import { Effect } from "effect";
import { TaskSnapshot } from "../tasks-contract.ts";
import {
  TaskSnapshotSource,
  taskSnapshotChange,
} from "../tasks-sync-contract.ts";
import {
  AccountSyncObject,
  AccountSyncPrincipal,
  authorizeAccountSync,
} from "./account-sync-object.ts";
import { taskIndex, taskVersion } from "./tasks-store.ts";

const unavailable = () =>
  ProtocolError.make({
    reason: "Unavailable",
    message: "Tasks replica unavailable",
  });

const definition = (db: D1Database, accountId: string) => {
  const read = Effect.tryPromise({
    try: () => taskIndex(db, accountId),
    catch: unavailable,
  });
  return Server.make(TaskSnapshotSource, {
    principal: AccountSyncPrincipal,
    state: TaskSnapshot,
    initialize: read,
    snapshot: (state) => state,
    authorize: authorizeAccountSync(db, accountId, "Tasks replica"),
    actions: {
      project: ({ state, payload }) =>
        Effect.gen(function* () {
          if (payload <= state.version)
            return Server.commit({ state, events: [], result: state.version });
          const next = yield* read;
          if (next.version < payload) return yield* unavailable();
          return Server.commit({
            state: next,
            events: [taskSnapshotChange(state, next)],
            result: next.version,
          });
        }),
    },
  });
};

export class TasksReplica extends AccountSyncObject {
  protected readonly source = this.openSource("tasks", definition);
  private delivery = Promise.resolve();
  private watermark?: { version: number; generation: string };

  project() {
    // Order D1 reads and acknowledgements across concurrent writes and retries.
    const delivery = this.delivery.then(() => this.deliver());
    this.delivery = delivery.catch(() => {});
    return delivery;
  }

  private async deliver() {
    const accountId = this.accountId!;
    const source = await this.source;
    const db = this.env.DB;
    const version = await taskVersion(db, accountId);
    if (version <= (this.watermark?.version ?? 0)) return;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen({ self: this }, function* () {
          const client = yield* Cloudflare.client(TaskSnapshotSource, {
            address: TaskSnapshotSource.address(accountId),
            identity: {
              actorId: "tasks-projection",
              principal: AccountSyncPrincipal.cases.Projection.make({
                accountId,
              }),
              expiresAtMillis: Date.now() + 60_000,
            },
            fetch: source.fetch,
          });
          let watermark = this.watermark;
          if (!watermark) {
            const current = yield* client.snapshot;
            watermark = {
              version: current.snapshot.source.version,
              generation: current.position.sourceAuthorityGeneration,
            };
          }
          if (watermark.version < version) {
            const outcome = yield* client.execute(
              TaskSnapshotSource.actions.project,
              {
                commandId: `d1:${version}`,
                admittedGeneration: watermark.generation,
                payload: version,
              },
            );
            if (outcome._tag !== "Succeeded") return yield* unavailable();
            watermark = {
              version: outcome.result,
              generation: watermark.generation,
            };
          }

          const { version: delivered } = watermark;
          yield* Effect.tryPromise(() =>
            db
              .prepare(
                `
            UPDATE task_changes SET projected_version = ?2
            WHERE account_id = ?1 AND projected_version < ?2 AND version >= ?2
          `,
              )
              .bind(accountId, delivered)
              .run(),
          );
          this.watermark = watermark;
        }),
      ),
    ).catch((error) => {
      this.watermark = undefined;
      throw error;
    });
  }
}
