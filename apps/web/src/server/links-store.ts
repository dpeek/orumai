import type { D1Database } from "@cloudflare/workers-types";
import { normalizeLinkUrl, type Link } from "@orumai/core/links";
import { itemCursorStatement } from "./item-cursor.ts";

type LinkRow = typeof Link.Type;
type ItemVersion = { itemVersion: number };

export const readLinks = async (db: D1Database, accountId: string) => {
  const [watermark, links] = await db.batch<ItemVersion | LinkRow>([
    itemCursorStatement(db, accountId),
    db
      .prepare(
        `SELECT id, url, saved_at AS savedAt FROM links
         WHERE owner_id = ? ORDER BY saved_at DESC, id DESC`,
      )
      .bind(accountId),
  ]);
  return {
    ...(watermark!.results[0]! as ItemVersion),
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
  const [, watermark] = await db.batch<ItemVersion>([
    db
      .prepare(
        "INSERT INTO links (id, owner_id, url, saved_at) VALUES (?, ?, ?, ?)",
      )
      .bind(link.id, accountId, link.url, link.savedAt),
    itemCursorStatement(db, accountId),
  ]);
  return watermark!.results[0]!;
};

export const recordLinkDelete = async (
  db: D1Database,
  accountId: string,
  id: string,
) => {
  const [change, watermark] = await db.batch<ItemVersion>([
    db
      .prepare("DELETE FROM links WHERE owner_id = ? AND id = ?")
      .bind(accountId, id),
    itemCursorStatement(db, accountId),
  ]);
  return {
    removed: change!.meta.changes > 0,
    ...watermark!.results[0]!,
  };
};
