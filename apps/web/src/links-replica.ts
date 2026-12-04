import { Client } from "@yielded/sync/client";
import { Effect } from "effect";
import { cacheConfirmedLinks, readCachedLinks } from "./links-cache.ts";
import { readLinks } from "./links-client.ts";
import { SavedLinksSource, applyLinkChanges } from "./links-sync-contract.ts";
import { replicaStream } from "./replica-stream.ts";

const definition = Client.definition(SavedLinksSource, {
  applyEvent: (snapshot, event) => applyLinkChanges(snapshot, [event]),
});

// Each tab owns an independent read-only connection. IndexedDB shares
// confirmed collections without an exclusive coordinator or journal.
export const makeLinksReplicaClient = Client.make(definition, {
  persistence: { mode: "volatile" },
  snapshotRecovery: "on-gap",
});

export const linksReplica = (accountId: string) =>
  replicaStream(accountId, {
    source: SavedLinksSource,
    client: makeLinksReplicaClient,
    readCached: readCachedLinks,
    cacheConfirmed: cacheConfirmedLinks,
    readCurrent: (id) => readLinks(id).pipe(Effect.timeout("5 seconds")),
    authoritativeUpdate: (snapshot) => ({ kind: "snapshot", snapshot }),
    versionOf: (snapshot) => snapshot.sequence,
  });
