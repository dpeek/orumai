import { expect, it, vi } from "@effect/vitest";
import { ProtocolError } from "@yielded/sync";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { Server } from "@yielded/sync/server";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { Effect, Exit, Layer, Schema } from "effect";
import { replicaFormats, replicaObjectName } from "../replica-formats.ts";
import { TaskVersion, TaskVersionSource } from "../tasks-sync-contract.ts";
import { versionedReplicaDelivery } from "./versioned-replica-delivery.ts";

const storage = (db: Database): Cloudflare.ObjectState["storage"] => {
  let nextSavepoint = 0;
  return {
    sql: {
      exec: (sql: string, ...bindings: SQLQueryBindings[]) => {
        const statement = db.query(sql);
        const rows = statement.values(...bindings);
        return { columnNames: statement.columnNames, raw: () => rows };
      },
    },
    transaction: async (
      run: (txn: { rollback: () => void }) => Promise<unknown>,
    ) => {
      const name = `fixture_${nextSavepoint++}`;
      db.exec(`SAVEPOINT ${name}`);
      const rollback = () => db.exec(`ROLLBACK TO ${name}`);
      try {
        return await run({ rollback });
      } catch (error) {
        rollback();
        throw error;
      } finally {
        db.exec(`RELEASE ${name}`);
      }
    },
  } as Cloudflare.ObjectState["storage"];
};

const unavailable = () =>
  ProtocolError.make({ reason: "Unavailable", message: "Fixture unavailable" });

it.effect(
  "opens fresh storage alongside incompatible Tasks and Files replicas",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const [kind, namespace] of [
          ["tasks", "tasks"],
          ["files", "files-index-v1"],
        ] as const) {
          using legacy = new Database(":memory:");
          using rebuilt = new Database(":memory:");
          yield* Layer.build(
            Cloudflare.layer(storage(legacy), { storage: { namespace } }),
          );
          const options = {
            storage: { namespace: replicaFormats[kind].namespace },
          };
          const rejected = yield* Effect.exit(
            Layer.build(Cloudflare.layer(storage(legacy), options)),
          );
          expect(Exit.isFailure(rejected)).toBe(true);

          const objects = new Map([
            [replicaObjectName(kind, "owner", 0), legacy],
            [replicaObjectName(kind, "owner", 1), rebuilt],
          ]);
          yield* Layer.build(
            Cloudflare.layer(
              storage(objects.get(replicaObjectName(kind, "owner"))!),
              options,
            ),
          );
          const readNamespace = (database: Database) =>
            database.query("SELECT namespace FROM sync_metadata").get();
          expect(readNamespace(legacy)).toEqual({ namespace });
          expect(readNamespace(rebuilt)).toEqual(options.storage);
        }
      }),
    ),
);

const fixture = (initialVersion: number) =>
  Effect.gen(function* () {
    const sqlite = yield* Effect.acquireRelease(
      Effect.sync(() => new Database(":memory:")),
      (db) => Effect.sync(() => db.close()),
    );
    const d1 = { version: initialVersion, projected: 0 };
    const committed = vi.fn((requested: number) => requested);
    const source = yield* Cloudflare.make(
      Server.make(TaskVersionSource, {
        principal: Schema.TaggedStruct("Projection", {
          accountId: Schema.String,
        }),
        state: TaskVersion,
        initialize: Effect.succeed({ version: initialVersion }),
        snapshot: (state) => state,
        authorize: () => Effect.void,
        actions: {
          project: ({ state, payload }) => {
            const version = Math.max(state.version, committed(payload));
            const next = { version };
            return Effect.succeed(
              Server.commit({
                state: next,
                events: version > state.version ? [next] : [],
                result: version,
              }),
            );
          },
        },
      }),
      {
        storage: storage(sqlite),
        getWebSockets: () => [],
        acceptWebSocket: () => {},
      },
    );
    const readVersion = vi.fn(async () => d1.version);
    const acknowledge = vi.fn(async (version: number) => {
      expect(version).toBeGreaterThanOrEqual(d1.projected);
      expect(version).toBeLessThanOrEqual(d1.version);
      d1.projected = version;
    });
    const execute = vi.fn<(version: number) => void>();
    let loseReply = false;
    const project = versionedReplicaDelivery({
      contract: TaskVersionSource,
      source: () => Promise.resolve(source),
      accountId: "owner",
      actorId: "tasks-projection",
      readVersion,
      execute: (client, command) => {
        execute(command.payload);
        return client.execute(TaskVersionSource.actions.project, command).pipe(
          Effect.tap(() => {
            if (!loseReply) return Effect.void;
            loseReply = false;
            return unavailable();
          }),
        );
      },
      acknowledge,
      unavailable,
    });
    const receipts = () =>
      sqlite
        .query(
          `
        SELECT actor, command,
          generation = json_extract(value, '$.command.admittedGeneration') AS admitted
        FROM sync_receipts ORDER BY command
      `,
        )
        .all();
    const eventCount = () =>
      sqlite
        .query<{ count: number }, []>(
          "SELECT COUNT(*) AS count FROM sync_events",
        )
        .get()!.count;
    return {
      d1,
      project,
      readVersion,
      acknowledge,
      committed,
      execute,
      receipts,
      eventCount,
      loseReply: () => {
        loseReply = true;
      },
    };
  });

