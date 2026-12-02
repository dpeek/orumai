import { Action, Source } from "@yielded/sync";
import { Schema } from "effect";
import { FileIndex, StoredFile, filesApi } from "./files-contract.ts";
import { ItemId, Tag, tagNameKey } from "./items-contract.ts";

export const filesSyncPath = `${filesApi}/sync`;
export const filesAccountHeader = "x-orumai-files-account";
type Index = typeof FileIndex.Type;

const FileIndexChange = Schema.Struct({
  version: FileIndex.fields.version,
  files: Schema.Array(StoredFile),
  removedFiles: Schema.Array(ItemId),
  tags: Schema.Array(Tag),
  removedTags: Schema.Array(ItemId),
});
type FileIndexChange = typeof FileIndexChange.Type;

export const FilesIndexSource = Source.make({
  kind: "files-index",
  path: filesSyncPath,
  schemaVersion: 1,
  snapshot: FileIndex,
  event: FileIndexChange,
  actions: [
    Action.make("project", {
      payload: FileIndex.fields.version,
      success: FileIndex.fields.version,
      error: Schema.Never,
    }),
  ],
});

const fileEquals = Schema.toEquivalence(StoredFile);
const tagEquals = Schema.toEquivalence(Tag);

const diff = <A extends { readonly id: string }>(
  previous: readonly A[],
  next: readonly A[],
  equals: (a: A, b: A) => boolean,
) => {
  const current = new Map(previous.map((item) => [item.id, item]));
  const changed = next.filter((item) => {
    const before = current.get(item.id);
    current.delete(item.id);
    return before === undefined || !equals(before, item);
  });
  return { changed, removed: [...current.keys()] };
};

export const fileIndexChange = (
  before: Index,
  after: Index,
): FileIndexChange => {
  const files = diff(before.files, after.files, fileEquals);
  const tags = diff(before.tags, after.tags, tagEquals);
  return {
    version: after.version,
    files: files.changed,
    removedFiles: files.removed,
    tags: tags.changed,
    removedTags: tags.removed,
  };
};

const merge = <A extends { readonly id: string }>(
  previous: readonly A[],
  changed: readonly A[],
  removed: readonly string[],
) => {
  const records = new Map(previous.map((item) => [item.id, item]));
  for (const id of removed) records.delete(id);
  for (const item of changed) records.set(item.id, item);
  return [...records.values()];
};

const compare = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

export const applyFileIndexChange = (
  index: Index,
  change: FileIndexChange,
): Index =>
  change.version <= index.version
    ? index
    : {
        version: change.version,
        files: merge(index.files, change.files, change.removedFiles).sort(
          (a, b) => b.createdAt - a.createdAt || compare(b.id, a.id),
        ),
        tags: merge(index.tags, change.tags, change.removedTags).sort((a, b) =>
          compare(tagNameKey(a.name), tagNameKey(b.name)),
        ),
      };
