import type { D1Database } from "@cloudflare/workers-types";
import { Link } from "@orumai/core/links";
import { Schema } from "effect";
import { filesFromItems } from "../item-files.ts";
import { projectsFromItems } from "../item-projects.ts";
import { type IndexedItem, ItemPage } from "../item-sync-contract.ts";
import { itemTagCatalogComplete } from "../item-tag-catalog.ts";
import { tasksFromItems } from "../item-tasks.ts";
import { probeItemScope, readProbeItemPage } from "./item-sync.ts";

const failed = {
  items: false,
  projects: false,
  tasks: false,
  files: false,
  links: false,
  tags: false,
  contacts: false,
};
const validPage = Schema.is(ItemPage);
const validUrl = Schema.is(Link.fields.url);

// Exercise a cold read of the same D1 feed and projections as the browser.
// Never log or return owner data, including validation errors.
export const probeItemFeed = async (
  db: D1Database,
  account: string,
  workspaceId?: string,
) => {
  try {
    const scope = await probeItemScope(db, account, workspaceId);
    if (!scope) return failed;
    const items = new Map<string, IndexedItem>();
    let after = 0;
    while (true) {
      const page = await readProbeItemPage(db, account, scope, after);
      if (typeof page === "string" || !validPage(page)) return failed;
      if (
        page.changes.length
          ? page.version <= after
          : page.more || page.version !== after
      )
        return failed;
      for (const change of page.changes) {
        // The current format sends tags only as items.
        if (change.kind === "tag") return failed;
        if (change.kind !== "item") continue;
        if (!change.value) items.delete(change.id);
        else if (change.value.id !== change.id) return failed;
        else items.set(change.id, change.value);
      }
      after = page.version;
      if (page.more) continue;
      const index = { ...page, items: [...items.values()], relations: [] };
      const contacts = index.items.filter(({ kind }) => kind === "contact");
      const { results: directory } = await db
        .prepare(
          `SELECT s.id, s.title, i.updated_at AS updatedAt
           FROM workspace_contact_sources s LEFT JOIN workspace_items i
             ON i.workspace_id = s.workspace_id AND i.id = s.id AND i.kind = 'contact'
               AND i.title = s.title AND i.revision = s.revision
           WHERE s.workspace_id = ? AND s.account_id = ?`,
        )
        .bind(scope.workspaceId, account)
        .all<{ id: string; title: string; updatedAt: number | null }>();
      return {
        items: true,
        projects: projectsFromItems(index) !== null,
        tasks: tasksFromItems(index) !== null,
        files: filesFromItems(index) !== null,
        links:
          page.linksComplete === true &&
          index.items.every(
            ({ kind, title, savedAt }) =>
              kind !== "link" ||
              (validUrl(title) &&
                savedAt !== undefined &&
                Number.isFinite(new Date(savedAt).getTime())),
          ),
        tags: itemTagCatalogComplete(index),
        contacts:
          contacts.length === directory.length &&
          directory.every(({ id, title, updatedAt }) => {
            const item = items.get(id);
            return (
              item?.kind === "contact" &&
              item.title === title &&
              item.updatedAt === updatedAt &&
              item.tagIds.length === 0
            );
          }),
      };
    }
  } catch {
    return failed;
  }
};
