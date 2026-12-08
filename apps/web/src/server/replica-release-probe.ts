import type {
  Request as CloudflareRequest,
  Response as CloudflareResponse,
} from "@cloudflare/workers-types";
import type { Source } from "@yielded/sync";
import {
  layerWebSocketTransport,
  Transport,
} from "@yielded/sync/client/Transport";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Socket } from "effect/socket";

export const probeReplica = async <S extends Source.Spec>(
  contract: Source.Definition<S>,
  object:
    | {
        project(): Promise<unknown>;
        fetch(request: CloudflareRequest): Promise<CloudflareResponse>;
      }
    | undefined,
  accountId: Source.Id<S>,
) => {
  if (!object) return false;
  const origin = "https://replica-release.internal";
  const address = contract.address(accountId);
  const request = new Request(
    `${origin}${contract.path}/${encodeURIComponent(accountId)}`,
    {
      headers: { upgrade: "websocket" },
    },
  );
  try {
    await object.project();
    const forwarded = await Effect.runPromise(
      Cloudflare.prepareRequest(contract, {
        request,
        address,
        identity: {
          actorId: "replica-release",
          principal: { _tag: "ReleaseProbe", accountId },
          expiresAtMillis: Date.now() + 15_000,
        },
      }),
    );
    const response = await object.fetch(
      forwarded as unknown as CloudflareRequest,
    );
    const socket = response.webSocket;
    if (response.status !== 101 || !socket) return false;
    socket.accept();
    try {
      return await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* Transport;
            const first = yield* transport
              .subscribe({
                protocolVersion: 1,
                schemaVersion: contract.schemaVersion,
                address,
              })
              .pipe(Stream.runHead);
            if (Option.isNone(first)) return false;
            // The Sync transport validates the full frame against the contract.
            return Schema.is(
              Schema.TaggedStruct("Snapshot", {
                address: Schema.Struct({
                  id: Schema.Literal(accountId),
                  kind: Schema.Literal(contract.kind),
                }),
                schemaVersion: Schema.Literal(contract.schemaVersion),
                snapshot: Schema.Struct({
                  source: Schema.Struct({ version: Schema.Natural }),
                }),
              }),
            )(first.value);
          }),
        ).pipe(
          Effect.provide(
            layerWebSocketTransport(contract, {
              origin,
              id: accountId,
            }).pipe(
              Layer.provide(
                Layer.succeed(
                  Socket.WebSocketConstructor,
                  () => socket as unknown as WebSocket,
                ),
              ),
            ),
          ),
          Effect.timeout("6 seconds"),
        ),
      );
    } finally {
      if (socket.readyState === WebSocket.OPEN)
        socket.close(1000, "Release check complete");
    }
  } catch (error) {
    console.warn("Replica release probe failed", {
      source: contract.kind,
      error: String(error),
    });
    return false;
  }
};
