import { removeCachedDocuments } from "./file-document-cache.ts";
import {
  cacheImagePreview,
  reconcileCachedImagePreviews,
  type ImagePreview,
} from "./file-image-preview-cache.ts";
import { removedAuthoredFiles, type FileIndex } from "./files-contract.ts";
import { itemCache } from "./item-cache.ts";
import { filesFromItems } from "./item-files.ts";

export const cacheConfirmedImagePreview = async (
  accountId: string,
  file: ImagePreview,
  body: Blob,
  version: number,
  generation: string,
  isCurrent: () => boolean,
) => {
  if (!isCurrent()) return;
  const cached = await itemCache.read(accountId).catch(() => null);
  const latest = filesFromItems(cached);
  if (!isCurrent() || (cached && !latest)) return;
  // A local upload or rename can open before its index update. Only a
  // newer Files version can supersede the preview's confirmed metadata.
  if (latest && latest.version > version) {
    if (
      !latest.files.some(
        (entry) =>
          entry.id === file.id &&
          entry.revision === file.revision &&
          !entry.authored &&
          entry.previewType === file.previewType &&
          entry.size === file.size,
      )
    )
      return;
    version = latest.version;
  }
  await cacheImagePreview(
    accountId,
    file,
    body,
    version,
    generation,
    isCurrent,
  );
};

export const reconcileFileCaches = async (
  accountId: string,
  before: typeof FileIndex.Type | null,
  after: typeof FileIndex.Type,
  isCurrent: () => boolean,
): Promise<void> => {
  if (!isCurrent() || (before && before.version >= after.version)) return;
  await Promise.allSettled([
    reconcileCachedImagePreviews(accountId, after, isCurrent),
    removeCachedDocuments(
      accountId,
      before ? removedAuthoredFiles(before, after) : [],
      after.version,
      isCurrent,
    ),
  ]);
};
