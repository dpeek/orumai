import type { D1Database } from "@cloudflare/workers-types";
import { Link } from "@orumai/core/links";
import { Schema } from "effect";
import { contactsFromItems } from "../item-contacts.ts";
import { filesFromItems } from "../item-files.ts";
import { projectsFromItems } from "../item-projects.ts";
import { type IndexedItem, ItemPage } from "../item-sync-contract.ts";
import { itemTagCatalogComplete } from "../item-tag-catalog.ts";
import { tasksFromItems } from "../item-tasks.ts";
import { probeItemScope, readProbeItemPage } from "./item-sync.ts";
import { listPeople } from "./people-store.ts";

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
      const directory =
        scope.initialAccount === null ? [] : await listPeople(db, account);
      const contacts = contactsFromItems(index);
      const people = new Map(contacts?.map((person) => [person.id, person]));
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
          scope.initialAccount === null
            ? index.items.every(({ kind }) => kind !== "contact")
            : contacts !== null &&
              people.size === directory.length &&
              directory.every((person) => {
                const projected = people.get(person.id);
                return (
                  projected?.revision === person.revision &&
                  projected.name === person.name &&
                  projected.kind === person.kind &&
                  projected.avatarStyle === person.avatarStyle &&
                  projected.iconDomain === person.iconDomain &&
                  projected.photo === (person.photo ? person.revision : null) &&
                  JSON.stringify(projected.addresses) ===
                    JSON.stringify(person.addresses) &&
                  JSON.stringify(projected.domains) ===
                    JSON.stringify(person.domains)
                );
              }),
      };
    }
  } catch {
    return failed;
  }
};
