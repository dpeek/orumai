import { Action, Source } from "@yielded/sync";
import { Schema } from "effect";
import { FileIndex, StoredFile, filesApi } from "./files-contract.ts";
import { ItemId, Tag, tagNameKey } from "./items-contract.ts";
import { compareBinary, diffById, mergeById } from "./replica-records.ts";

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
  schemaVersion: 2,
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

export const fileIndexChange = (
  before: Index,
  after: Index,
): FileIndexChange => {
  const files = diffById(before.files, after.files, fileEquals);
  const tags = diffById(before.tags, after.tags, tagEquals);
  return {
    version: after.version,
    files: files.changed,
    removedFiles: files.removed,
    tags: tags.changed,
    removedTags: tags.removed,
  };
};

export const applyFileIndexChange = (
  index: Index,
  change: FileIndexChange,
): Index =>
  change.version <= index.version
    ? index
    : {
        version: change.version,
        files: mergeById(index.files, change.files, change.removedFiles).sort(
          (a, b) => b.createdAt - a.createdAt || compareBinary(b.id, a.id),
        ),
        tags: mergeById(index.tags, change.tags, change.removedTags).sort(
          (a, b) => compareBinary(tagNameKey(a.name), tagNameKey(b.name)),
        ),
      };
