import { expect, it } from "@effect/vitest";
import { ProtocolError } from "@yielded/sync/Model";
import { Client } from "@yielded/sync/client";
import { type Cause, Effect, Queue, type Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { makeLinksReplicaClient } from "./links-replica.ts";
import { SavedLinksSource } from "./links-sync-contract.ts";

const accountId = "account";
const address = SavedLinksSource.address(accountId);
const position = (cursor: number) => ({
  cursor,
  sourceAuthorityGeneration: "00000000-0000-4000-8000-000000000001",
});
const header = { address, protocolVersion: 1, schemaVersion: 1 };
const link = (id: string, savedAt: number) => ({
  id,
  url: `https://${id}.example`,
  savedAt,
});
const original = link("original", 1);
const added = link("added", 2);
const replacement = link("replacement", 4);
const snapshot = (sequence: number, links: readonly (typeof original)[]) => ({
  ...header,
  _tag: "Snapshot",
  position: position(sequence),
  snapshot: { source: { sequence, links }, plugins: {} },
});

const connect = Effect.gen(function* () {
  const subscriptions = yield* Queue.unbounded<{
    after: ReturnType<typeof position> | undefined;
    frames: Queue.Queue<Schema.Json, Cause.Done>;
  }>();
  let snapshotRequests = 0;
  let serverSnapshot = snapshot(1, [original]);
  const unexpected = () =>
    Effect.fail(
      ProtocolError.make({ reason: "Forbidden", message: "Read-only client" }),
    );
  const transport: Client.Transport = {
    snapshot: () =>
      Effect.sync(() => {
        snapshotRequests += 1;
        return serverSnapshot;
      }),
    subscribe: ({ after }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const frames = yield* Queue.unbounded<Schema.Json, Cause.Done>();
          yield* Queue.offer(subscriptions, { after, frames });
          return Stream.fromQueue(frames);
        }),
      ),
    execute: unexpected,
    result: unexpected,
    publishMessage: unexpected,
  };
  const client = yield* makeLinksReplicaClient.pipe(
    Effect.provideService(Client.Transport, transport),
    Effect.provideService(Client.CurrentActor, { actorId: accountId }),
  );
  const lease = yield* client.open(address);
  const initial = yield* Queue.take(subscriptions);
  expect(initial.after).toBeUndefined();
  yield* Queue.offer(initial.frames, serverSnapshot);
  yield* lease.ready;
  return {
    lease,
    initial,
    subscriptions,
    snapshotRequests: () => snapshotRequests,
    setSnapshot: (next: typeof serverSnapshot) => {
      serverSnapshot = next;
    },
  };
});

it.effect(
  "keeps an idle Links subscription live without fetching a snapshot",
  () =>
    Effect.gen(function* () {
      const replica = yield* connect;
      yield* TestClock.adjust("65 seconds");

      expect((yield* replica.lease.read).connection).toBe("live");
      expect(replica.snapshotRequests()).toBe(0);
    }),
);

it.effect(
  "replays a missed link change and loads a snapshot after a replay gap",
  () =>
    Effect.gen(function* () {
      const replica = yield* connect;
      const confirmed = (cursor: number) =>
        replica.lease.changes.pipe(
          Stream.filter(
            (state) =>
              state.connection === "live" &&
              state.authoritative?.position.cursor === cursor,
          ),
          Stream.runHead,
        );

      replica.setSnapshot(snapshot(2, [added, original]));
      yield* Queue.end(replica.initial.frames);
      yield* TestClock.adjust("1 second");
      const replay = yield* Queue.take(replica.subscriptions);
      expect(replay.after).toEqual(position(1));
      expect(replica.snapshotRequests()).toBe(0);
      yield* Queue.offer(replay.frames, {
        ...header,
        _tag: "Events",
        position: position(2),
        events: [
          {
            position: position(2),
            event: {
              namespace: "$source",
              payload: { _tag: "Upsert", sequence: 2, link: added },
            },
          },
        ],
      });
      yield* confirmed(2);
      expect((yield* replica.lease.read).value?.source.links).toEqual([
        added,
        original,
      ]);

      replica.setSnapshot(snapshot(4, [replacement]));
      yield* Queue.end(replay.frames);
      yield* TestClock.adjust("1 second");
      const gap = yield* Queue.take(replica.subscriptions);
      expect(gap.after).toEqual(position(2));
      yield* Queue.offer(gap.frames, {
        ...header,
        _tag: "ResyncRequired",
        position: position(4),
        reason: "Position is outside retained replay",
      });
      yield* TestClock.adjust("1 second");
      const resumed = yield* Queue.take(replica.subscriptions);
      expect(resumed.after).toEqual(position(4));
      expect(replica.snapshotRequests()).toBe(1);
      yield* Queue.offer(resumed.frames, {
        ...header,
        _tag: "Events",
        position: position(4),
        events: [],
      });
      yield* confirmed(4);
      expect((yield* replica.lease.read).value?.source.links).toEqual([
        replacement,
      ]);
    }),
);
