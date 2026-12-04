import type { Source } from "@yielded/sync";
import { Client, type ClientError } from "@yielded/sync/client";
import { Effect, Layer, Queue, Stream, type Scope } from "effect";
import { Socket } from "effect/socket";

type ReplicaUpdate<A> =
  | { kind: "snapshot"; snapshot: A }
  | { kind: "unavailable" | "denied" }
  | { kind: "cache-miss" };

export const replicaStream = <S extends Source.Spec, A>(
  accountId: string,
  {
    source,
    client,
    readCached,
    cacheConfirmed,
    readCurrent,
    authoritativeUpdate,
    versionOf,
  }: {
    source: Source.Definition<S>;
    client: Effect.Effect<
      Client.Runtime<S>,
      ClientError,
      Client.CurrentActor | Client.Transport | Scope.Scope
    >;
    readCached: (accountId: string) => Promise<A | null>;
    cacheConfirmed: (
      accountId: string,
      snapshot: A,
      signal: AbortSignal,
    ) => Promise<unknown>;
    readCurrent: (accountId: string) => Effect.Effect<A | null, unknown>;
    authoritativeUpdate: (
      snapshot: S["snapshot"]["Type"],
    ) =>
      { kind: "snapshot"; snapshot: A } | { kind: "version"; version: number };
    versionOf: (snapshot: A) => number;
  },
) =>
  Stream.callback<ReplicaUpdate<A>>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const lifetime = new AbortController();
        const { signal } = lifetime;
        let sequence: number | undefined;
        let announcedVersion: number | undefined;
        let connection: Client.Connection = "connecting";
        let checking = false;
        const needsSnapshot = () =>
          announcedVersion !== undefined &&
          (sequence === undefined || sequence < announcedVersion);
        const emit = (update: ReplicaUpdate<A>) => {
          if (!signal.aborted) Queue.offerUnsafe(queue, update);
        };
        const deny = () => {
          emit({ kind: "denied" });
          lifetime.abort();
        };
        const show = (snapshot: A) => {
          if (
            signal.aborted ||
            (sequence !== undefined && sequence >= versionOf(snapshot))
          )
            return;
          sequence = versionOf(snapshot);
          emit({ kind: "snapshot", snapshot });
        };
        const confirm = (snapshot: A) => {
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
          const requestedVersion = announcedVersion;
          try {
            if (connection === "live" && !needsSnapshot()) {
              const response = await fetch(
                `${source.path}/${encodeURIComponent(accountId)}`,
                {
                  method: "HEAD",
                  cache: "no-store",
                  signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
                },
              );
              if (response.status === 401 || response.status === 403) deny();
              return;
            }
            const snapshot = await Effect.runPromise(readCurrent(accountId), {
              signal,
            });
            if (!snapshot) deny();
            else if (
              announcedVersion === undefined ||
              versionOf(snapshot) >= announcedVersion
            )
              confirm(snapshot);
          } catch {
            if (sequence === undefined) emit({ kind: "unavailable" });
          } finally {
            checking = false;
            if (requestedVersion !== announcedVersion && needsSnapshot())
              void check();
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
                  else if (state.authoritative) {
                    const update = authoritativeUpdate(
                      state.authoritative.snapshot,
                    );
                    if (update.kind === "snapshot") confirm(update.snapshot);
                    else {
                      announcedVersion = Math.max(
                        announcedVersion ?? 0,
                        update.version,
                      );
                      if (needsSnapshot()) void check();
                    }
                  }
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
