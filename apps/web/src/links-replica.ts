import { Client } from "@yielded/sync/client";
import { Effect, Layer, Queue, Stream } from "effect";
import { Socket } from "effect/socket";
import { cacheConfirmedLinks, readCachedLinks } from "./links-cache.ts";
import { readLinks } from "./links-client.ts";
import {
  type LinksSnapshot,
  SavedLinksSource,
  applyLinkChanges,
  linksSubscriptionPath,
} from "./links-sync-contract.ts";

const definition = Client.definition(SavedLinksSource, {
  applyEvent: (snapshot, event) => applyLinkChanges(snapshot, [event]),
});

// Each tab owns an independent read-only connection. IndexedDB shares
// confirmed collections without an exclusive coordinator or journal.
export const makeLinksReplicaClient = Client.make(definition, {
  persistence: { mode: "volatile" },
  snapshotRecovery: "on-gap",
});

type LinksReplicaUpdate =
  | { kind: "snapshot"; snapshot: LinksSnapshot }
  | { kind: "unavailable" | "denied" };

export const linksReplica = (accountId: string) =>
  Stream.callback<LinksReplicaUpdate>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const lifetime = new AbortController();
        const { signal } = lifetime;
        let sequence: number | undefined;
        let connection: Client.Connection = "connecting";
        let checking = false;
        const emit = (update: LinksReplicaUpdate) => {
          if (!signal.aborted) Queue.offerUnsafe(queue, update);
        };
        const show = (snapshot: LinksSnapshot) => {
          if (
            signal.aborted ||
            (sequence !== undefined && sequence >= snapshot.sequence)
          )
            return;
          sequence = snapshot.sequence;
          emit({ kind: "snapshot", snapshot });
        };
        const confirm = (snapshot: LinksSnapshot) => {
          if (
            signal.aborted ||
            (sequence !== undefined && sequence > snapshot.sequence)
          )
            return;
          if (sequence === undefined || sequence < snapshot.sequence)
            void cacheConfirmedLinks(accountId, snapshot, signal).catch(
              () => {},
            );
          show(snapshot);
        };
        const check = async () => {
          if (checking || signal.aborted) return;
          checking = true;
          try {
            const requestSignal = AbortSignal.any([
              signal,
              AbortSignal.timeout(5_000),
            ]);
            if (connection === "live") {
              const response = await fetch(linksSubscriptionPath(accountId), {
                method: "HEAD",
                cache: "no-store",
                signal: requestSignal,
              });
              if (response.status === 401 || response.status === 403)
                emit({ kind: "denied" });
              return;
            }
            const snapshot = await Effect.runPromise(readLinks(accountId), {
              signal: requestSignal,
            });
            if (snapshot) confirm(snapshot);
            else emit({ kind: "denied" });
          } catch {
            if (sequence === undefined) emit({ kind: "unavailable" });
          } finally {
            checking = false;
          }
        };

        void readCachedLinks(accountId)
          .then((snapshot) => {
            if (snapshot) show(snapshot);
          })
          .catch(() => {});

        const transport = Client.layerWebSocketTransport(SavedLinksSource, {
          origin: location.origin,
          id: accountId,
        }).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
        const sync = Effect.scoped(
          Effect.gen(function* () {
            const client = yield* makeLinksReplicaClient;
            const lease = yield* client.open(
              SavedLinksSource.address(accountId),
            );
            const fallback = Stream.fromEventListener(window, "online").pipe(
              Stream.merge(Stream.fromEventListener(window, "focus")),
              Stream.merge(Stream.tick("30 seconds").pipe(Stream.drop(1))),
              Stream.runForEach(() =>
                Effect.gen(function* () {
                  yield* Effect.sync(() => void check());
                  if (connection === "parked")
                    yield* lease.recover.pipe(Effect.ignore);
                }),
              ),
            );
            yield* Effect.forkScoped(fallback);
            yield* Client.view(lease).changes.pipe(
              Stream.runForEach((state) =>
                Effect.sync(() => {
                  connection = state.connection;
                  if (state.error?.reason === "Unauthorized")
                    emit({ kind: "denied" });
                  if (state.authoritative)
                    confirm(state.authoritative.snapshot);
                }),
              ),
            );
          }),
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              transport,
              Layer.succeed(Client.CurrentActor, { actorId: accountId }),
            ),
          ),
        );
        void Effect.runPromise(sync, { signal }).catch(() => void check());
        const timeout = window.setTimeout(() => {
          if (connection !== "live") void check();
        }, 1500);
        return () => {
          lifetime.abort();
          window.clearTimeout(timeout);
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  );
