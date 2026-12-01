import type { D1Database } from "@cloudflare/workers-types";
import { normalizeLinkUrl, type Link } from "@orumai/core/links";
import { Context } from "effect";
import type { LinkChange, LinksSnapshot } from "../links-sync-contract.ts";

export const notifySavedLinks = Context.Reference<(accountId: string) => void>(
  "NotifySavedLinks",
  { defaultValue: () => () => {} },
);

type LinkRow = typeof Link.Type;
type SequenceRow = { sequence: number };
const latestSequence = `
  SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'link_changes'), 0)
    AS sequence
`;

export const readLinksSnapshot = async (
  db: D1Database,
  accountId: string,
): Promise<LinksSnapshot> => {
  // The D1 batch observes both the collection and its watermark in one transaction.
  const [watermark, links] = await db.batch<SequenceRow | LinkRow>([
    db.prepare(latestSequence),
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
    sequence: (watermark!.results[0]! as SequenceRow).sequence,
    links: (links!.results as LinkRow[]).map((link) => ({
      ...link,
      url: normalizeLinkUrl(link.url),
    })),
  };
};

export const recordLinkInsert = async (
  db: D1Database,
  accountId: string,
  link: LinkRow,
) => {
  const [, change] = await db.batch<SequenceRow>([
    db
      .prepare(
        "INSERT INTO links (id, owner_id, url, saved_at) VALUES (?, ?, ?, ?)",
      )
      .bind(link.id, accountId, link.url, link.savedAt),
    db
      .prepare(
        `
      INSERT INTO link_changes (owner_id, link_id, url, saved_at) VALUES (?, ?, ?, ?)
      RETURNING sequence
    `,
      )
      .bind(accountId, link.id, link.url, link.savedAt),
  ]);
  return change!.results[0]!.sequence;
};

export const recordLinkDelete = async (
  db: D1Database,
  accountId: string,
  id: string,
) => {
  const [change, , watermark] = await db.batch<SequenceRow>([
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
    db.prepare(latestSequence),
  ]);
  return {
    removed: change!.results.length > 0,
    sequence: watermark!.results[0]!.sequence,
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
