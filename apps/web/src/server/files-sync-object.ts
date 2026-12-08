import type { D1Database } from "@cloudflare/workers-types";
import { ProtocolError } from "@yielded/sync";
import { Server } from "@yielded/sync/server";
import { Effect } from "effect";
import { FileIndex } from "../files-contract.ts";
import { FilesIndexSource, fileIndexChange } from "../files-sync-contract.ts";
import {
  AccountSyncObject,
  AccountSyncPrincipal,
  authorizeAccountSync,
} from "./account-sync-object.ts";
import { fileIndex, fileVersion } from "./files-store.ts";
import { versionedReplicaDelivery } from "./versioned-replica-delivery.ts";

const unavailable = () =>
  ProtocolError.make({
    reason: "Unavailable",
    message: "Files index unavailable",
  });

const definition = (db: D1Database, accountId: string) => {
  const read = Effect.tryPromise({
    try: () => fileIndex(db, accountId),
    catch: unavailable,
  });
  return Server.make(FilesIndexSource, {
    principal: AccountSyncPrincipal,
    state: FileIndex,
    initialize: read,
    snapshot: (state) => state,
    authorize: authorizeAccountSync(db, accountId, "Files index"),
    actions: {
      project: ({ state, payload }) =>
        Effect.gen(function* () {
          if (payload <= state.version)
            return Server.commit({ state, events: [], result: state.version });
          const next = yield* read;
          if (next.version < payload) return yield* unavailable();
          return Server.commit({
            state: next,
            events: [fileIndexChange(state, next)],
            result: next.version,
          });
        }),
    },
  });
};

export class FilesIndexReplica extends AccountSyncObject {
  // The version is a D1 watermark, so an existing snapshot at that same
  // version cannot supply the new metadata. Initialize this format from D1.
  protected readonly source = this.openSource("files-index-v2", definition);
  private readonly deliverVersion = versionedReplicaDelivery({
    contract: FilesIndexSource,
    source: this.source,
    accountId: this.accountId!,
    actorId: "files-index-projection",
    readVersion: () => fileVersion(this.env.DB, this.accountId!),
    execute: (client, command) =>
      client.execute(FilesIndexSource.actions.project, command),
    acknowledge: (version) =>
      this.env.DB.prepare(
        `
        UPDATE file_changes SET projected_version = ?2
        WHERE account_id = ?1 AND projected_version < ?2 AND version >= ?2
      `,
      )
        .bind(this.accountId!, version)
        .run(),
    unavailable,
  });

  project() {
    return this.withActiveAccount(this.deliverVersion);
  }
}
