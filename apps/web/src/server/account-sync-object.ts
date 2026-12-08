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
import { ProtocolError, type Source } from "@yielded/sync";
import { layer as alchemyStorage } from "@yielded/sync-platform-alchemy-cf/Storage";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import type { Server } from "@yielded/sync/server";
import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, Schema, Scope } from "effect";
import {
  replicaAccountId,
  replicaFormats,
  type ReplicaKind,
  replicaObjectName,
} from "../replica-formats.ts";
import { isActiveSocketSession } from "./workspace-events.ts";

export const AccountSyncPrincipal = Schema.TaggedUnion({
  Browser: {
    accountId: Schema.String,
    sessionId: Schema.String,
    securityRevision: Schema.String,
  },
  Projection: { accountId: Schema.String },
  ReleaseProbe: { accountId: Schema.String },
});

export const authorizeAccountSync = (
  db: D1Database,
  accountId: string,
  resource: string,
) =>
  Effect.fnUntraced(function* ({
    principal,
    address,
    operation,
  }: {
    principal: typeof AccountSyncPrincipal.Type;
    address: { id: string };
    operation: Server.AuthorizationOperation;
  }) {
    const denied = ProtocolError.make({
      reason: "Forbidden",
      message: `${resource} access denied`,
    });
    if (address.id !== accountId || principal.accountId !== accountId)
      return yield* denied;
    if (principal._tag === "ReleaseProbe") {
      if (operation._tag !== "snapshot" && operation._tag !== "subscribe")
        return yield* denied;
      return;
    }
    if (principal._tag === "Projection") {
      if (operation._tag === "subscribe" || operation._tag === "message")
        return yield* denied;
      return;
    }
    if (operation._tag !== "snapshot" && operation._tag !== "subscribe")
      return yield* denied;
    const active = yield* Effect.tryPromise({
      try: () => isActiveSocketSession(db, { ...principal, mailboxId: null }),
      catch: () =>
        ProtocolError.make({
          reason: "Unavailable",
          message: `${resource} unavailable`,
        }),
    });
    if (!active) return yield* denied;
  });

export abstract class AccountSyncObject extends DurableObject<{
  DB: D1Database;
}> {
  protected readonly accountId = replicaAccountId(this.ctx.id.name);
  protected abstract readonly kind: ReplicaKind;
  protected abstract openCurrentSource(): Promise<Cloudflare.Handlers>;
  private handlers?: Promise<Cloudflare.Handlers>;
  private readonly pending = new Set<Promise<unknown>>();
  private erasing = false;

  private get retired() {
    return (
      !this.accountId ||
      this.ctx.id.name !== replicaObjectName(this.kind, this.accountId)
    );
  }

  protected get source() {
    return (this.handlers ??= this.openCurrentSource());
  }

  protected async withActiveAccount<A>(work: () => Promise<A>) {
    if (this.erasing || this.retired) return;
    const pending = (async () => {
      const account = await this.env.DB.prepare(
        "SELECT 1 FROM accounts WHERE id = ? AND active = 1",
      )
        .bind(this.accountId)
        .first();
      if (account && !this.erasing) return work();
    })();
    this.pending.add(pending);
    try {
      return await pending;
    } finally {
      this.pending.delete(pending);
    }
  }

  async eraseAccount() {
    this.erasing = true;
    await Promise.allSettled(this.pending);
    for (const socket of this.ctx.getWebSockets())
      if (socket.readyState === WebSocket.OPEN)
        socket.close(1008, "Session ended");
    await this.ctx.storage.deleteAll();
  }

  protected openSource<S extends Source.Spec>(
    definition: (db: D1Database, accountId: string) => Server.Definition<S>,
  ) {
    return this.ctx.blockConcurrencyWhile(() => {
      if (!this.accountId) throw new Error("Replica requires an account name");
      const storage = alchemyStorage({
        storage: { namespace: replicaFormats[this.kind].namespace },
      }).pipe(
        Layer.provide(
          Layer.succeed(DurableObjectState, fromDurableObjectState(this.ctx)),
        ),
      );
      return Effect.runPromise(
        Cloudflare.make(definition(this.env.DB, this.accountId), this.ctx, {
          storage,
        }).pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe())),
      );
    });
  }

  async fetch(request: CloudflareRequest): Promise<CloudflareResponse> {
    const response = await this.withActiveAccount(async () => {
      const source = await this.source;
      return Effect.runPromise(
        source
          .fetch(request as unknown as Request)
          .pipe(
            Effect.catchTag("ProtocolError", (error) =>
              Effect.succeed(Cloudflare.errorResponse(error)),
            ),
          ),
      );
    });
    return (response ??
      new Response(null, { status: 403 })) as unknown as CloudflareResponse;
  }

  async webSocketMessage(
    socket: CloudflareWebSocket,
    message: string | ArrayBuffer,
  ) {
    if (this.retired) {
      socket.close(1012, "Replica rebuilt; reconnect for a snapshot");
      return;
    }
    await this.withActiveAccount(async () => {
      const source = await this.source;
      await Effect.runPromise(
        source.webSocketMessage(socket as unknown as WebSocket, message),
      );
    });
  }

  async webSocketClose(socket: CloudflareWebSocket) {
    await this.withActiveAccount(async () => {
      const source = await this.source;
      await Effect.runPromise(
        source.webSocketClose(socket as unknown as WebSocket),
      );
    });
  }

  async webSocketError(socket: CloudflareWebSocket) {
    await this.withActiveAccount(async () => {
      const source = await this.source;
      await Effect.runPromise(
        source.webSocketError(socket as unknown as WebSocket),
      );
    });
  }
}
