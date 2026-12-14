import { Schema } from "effect";
import type { ItemIndex } from "./item-sync-contract.ts";
import { Tag, tagNameKey } from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";

type Catalog = { tags: readonly Tag[]; complete: boolean };
const catalogs = new WeakMap<ItemIndex, Catalog>();
const validTag = Schema.is(Tag);

export const compareTags = (a: Tag, b: Tag) =>
  compareBinary(tagNameKey(a.name), tagNameKey(b.name));

// A snapshot is immutable. Derive the entire catalog once, independently of
// Search's result limit and without retaining it beyond the snapshot's life.
const catalogFor = (index: ItemIndex): Catalog => {
  const cached = catalogs.get(index);
  if (cached) return cached;
  const tags: Tag[] = [];
  const ids = new Set<string>();
  let complete = index.tagsComplete !== false;
  for (const { kind, id, title } of index.items) {
    if (kind !== "tag") continue;
    const tag = { id, name: title };
    if (!validTag(tag) || ids.has(id)) {
      complete = false;
      continue;
    }
    tags.push(tag);
    ids.add(id);
  }
  tags.sort(compareTags);
  // Dangling assignments indicate a partial catalog. Saved queries can
  // legitimately refer to a tag that has since been deleted.
  const catalog = {
    tags,
    complete:
      complete &&
      index.items.every(({ tagIds }) => tagIds.every((id) => ids.has(id))),
  };
  catalogs.set(index, catalog);
  return catalog;
};

export const itemTagCatalog = (index: ItemIndex): readonly Tag[] =>
  catalogFor(index).tags;

export const itemTagCatalogComplete = (index: ItemIndex): boolean =>
  catalogFor(index).complete;
