import { Schema } from "effect";
import { FileIndex, StoredFile } from "./files-contract.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { compareBinary } from "./replica-records.ts";

type Index = typeof FileIndex.Type;
const projections = new WeakMap<ItemIndex, Index | null>();
const validVersion = Schema.is(FileIndex.fields.version);
const validFile = Schema.is(StoredFile);

// Files writes and body caches use the file_changes version, independently
// of the cursor shared by all kinds. A partial list could imply a deletion.
const project = (index: ItemIndex): Index | null => {
  const version = index.filesVersion;
  if (!validVersion(version) || !itemTagCatalogComplete(index)) return null;
  const files: StoredFile[] = [];
  const ids = new Set<string>();
  for (const { kind, id, title, updatedAt, tagIds, file } of index.items) {
    if (kind !== "file") continue;
    if (!file || ids.has(id)) return null;
    const row = {
      id,
      name: title,
      updatedAt,
      tagIds,
      revision: file.revision,
      createdAt: file.createdAt,
      mediaType: file.mediaType,
      size: file.size,
      previewType: file.previewType,
      authored: file.authored,
    };
    if (
      !validFile(row) ||
      !Number.isFinite(row.createdAt) ||
      !Number.isFinite(row.updatedAt)
    )
      return null;
    ids.add(id);
    files.push(row);
  }
  files.sort((a, b) => b.createdAt - a.createdAt || compareBinary(b.id, a.id));
  return { version, files, tags: itemTagCatalog(index) };
};

export const filesFromItems = (index: ItemIndex | null): Index | null => {
  if (!index) return null;
  const cached = projections.get(index);
  if (cached !== undefined) return cached;
  const result = project(index);
  projections.set(index, result);
  return result;
};
