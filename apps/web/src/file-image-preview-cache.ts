import { Schema } from "effect";
import { ImagePreviewType, type FileIndex } from "./files-contract.ts";
import { cacheViewer, scopeRevoked } from "./replica-scope.ts";
import {
  browserCacheStore,
  moveCachePrefix,
  requestResult,
} from "./replica-cache.ts";

export const imagePreviewLimit = 1024 * 1024;
const accountLimit = 16 * imagePreviewLimit;
const withStore = browserCacheStore("orumai-file-image-previews");

const CacheState = Schema.Struct({
  generation: Schema.String,
  version: Schema.Int,
  access: Schema.Natural,
});
const Entry = Schema.Struct({
  body: Schema.instanceOf(Blob),
  access: Schema.Natural,
  version: Schema.Natural,
});
const decodeState = Schema.decodeUnknownOption(CacheState);
const decodeEntry = Schema.decodeUnknownOption(Entry);

export type ImagePreview = {
  id: string;
  revision: string;
  previewType: typeof ImagePreviewType.Type;
  size: number;
};

const keysFor = (...prefix: string[]) =>
  IDBKeyRange.bound(prefix, [...prefix, []], false, true);

const previewKey = (account: string, file: ImagePreview) => [
  account,
  file.id,
  file.revision,
];

export const matchesImagePreview = (body: Blob, file: ImagePreview) =>
  body.type === file.previewType && body.size === file.size && body.size > 0;

const readState = async (store: IDBObjectStore, account: string) => {
  const decoded = decodeState(await requestResult(store.get([account])));
  return decoded._tag === "Some" ? decoded.value : null;
};

const accountEntries = async (store: IDBObjectStore, account: string) => {
  const range = IDBKeyRange.bound([account], [account, []], true, true);
  const [keys, values] = await Promise.all([
    requestResult(store.getAllKeys(range)),
    requestResult(store.getAll(range)),
  ]);
  return keys.flatMap((key, index) => {
    const decoded = decodeEntry(values[index]);
    return Array.isArray(key) && decoded._tag === "Some"
      ? [{ key, ...decoded.value }]
      : [];
  });
};

export const readCachedImagePreview = (
  account: string,
  file: ImagePreview,
  isCurrent: () => boolean,
) =>
  withStore("readwrite", async (store) => {
    const state = (await readState(store, account)) ?? {
      generation: crypto.randomUUID(),
      version: -1,
      access: 0,
    };
    if (!isCurrent() || scopeRevoked(account)) return null;
    const key = previewKey(account, file);
    const decoded = decodeEntry(await requestResult(store.get(key)));
    if (!isCurrent() || scopeRevoked(account)) return null;
    const entry =
      decoded._tag === "Some" &&
      matchesImagePreview(decoded.value.body, file) &&
      file.size <= imagePreviewLimit
        ? decoded.value
        : null;
    const access = state.access + 1;
    await Promise.all([
      requestResult(store.put({ ...state, access }, [account])),
      ...(entry ? [requestResult(store.put({ ...entry, access }, key))] : []),
    ]);
    return isCurrent() && !scopeRevoked(account)
      ? { body: entry?.body ?? null, generation: state.generation }
      : null;
  });

export const cacheImagePreview = (
  account: string,
  file: ImagePreview,
  body: Blob,
  version: number,
  generation: string,
  isCurrent: () => boolean,
) => {
  if (file.size > imagePreviewLimit || !matchesImagePreview(body, file))
    return Promise.resolve();
  return withStore("readwrite", async (store) => {
    const state = await readState(store, account);
    if (
      !isCurrent() ||
      scopeRevoked(account) ||
      state?.generation !== generation ||
      state.version > version
    )
      return;
    const entries = await accountEntries(store, account);
    if (!isCurrent() || scopeRevoked(account)) return;
    const obsolete = entries.filter(({ key }) => key[1] === file.id);
    const retained = entries
      .filter(({ key }) => key[1] !== file.id)
      .sort((a, b) => a.access - b.access);
    if (obsolete.some((entry) => entry.version > version)) return;
    let size =
      body.size + retained.reduce((sum, entry) => sum + entry.body.size, 0);
    for (const entry of retained) {
      if (size <= accountLimit) break;
      obsolete.push(entry);
      size -= entry.body.size;
    }
    const access = state.access + 1;
    await Promise.all([
      ...obsolete.map(({ key }) => requestResult(store.delete(key))),
      requestResult(store.put({ ...state, access }, [account])),
      requestResult(
        store.put({ body, access, version }, previewKey(account, file)),
      ),
    ]);
  });
};

export const reconcileCachedImagePreviews = (
  account: string,
  index: typeof FileIndex.Type,
  isCurrent: () => boolean,
) =>
  withStore("readwrite", async (store) => {
    const state = await readState(store, account);
    if (
      !isCurrent() ||
      scopeRevoked(account) ||
      !state ||
      state.version >= index.version
    )
      return;
    const entries = await accountEntries(store, account);
    const files = new Map(index.files.map((file) => [file.id, file]));
    if (!isCurrent() || scopeRevoked(account)) return;
    await Promise.all([
      requestResult(store.put({ ...state, version: index.version }, [account])),
      ...entries
        .filter(({ key, version, body }) => {
          const file = files.get(String(key[1]));
          return (
            version <= index.version &&
            (!file ||
              file.authored ||
              file.revision !== key[2] ||
              file.previewType !== body.type ||
              file.size !== body.size)
          );
        })
        .map(({ key }) => requestResult(store.delete(key))),
    ]);
  });

export const removeCachedImagePreview = (
  account: string,
  id: string,
  isCurrent: () => boolean,
) =>
  withStore("readwrite", async (store) => {
    const state = await readState(store, account);
    if (!isCurrent() || scopeRevoked(account) || !state) return;
    // A request in another tab may have started before the delete completed.
    await Promise.all([
      requestResult(store.delete(keysFor(account, id))),
      requestResult(
        store.put({ ...state, generation: crypto.randomUUID() }, [account]),
      ),
    ]);
  });

export const clearCachedImagePreviews = (keep?: string) =>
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

export const dropCachedImagePreviews = (scope: string) =>
  withStore("readwrite", (store) =>
    requestResult(store.delete(keysFor(scope))),
  );

export const moveCachedImagePreviews = (
  from: string,
  to: string,
  current: () => boolean,
) => moveCachePrefix(withStore, from, to, () => current() && !scopeRevoked(to));
