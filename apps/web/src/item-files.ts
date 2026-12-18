import { Schema } from "effect";
import { FileIndex, StoredFile } from "./files-contract.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { compareBinary } from "./replica-records.ts";

type Index = typeof FileIndex.Type;
const projections = new WeakMap<
  ItemIndex,
  {
    list: Pick<Index, "files" | "tags">;
    complete: Index | null;
  }
>();
const validVersion = Schema.is(FileIndex.fields.version);
const validFile = Schema.is(StoredFile);

// Files writes and body caches use the file_changes version, independently
// of the cursor shared by all kinds. A partial list could imply a deletion.
const project = (index: ItemIndex) => {
  const cached = projections.get(index);
  if (cached) return cached;
  const version = index.filesVersion;
  let complete = itemTagCatalogComplete(index);
  const files: StoredFile[] = [];
  const counts = new Map<string, number>();
  for (const { kind, id } of index.items)
    if (kind === "file") counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const { kind, id, title, updatedAt, tagIds, file } of index.items) {
    if (kind !== "file") continue;
    if (!file || counts.get(id) !== 1) {
      complete = false;
      continue;
    }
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
    ) {
      complete = false;
      continue;
    }
    files.push(row);
  }
  files.sort((a, b) => b.createdAt - a.createdAt || compareBinary(b.id, a.id));
  const list = { files, tags: itemTagCatalog(index) };
  const result = {
    list,
    complete: complete && validVersion(version) ? { version, ...list } : null,
  };
  projections.set(index, result);
  return result;
};

export const filesFromItems = (index: ItemIndex | null): Index | null =>
  index && project(index).complete;

// Read-only rows can use valid metadata from an incomplete snapshot.
export const fileRowsFromItems = (index: ItemIndex | null) =>
  index && project(index).list;
