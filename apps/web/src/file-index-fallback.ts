import { Schema } from "effect";
import { FileIndex, filesApi, filesAccountHeader } from "./files-contract.ts";
import { filesFromItems } from "./item-files.ts";
import { collectionFallback } from "./item-index-fallback.ts";
import { type ItemIndex, itemsFallbackHeader } from "./item-sync-contract.ts";

// Wait for the shared cache or first download before requesting a fallback.
// An older worker may serve summary-only items for the whole session.
export const needsFileFallback = (index: ItemIndex | null, failed: boolean) =>
  failed || (index !== null && !filesFromItems(index));

const decode = Schema.decodeUnknownSync(FileIndex);

export const fileIndexFallback = (accountId: string) =>
  collectionFallback(accountId, async (signal, version) => {
    const response = await fetch(
      version === undefined ? filesApi : `${filesApi}?since=${version}`,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        cache: "no-store",
        headers: {
          [filesAccountHeader]: accountId,
          [itemsFallbackHeader]: "1",
        },
      },
    );
    if (response.status === 401 || response.status === 403)
      return "session-expired" as const;
    if (response.status === 204) return null;
    if (!response.ok) throw new Error("Could not load files");
    return decode(await response.json());
  });