it.effect(
  "acknowledges a cold source that is already current without projecting",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const replica = yield* fixture(3);
        yield* Effect.promise(replica.project);
        yield* Effect.promise(replica.project);
        expect(replica.acknowledge.mock.calls).toEqual([[3]]);
        expect(replica.receipts()).toEqual([]);
        expect(replica.eventCount()).toBe(0);
      }),
    ),
);

it.effect(
  "orders overlapping reads and acknowledges the later version returned by the source",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const replica = yield* fixture(1);
        replica.d1.version = 2;
        replica.committed.mockImplementationOnce(() => {
          replica.d1.version = 3;
          return 3;
        });
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        const acknowledge = replica.acknowledge.getMockImplementation()!;
        replica.acknowledge.mockImplementationOnce(async (version) => {
          entered.resolve();
          await finish.promise;
          await acknowledge(version);
        });

        yield* Effect.promise(async () => {
          const first = replica.project();
          const second = replica.project();
          try {
            await Promise.race([entered.promise, first]);
            expect(replica.readVersion).toHaveBeenCalledTimes(1);
            replica.d1.version = 4;
          } finally {
            finish.resolve();
            await Promise.all([first, second]);
          }
        });
        expect(replica.acknowledge.mock.calls).toEqual([[3], [4]]);
        expect(replica.receipts()).toEqual([
          { actor: "tasks-projection", command: "d1:2", admitted: 1 },
          { actor: "tasks-projection", command: "d1:4", admitted: 1 },
        ]);
        expect(replica.eventCount()).toBe(2);
      }),
    ),
);

it.effect("reconciles a failed acknowledgment without publishing twice", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const replica = yield* fixture(1);
      yield* Effect.promise(replica.project);
      yield* Effect.promise(async () => {
        replica.d1.version = 2;
        replica.acknowledge.mockRejectedValueOnce(new Error("D1 unavailable"));
        await expect(replica.project()).rejects.toBeDefined();
        expect(replica.d1.projected).toBe(1);
        expect(replica.eventCount()).toBe(1);
        await replica.project();
        expect(replica.d1.projected).toBe(2);
        replica.d1.version = 1;
        await replica.project();
        expect(replica.d1.projected).toBe(2);
      });
      expect(replica.acknowledge.mock.calls).toEqual([[1], [2], [2]]);
      expect(replica.execute.mock.calls).toEqual([[2]]);
      expect(replica.receipts()).toHaveLength(1);
      expect(replica.eventCount()).toBe(1);
    }),
  ),
);

it.effect(
  "recovers a lost projection reply from the committed source snapshot",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const replica = yield* fixture(1);
        yield* Effect.promise(replica.project);
        yield* Effect.promise(async () => {
          replica.d1.version = 2;
          replica.loseReply();
          await expect(replica.project()).rejects.toBeDefined();
          expect(replica.d1.projected).toBe(1);
          expect(replica.eventCount()).toBe(1);
          await replica.project();
        });
        expect(replica.acknowledge.mock.calls).toEqual([[1], [2]]);
        expect(replica.execute.mock.calls).toEqual([[2]]);
        expect(replica.receipts()).toHaveLength(1);
        expect(replica.eventCount()).toBe(1);
      }),
    ),
);
