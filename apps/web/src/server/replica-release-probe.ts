import type { D1Database } from "@cloudflare/workers-types";
import { Link } from "@orumai/core/links";
import { Schema } from "effect";
import { filesFromItems } from "../item-files.ts";
import { projectsFromItems } from "../item-projects.ts";
import {
  type IndexedItem,
  ItemPage,
  itemsFormat,
} from "../item-sync-contract.ts";
import { itemTagCatalogComplete } from "../item-tag-catalog.ts";
import { tasksFromItems } from "../item-tasks.ts";
import { readItemPage } from "./item-sync.ts";

const failed = {
  items: false,
  projects: false,
  tasks: false,
  files: false,
  links: false,
  tags: false,
};
const validPage = Schema.is(ItemPage);
const validUrl = Schema.is(Link.fields.url);

// Exercise a cold read of the same D1 feed and projections as the browser.
// Never log or return owner data, including validation errors.
export const probeItemFeed = async (db: D1Database, account: string) => {
  try {
    const owner = await db
      .prepare("SELECT 1 FROM accounts WHERE id = ? AND active = 1")
      .bind(account)
      .first();
    if (!owner) return failed;
    const items = new Map<string, IndexedItem>();
    let after = 0;
    while (true) {
      const page = await readItemPage(db, account, after, itemsFormat);
      if (!validPage(page)) return failed;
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
      };
    }
  } catch {
    return failed;
  }
};
