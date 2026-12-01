import {
  DurableObjectState,
  fromDurableObjectState,
} from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import type {
  D1Database,
  Request as CloudflareRequest,
  Response as CloudflareResponse,
  WebSocket as CloudflareWebSocket,
} from "@cloudflare/workers-types";
import { layer as alchemyStorage } from "@yielded/sync-platform-alchemy-cf/Storage";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { ProtocolError } from "@yielded/sync";
import { Server } from "@yielded/sync/server";
import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, Schema, Scope } from "effect";
import {
  LinksSnapshot,
  SavedLinksSource,
  applyLinkChanges,
} from "../links-sync-contract.ts";
import {
  acknowledgeLinkChanges,
  readLinkChanges,
  readLinksSnapshot,
} from "./links-outbox.ts";
import { isActiveSocketSession } from "./workspace-events.ts";

const Principal = Schema.TaggedUnion({
  Browser: {
    accountId: Schema.String,
    sessionId: Schema.String,
    securityRevision: Schema.String,
  },
  Projection: { accountId: Schema.String },
});

const unavailable = () =>
  ProtocolError.make({
    reason: "Unavailable",
    message: "Saved links unavailable",
  });
const denied = () =>
  ProtocolError.make({
    reason: "Forbidden",
    message: "Saved links access denied",
  });

const definition = (db: D1Database, accountId: string) =>
  Server.make(SavedLinksSource, {
    principal: Principal,
    state: LinksSnapshot,
    initialize: Effect.tryPromise({
      try: () => readLinksSnapshot(db, accountId),
      catch: unavailable,
    }),
    snapshot: (state) => state,
    authorize: ({ principal, address, operation }) =>
      Effect.gen(function* () {
        if (address.id !== accountId || principal.accountId !== accountId)
          return yield* denied();
        if (principal._tag === "Projection") {
          if (operation._tag === "subscribe" || operation._tag === "message")
            return yield* denied();
          return;
        }
        if (operation._tag !== "snapshot" && operation._tag !== "subscribe")
          return yield* denied();
        const active = yield* Effect.tryPromise({
          try: () =>
            isActiveSocketSession(db, { ...principal, mailboxId: null }),
          catch: unavailable,
        });
        if (!active) return yield* denied();
      }),
    actions: {
      project: ({ state, payload }) => {
        const events = payload.filter(
          ({ sequence }) => sequence > state.sequence,
        );
        const next = applyLinkChanges(state, events);
        return Effect.succeed(
          Server.commit({ state: next, events, result: next.sequence }),
        );
      },
    },
  });

export class SavedLinks extends DurableObject<{ DB: D1Database }> {
  private readonly scope = Scope.makeUnsafe();
  private readonly accountId = this.ctx.id.name;
  private readonly source = this.ctx.blockConcurrencyWhile(() => {
    if (!this.accountId)
      throw new Error("Saved Links requires an account name");
    const storage = alchemyStorage({
      storage: { namespace: "saved-links-v1" },
    }).pipe(
      Layer.provide(
        Layer.succeed(DurableObjectState, fromDurableObjectState(this.ctx)),
      ),
    );
    return Effect.runPromise(
      Cloudflare.make(definition(this.env.DB, this.accountId), this.ctx, {
        storage,
      }).pipe(Effect.provideService(Scope.Scope, this.scope)),
    );
  });
  private delivery: Promise<void> = Promise.resolve();
  private watermark?: {
    sequence: number;
    generation: string;
  };

  async fetch(request: CloudflareRequest): Promise<CloudflareResponse> {
    const source = await this.source;
    return Effect.runPromise(
      source
        .fetch(request as unknown as Request)
        .pipe(
          Effect.catchTag("ProtocolError", (error) =>
            Effect.succeed(Cloudflare.errorResponse(error)),
          ),
        ),
    ) as unknown as Promise<CloudflareResponse>;
  }

  async webSocketMessage(
    socket: CloudflareWebSocket,
    message: string | ArrayBuffer,
  ) {
    const source = await this.source;
    await Effect.runPromise(
      source.webSocketMessage(socket as unknown as WebSocket, message),
    );
  }

  async webSocketClose(socket: CloudflareWebSocket) {
    const source = await this.source;
    await Effect.runPromise(
      source.webSocketClose(socket as unknown as WebSocket),
    );
  }

  async webSocketError(socket: CloudflareWebSocket) {
    const source = await this.source;
    await Effect.runPromise(
      source.webSocketError(socket as unknown as WebSocket),
    );
  }

  project() {
    // Keep D1 reads and acknowledgements ordered across overlapping Worker requests.
    const delivery = this.delivery.then(() => this.deliver());
    this.delivery = delivery.catch(() => {});
    return delivery;
  }

  private async deliver() {
    const accountId = this.accountId!;
    const source = await this.source;
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen({ self: this }, function* () {
            const client = yield* Cloudflare.client(SavedLinksSource, {
              address: SavedLinksSource.address(accountId),
              identity: {
                actorId: "links-projection",
                principal: Principal.cases.Projection.make({ accountId }),
                expiresAtMillis: Date.now() + 60_000,
              },
              fetch: source.fetch,
            });
            if (!this.watermark) {
              const snapshot = yield* client.snapshot;
              this.watermark = {
                generation: snapshot.position.sourceAuthorityGeneration,
                sequence: snapshot.snapshot.source.sequence,
              };
              yield* Effect.tryPromise(() =>
                acknowledgeLinkChanges(
                  this.env.DB,
                  accountId,
                  snapshot.snapshot.source.sequence,
                ),
              );
            }
            let { sequence, generation } = this.watermark;
            for (;;) {
              const changes = yield* Effect.tryPromise(() =>
                readLinkChanges(this.env.DB, accountId, sequence),
              );
              const last = changes.at(-1);
              if (!last) break;
              const outcome = yield* client.execute(
                SavedLinksSource.actions.project,
                {
                  commandId: `d1:${last.sequence}`,
                  admittedGeneration: generation,
                  payload: changes,
                },
              );
              if (outcome._tag !== "Succeeded") return yield* unavailable();
              sequence = outcome.result;
              this.watermark = { sequence, generation };
              yield* Effect.tryPromise(() =>
                acknowledgeLinkChanges(this.env.DB, accountId, sequence),
              );
            }
          }),
        ),
      );
    } catch (error) {
      // Read committed state on retry, including when the prior RPC lost its response.
      this.watermark = undefined;
      throw error;
    }
  }
}
