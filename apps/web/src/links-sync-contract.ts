import { Link, LinkList, linksPath } from "@orumai/core/links";
import { Action, Source } from "@yielded/sync";
import { Schema } from "effect";

export const linksAccountHeader = "x-orumai-links-account";
export const linksSequenceHeader = "x-orumai-links-sequence";
export const linksSyncPath = `${linksPath}/sync`;
export const linksSubscriptionPath = (accountId: string) =>
  `${linksSyncPath}/${encodeURIComponent(accountId)}`;

export const LinksSnapshot = Schema.Struct({
  sequence: Schema.Int,
  links: LinkList,
});
export type LinksSnapshot = typeof LinksSnapshot.Type;

export const LinkChange = Schema.TaggedUnion({
  Upsert: { sequence: Schema.Int, link: Link },
  Remove: { sequence: Schema.Int, id: Schema.String },
});
export type LinkChange = typeof LinkChange.Type;

export const SavedLinksSource = Source.make({
  kind: "saved-links",
  path: linksSyncPath,
  schemaVersion: 1,
  snapshot: LinksSnapshot,
  event: LinkChange,
  actions: [
    Action.make("project", {
      payload: Schema.Array(LinkChange),
      success: Schema.Int,
      error: Schema.Never,
    }),
  ],
});

export const orderSavedLinks = (links: Iterable<typeof Link.Type>) =>
  [...links].sort((a, b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id));

export const applyLinkChanges = (
  snapshot: LinksSnapshot,
  changes: readonly LinkChange[],
): LinksSnapshot => {
  const records = new Map(snapshot.links.map((link) => [link.id, link]));
  let sequence = snapshot.sequence;
  for (const change of changes) {
    if (change.sequence <= sequence) continue;
    if (change._tag === "Upsert") records.set(change.link.id, change.link);
    else records.delete(change.id);
    sequence = change.sequence;
  }
  if (sequence === snapshot.sequence) return snapshot;
  return { sequence, links: orderSavedLinks(records.values()) };
};
