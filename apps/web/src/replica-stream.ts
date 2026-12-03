import type { Source } from "@yielded/sync";
import { Client, type ClientError } from "@yielded/sync/client";
import { Effect, Layer, Queue, Stream, type Scope } from "effect";
import { Socket } from "effect/socket";

type ReplicaUpdate<A> =
  | { kind: "snapshot"; snapshot: A }
  | { kind: "unavailable" | "denied" }
  | { kind: "cache-miss" };

export const replicaStream = <S extends Source.Spec>(
  accountId: string,
  {
    source,
    client,
    readCached,
    cacheConfirmed,
    readCurrent,
    versionOf,
  }: {
    source: Source.Definition<S>;
    client: Effect.Effect<
      Client.Runtime<S>,
      ClientError,
      Client.CurrentActor | Client.Transport | Scope.Scope
    >;
    readCached: (accountId: string) => Promise<S["snapshot"]["Type"] | null>;
    cacheConfirmed: (
      accountId: string,
      snapshot: S["snapshot"]["Type"],
      signal: AbortSignal,
    ) => Promise<unknown>;
    readCurrent: (
      accountId: string,
    ) => Effect.Effect<S["snapshot"]["Type"] | null, unknown>;
    versionOf: (snapshot: S["snapshot"]["Type"]) => number;
  },
) =>
  Stream.callback<ReplicaUpdate<S["snapshot"]["Type"]>>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const lifetime = new AbortController();
        const { signal } = lifetime;
        let sequence: number | undefined;
        let connection: Client.Connection = "connecting";
        let checking = false;
        const emit = (update: ReplicaUpdate<S["snapshot"]["Type"]>) => {
          if (!signal.aborted) Queue.offerUnsafe(queue, update);
        };
        const deny = () => {
          emit({ kind: "denied" });
          lifetime.abort();
        };
        const show = (snapshot: S["snapshot"]["Type"]) => {
          if (
            signal.aborted ||
            (sequence !== undefined && sequence >= versionOf(snapshot))
          )
            return;
          sequence = versionOf(snapshot);
          emit({ kind: "snapshot", snapshot });
        };
        const confirm = (snapshot: S["snapshot"]["Type"]) => {
          if (
            signal.aborted ||
            (sequence !== undefined && sequence > versionOf(snapshot))
          )
            return;
          if (sequence === undefined || sequence < versionOf(snapshot))
            void cacheConfirmed(accountId, snapshot, signal).catch(() => {});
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
              const response = await fetch(
                `${source.path}/${encodeURIComponent(accountId)}`,
                {
                  method: "HEAD",
                  cache: "no-store",
                  signal: requestSignal,
                },
              );
              if (response.status === 401 || response.status === 403) deny();
              return;
            }
            const snapshot = await Effect.runPromise(readCurrent(accountId), {
              signal: requestSignal,
            });
            if (snapshot) confirm(snapshot);
            else deny();
          } catch {
            if (sequence === undefined) emit({ kind: "unavailable" });
          } finally {
            checking = false;
          }
        };

        void readCached(accountId)
          .catch(() => null)
          .then((snapshot) => {
            if (snapshot) show(snapshot);
            else if (sequence === undefined) emit({ kind: "cache-miss" });
          });

        const transport = Client.layerWebSocketTransport(source, {
          origin: location.origin,
          id: accountId,
        }).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
        const sync = Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* client;
            const lease = yield* runtime.open(source.address(accountId));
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
                  if (state.error?.reason === "Unauthorized") deny();
                  else if (state.authoritative)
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
