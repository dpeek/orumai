import { workspaceContentAccess } from "./workspace-access.ts";
import type { D1Database } from "@cloudflare/workers-types";
import { normalizeLinkUrl, type Link } from "@orumai/core/links";
import {
  contentCreationGuard,
  contentWriteGuard,
  resolveContentScope,
  type ContentScope,
  type ResolvedContentScope,
} from "./content-scope.ts";
import {
  itemCursorStatement,
  workspaceItemCursorStatement,
} from "./item-cursor.ts";

type LinkRow = typeof Link.Type;
type ItemVersion = { itemVersion: number };

const cursor = (db: D1Database, scope: ResolvedContentScope) =>
  scope.column === "account_id"
    ? itemCursorStatement(db, scope.id)
    : workspaceItemCursorStatement(db, scope.workspaceId, {
        sql: workspaceContentAccess("?1", "?2"),
        bindings: [scope.accountId],
      });

const linksStatement = (
  db: D1Database,
  scope: ResolvedContentScope,
  limit: number,
  offset: number,
) =>
  db
    .prepare(
      `SELECT id, url, saved_at AS savedAt FROM workspace_links
       WHERE workspace_id = ?1 AND ${workspaceContentAccess("?1", "?2")}
       ORDER BY saved_at DESC, id DESC LIMIT ?3 OFFSET ?4`,
    )
    .bind(scope.workspaceId, scope.accountId, limit, offset);

const decodeLink = (link: LinkRow) => ({
  ...link,
  url: normalizeLinkUrl(link.url),
});

export const listLinksPage = async (
  db: D1Database,
  collection: ContentScope,
  limit: number,
  offset: number,
) => {
  const scope = await resolveContentScope(db, collection);
  return (
    await linksStatement(db, scope, limit, offset).all<LinkRow>()
  ).results.map(decodeLink);
};

export const readLinks = async (db: D1Database, collection: ContentScope) => {
  const scope = await resolveContentScope(db, collection);
  const [watermark, links] = await db.batch<ItemVersion | LinkRow>([
    cursor(db, scope),
    linksStatement(db, scope, -1, 0),
  ]);
  return {
    ...(watermark!.results[0]! as ItemVersion),
    links: (links!.results as LinkRow[]).map(decodeLink),
  };
};

export const recordLinkInsert = async (
  db: D1Database,
  collection: ContentScope,
  link: LinkRow,
  retry = false,
) => {
  const scope = await resolveContentScope(db, collection);
  const owner = scope.prefix ? "workspace_id" : "owner_id";
  const guard = contentCreationGuard(scope);
  const [change, watermark, saved] = await db.batch<ItemVersion | LinkRow>([
    db
      .prepare(
        `INSERT INTO ${scope.prefix}links (${owner}, id, url, saved_at)
         SELECT ?1, ?2, ?3, ?4 WHERE ${contentWriteGuard(scope, "?5")} AND ${guard.sql}
         ${retry ? "ON CONFLICT DO NOTHING" : ""}`,
      )
      .bind(
        scope.id,
        link.id,
        link.url,
        link.savedAt,
        scope.accountId,
        ...guard.bindings,
      ),
    cursor(db, scope),
    ...(retry
      ? [
          db
            .prepare(
              `SELECT id, url, saved_at AS savedAt FROM workspace_links
       WHERE workspace_id = ?1 AND id = ?2 AND url = ?3 AND ${workspaceContentAccess("?1", "?4")} AND ${guard.sql}`,
            )
            .bind(
              scope.workspaceId,
              link.id,
              link.url,
              scope.accountId,
              ...guard.bindings,
            ),
        ]
      : []),
  ]);
  const row = saved?.results[0] as LinkRow | undefined;
  if (retry ? !row : !change!.meta.changes)
    throw new Error("Workspace unavailable");
  return {
    ...(watermark!.results[0]! as ItemVersion),
    ...(row
      ? { saved: decodeLink(row), changed: Boolean(change!.meta.changes) }
      : {}),
  };
};

export const recordLinkDelete = async (
  db: D1Database,
  collection: ContentScope,
  id: string,
) => {
  const scope = await resolveContentScope(db, collection);
  const owner = scope.prefix ? "workspace_id" : "owner_id";
  const [change, watermark] = await db.batch<ItemVersion>([
    db
      .prepare(
        `DELETE FROM ${scope.prefix}links WHERE ${owner} = ?1 AND id = ?2
         AND ${contentWriteGuard(scope, "?3")}`,
      )
      .bind(scope.id, id, scope.accountId),
    cursor(db, scope),
  ]);
  return {
    removed: change!.meta.changes > 0,
    ...watermark!.results[0]!,
  };
};
