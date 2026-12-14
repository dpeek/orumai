import { Effect, Stream } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import { itemChecks } from "./item-replica.ts";

// No persistence or separate socket. The parent subscribes only while the
// shared feed is missing this collection, using its usual refresh signals.
export const collectionFallback = <Index extends { readonly version: number }>(
  accountId: string,
  read: (
    signal: AbortSignal,
    version: number | undefined,
  ) => Promise<Index | "session-expired" | null>,
) => {
  const session = readSessionChange();
  let version: number | undefined;
  type Result = Index | "session-expired" | "unavailable";
  return itemChecks(accountId).pipe(
    Stream.mapEffect(() =>
      Effect.promise(async (signal): Promise<Result | null> => {
        if (session !== readSessionChange()) return null;
        try {
          const index = await read(signal, version);
          if (index === "session-expired" || !index) return index;
          if (version !== undefined && index.version <= version) return null;
          version = index.version;
          return index;
        } catch {
          return "unavailable";
        }
      }),
    ),
    Stream.filter(
      (change): change is Result =>
        change !== null && session === readSessionChange(),
    ),
    Stream.takeUntil((change) => change === "session-expired"),
  );
};
