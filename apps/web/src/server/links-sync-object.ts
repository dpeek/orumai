import type { D1Database } from "@cloudflare/workers-types";
import { ProtocolError } from "@yielded/sync";
import { Cloudflare } from "@yielded/sync-platform-cloudflare";
import { Server } from "@yielded/sync/server";
import { Effect } from "effect";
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
import {
  AccountSyncObject,
  AccountSyncPrincipal,
  authorizeAccountSync,
} from "./account-sync-object.ts";

const unavailable = () =>
  ProtocolError.make({
    reason: "Unavailable",
    message: "Saved links unavailable",
  });
const definition = (db: D1Database, accountId: string) =>
  Server.make(SavedLinksSource, {
    principal: AccountSyncPrincipal,
    state: LinksSnapshot,
    initialize: Effect.tryPromise({
      try: () => readLinksSnapshot(db, accountId),
      catch: unavailable,
    }),
    snapshot: (state) => state,
    authorize: authorizeAccountSync(db, accountId, "Saved links"),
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

export class SavedLinks extends AccountSyncObject {
  protected readonly kind = "links";
  protected openCurrentSource() {
    return this.openSource(definition);
  }

  private delivery: Promise<void> = Promise.resolve();
  private watermark?: {
    sequence: number;
    generation: string;
  };

  project() {
    // Keep D1 reads and acknowledgements ordered across overlapping Worker requests.
    const delivery = this.delivery.then(() =>
      this.withActiveAccount(() => this.deliver()),
    );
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
                principal: AccountSyncPrincipal.cases.Projection.make({
                  accountId,
                }),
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
