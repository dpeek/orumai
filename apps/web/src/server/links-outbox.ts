import type { D1Database } from "@cloudflare/workers-types";
import { normalizeLinkUrl, type Link } from "@orumai/core/links";
import { Context } from "effect";
import type { LinkChange, LinksSnapshot } from "../links-sync-contract.ts";
import { itemCursorCondition } from "./item-sync.ts";

export const notifySavedLinks = Context.Reference<(accountId: string) => void>(
  "NotifySavedLinks",
  { defaultValue: () => () => {} },
);

type LinkRow = typeof Link.Type;
type SequenceRow = { sequence: number };
export type LinkVersions = SequenceRow & { itemVersion: number };

// Read both cursors in the same D1 transaction as the collection or write.
// Unlike the old outbox sequence, the item cursor is local to this account
// and must be reachable through the item feed, even with legacy keys.
const latestVersions = `
  SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'link_changes'), 0) AS sequence,
    COALESCE((SELECT version FROM item_changes WHERE account_id = ? AND ${itemCursorCondition}
      ORDER BY version DESC LIMIT 1), 0) AS itemVersion
`;

export const readLinksWithVersions = async (
  db: D1Database,
  accountId: string,
): Promise<LinksSnapshot & LinkVersions> => {
  const [watermark, links] = await db.batch<LinkVersions | LinkRow>([
    db.prepare(latestVersions).bind(accountId),
    db
      .prepare(
        `
      SELECT id, url, saved_at AS savedAt FROM links
      WHERE owner_id = ? ORDER BY saved_at DESC, id DESC
    `,
      )
      .bind(accountId),
  ]);
  return {
    ...(watermark!.results[0]! as LinkVersions),
    links: (links!.results as LinkRow[]).map((link) => ({
      ...link,
      url: normalizeLinkUrl(link.url),
    })),
  };
};

export const readLinksSnapshot = async (
  db: D1Database,
  accountId: string,
): Promise<LinksSnapshot> => {
  const { links, sequence } = await readLinksWithVersions(db, accountId);
  return { links, sequence };
};

export const recordLinkInsert = async (
  db: D1Database,
  accountId: string,
  link: LinkRow,
) => {
  const [, , watermark] = await db.batch<LinkVersions>([
    db
      .prepare(
        "INSERT INTO links (id, owner_id, url, saved_at) VALUES (?, ?, ?, ?)",
      )
      .bind(link.id, accountId, link.url, link.savedAt),
    db
      .prepare(
        `
      INSERT INTO link_changes (owner_id, link_id, url, saved_at) VALUES (?, ?, ?, ?)
    `,
      )
      .bind(accountId, link.id, link.url, link.savedAt),
    db.prepare(latestVersions).bind(accountId),
  ]);
  return watermark!.results[0]!;
};

export const recordLinkDelete = async (
  db: D1Database,
  accountId: string,
  id: string,
) => {
  const [change, , watermark] = await db.batch<SequenceRow | LinkVersions>([
    db
      .prepare(
        `
      INSERT INTO link_changes (owner_id, link_id)
      SELECT owner_id, id FROM links WHERE owner_id = ? AND id = ?
      RETURNING sequence
    `,
      )
      .bind(accountId, id),
    db
      .prepare("DELETE FROM links WHERE owner_id = ? AND id = ?")
      .bind(accountId, id),
    db.prepare(latestVersions).bind(accountId),
  ]);
  return {
    removed: change!.results.length > 0,
    ...(watermark!.results[0]! as LinkVersions),
  };
};

export const readLinkChanges = async (
  db: D1Database,
  accountId: string,
  sequence: number,
): Promise<readonly LinkChange[]> => {
  const { results } = await db
    .prepare(
      `
    SELECT sequence, link_id AS id, url, saved_at AS savedAt FROM link_changes
    WHERE owner_id = ? AND sequence > ? ORDER BY sequence LIMIT 100
  `,
    )
    .bind(accountId, sequence)
    .all<
      SequenceRow & { id: string } & (
          { url: string; savedAt: number } | { url: null; savedAt: null }
        )
    >();
  return results.map(({ sequence, id, url, savedAt }) =>
    url === null
      ? { _tag: "Remove", sequence, id }
      : { _tag: "Upsert", sequence, link: { id, url, savedAt } },
  );
};

export const acknowledgeLinkChanges = (
  db: D1Database,
  accountId: string,
  sequence: number,
) =>
  db
    .prepare("DELETE FROM link_changes WHERE owner_id = ? AND sequence <= ?")
    .bind(accountId, sequence)
    .run();
