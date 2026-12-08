import type { ActionOutcome, ProtocolError, Source } from "@yielded/sync";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { Effect } from "effect";
import type { AccountSyncPrincipal } from "./account-sync-object.ts";

type VersionedSource = Source.Spec & {
  readonly snapshot: { readonly Type: { readonly version: number } };
};

type Watermark = {
  readonly version: number;
  readonly generation: string;
};

type ProjectionCommand = {
  readonly commandId: string;
  readonly admittedGeneration: string;
  readonly payload: number;
};

export const versionedReplicaDelivery = <S extends VersionedSource>({
  contract,
  source,
  accountId,
  actorId,
  readVersion,
  execute,
  acknowledge,
  unavailable,
}: {
  contract: Source.Definition<S>;
  source: () => Promise<Pick<Cloudflare.Handlers, "fetch">>;
  accountId: string;
  actorId: string;
  readVersion: () => Promise<number>;
  execute: (
    client: Cloudflare.RemoteClient<S>,
    command: ProjectionCommand,
  ) => Effect.Effect<
    ActionOutcome<number, never>,
    Effect.Error<Cloudflare.RemoteClient<S>["snapshot"]>
  >;
  acknowledge: (version: number) => Promise<unknown>;
  unavailable: () => ProtocolError;
}) => {
  let delivery = Promise.resolve();
  let watermark: Watermark | undefined;

  const deliver = async () => {
    const { fetch } = await source();
    const version = await readVersion();
    if (version <= (watermark?.version ?? 0)) return;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* Cloudflare.client(contract, {
            address: contract.address(accountId),
            identity: {
              actorId,
              principal: {
                _tag: "Projection",
                accountId,
              } satisfies typeof AccountSyncPrincipal.Type,
              expiresAtMillis: Date.now() + 60_000,
            },
            fetch,
          });
          let confirmed = watermark;
          if (!confirmed) {
            const current = yield* client.snapshot;
            // Yielded wraps every source snapshot in a composite envelope.
            const snapshot = current.snapshot as {
              readonly source: S["snapshot"]["Type"];
            };
            confirmed = {
              version: snapshot.source.version,
              generation: current.position.sourceAuthorityGeneration,
            };
          }
          if (confirmed.version < version) {
            const outcome = yield* execute(client, {
              commandId: `d1:${version}`,
              admittedGeneration: confirmed.generation,
              payload: version,
            });
            if (outcome._tag !== "Succeeded") return yield* unavailable();
            confirmed = {
              version: outcome.result,
              generation: confirmed.generation,
            };
          }

          yield* Effect.tryPromise(() => acknowledge(confirmed.version));
          watermark = confirmed;
        }),
      ),
    );
  };

  return () => {
    // Serialize the D1 read, projection, and acknowledgment for this object.
    const pending = delivery.then(deliver);
    delivery = pending.catch(() => {
      // A lost reply or acknowledgment can leave the source ahead of D1.
      watermark = undefined;
    });
    return pending;
  };
};
