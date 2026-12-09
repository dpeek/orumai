import { clearCalendarCache } from "./calendar-cache.ts";
import { Effect } from "effect";
import { clearCachedDocuments } from "./file-document-cache.ts";
import { clearCachedImagePreviews } from "./file-image-preview-cache.ts";
import { filesIndexCache } from "./files-index-cache.ts";
import { clearCachedLinks } from "./links-cache.ts";
import { tasksCache } from "./tasks-cache.ts";

export const clearReplicaCaches = (keep?: string) =>
  Effect.promise(() =>
    Promise.allSettled([
      clearCalendarCache(keep),
      clearCachedLinks(keep),
      filesIndexCache.clear(keep),
      tasksCache.clear(keep),
      clearCachedDocuments(keep),
      clearCachedImagePreviews(keep),
    ]),
  ).pipe(Effect.asVoid);
