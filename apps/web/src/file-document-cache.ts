import { Schema } from "effect";
import { DocumentMarkdown, type FileDocument } from "./files-contract.ts";
import { cacheViewer, scopeRevoked } from "./replica-scope.ts";
import {
  browserCacheStore,
  moveCachePrefix,
  requestResult,
} from "./replica-cache.ts";

const withStore = browserCacheStore("orumai-file-documents");
// Bump for incompatible changes to persisted Markdown bodies.
const cacheVersion = 1;
const Body = Schema.Struct({
  cacheVersion: Schema.Literal(cacheVersion),
  markdown: DocumentMarkdown,
  indexVersion: Schema.Natural,
});
const decodeBody = Schema.decodeUnknownOption(Body);

// Account and file IDs are strings. An empty array sorts after any string
// component, so these ranges cover exactly the keys with the given prefix.
const keysFor = (...prefix: string[]) =>
  IDBKeyRange.bound(prefix, [...prefix, []], false, true);

export const readCachedDocument = async (
  accountId: string,
  id: string,
  revision: string,
) =>
  withStore("readonly", async (store) => {
    const body = decodeBody(
      await requestResult(store.get([accountId, id, revision])),
    );
    return !scopeRevoked(accountId) && body._tag === "Some"
      ? body.value.markdown
      : null;
  });

export const cacheDocument = (
  accountId: string,
  { file, markdown }: FileDocument,
  indexVersion: number,
  isCurrent: () => boolean,
) =>
  withStore("readwrite", async (store) => {
    const prefix = [accountId, file.id];
    const deletedAt: unknown = await requestResult(store.get(prefix));
    if (
      !isCurrent() ||
      scopeRevoked(accountId) ||
      (typeof deletedAt === "number" && deletedAt >= indexVersion)
    )
      return;
    const range = keysFor(...prefix);
    const existing = await requestResult(store.getAll(range));
    if (
      !isCurrent() ||
      scopeRevoked(accountId) ||
      existing.some((value: unknown) => {
        const body = decodeBody(value);
        return body._tag === "Some" && body.value.indexVersion > indexVersion;
      })
    )
      return;
    // Keep just the most recently confirmed body for each file.
    await Promise.all([
      requestResult(store.delete(range)),
      requestResult(
        store.put({ cacheVersion, markdown, indexVersion }, [
          ...prefix,
          file.revision,
        ]),
      ),
    ]);
  });

export const removeCachedDocuments = (
  accountId: string,
  ids: readonly string[],
  indexVersion: number,
  isCurrent: () => boolean,
) =>
  ids.length === 0
    ? Promise.resolve()
    : withStore("readwrite", async (store) => {
        await Promise.all(
          ids.map(async (id) => {
            const prefix = [accountId, id];
            const range = keysFor(...prefix);
            const keys = await requestResult(store.getAllKeys(range));
            if (!isCurrent() || scopeRevoked(accountId)) return;
            await Promise.all(
              keys.map(async (key) => {
                const value: unknown = await requestResult(store.get(key));
                if (!isCurrent() || scopeRevoked(accountId)) return;
                const body = decodeBody(value);
                if (
                  body._tag === "Some" &&
                  body.value.indexVersion > indexVersion
                )
                  return;
                if (typeof value === "number" && value > indexVersion) return;
                await requestResult(store.delete(key));
              }),
            );
            const deletedAt: unknown = await requestResult(store.get(prefix));
            // Fence requests from another tab that started before the deletion.
            if (
              isCurrent() &&
              !scopeRevoked(accountId) &&
              (typeof deletedAt !== "number" || deletedAt < indexVersion)
            )
              await requestResult(store.put(indexVersion, prefix));
          }),
        );
      });

export const clearCachedDocuments = (keep?: string) =>
  withStore("readwrite", async (store) => {
    if (keep === undefined) {
      await requestResult(store.clear());
      return;
    }
    const keys = await requestResult(store.getAllKeys());
    await Promise.all(
      keys
        .filter((key) => !Array.isArray(key) || cacheViewer(key[0]) !== keep)
        .map((key) => requestResult(store.delete(key))),
    );
  });

export const dropCachedDocuments = (scope: string) =>
  withStore("readwrite", (store) =>
    requestResult(store.delete(keysFor(scope))),
  );

export const moveCachedDocuments = (
  from: string,
  to: string,
  current: () => boolean,
) => moveCachePrefix(withStore, from, to, () => current() && !scopeRevoked(to));
