import { Effect, Queue, Schema, Stream } from "effect";
import type { Account } from "./auth-contract.ts";
import { clearReplicaCaches } from "./browser-replica-caches.ts";
import { revalidateBrowserSession } from "./browser-session.ts";
import {
  markBrowserSessionChanged,
  readSessionChange,
} from "./browser-session-change.ts";
import {
  commitCalendarDownload,
  nextCalendarDownload,
  type CalendarCoverage,
} from "./calendar-cache.ts";
import {
  CalendarReplicaPage,
  calendarReplicaAccountHeader,
  calendarReplicaApi,
  type CalendarReplicaRequest,
} from "./calendar-contract.ts";

type Change =
  | { kind: "coverage"; coverage: CalendarCoverage }
  | { kind: "account"; account: typeof Account.Type | null }
  | { kind: "unavailable" };

const decode = Schema.decodeUnknownSync(CalendarReplicaPage);
const readPage = async (
  account: string,
  request: CalendarReplicaRequest,
  signal: AbortSignal,
) => {
  const response = await fetch(calendarReplicaApi, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [calendarReplicaAccountHeader]: account,
    },
    body: JSON.stringify(request),
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (response.status === 401 || response.status === 403) return "denied";
  if (response.status === 409) return "account-changed";
  if (!response.ok) throw new Error("Calendar download interrupted");
  const page = decode(await response.json());
  if (page.mode !== request.mode)
    throw new Error("Unexpected Calendar replica response");
  return page;
};

export const calendarReplica = (accountId: string, zone: string) =>
  Stream.callback<Change>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const epoch = readSessionChange();
        const current = () => !signal.aborted && epoch === readSessionChange();
        const emit = (change: Change) => {
          if (!signal.aborted) Queue.offerUnsafe(queue, change);
        };
        let timer: number | undefined;
        let running = false;
        let displayed: CalendarCoverage | undefined;
        const show = (value: CalendarCoverage) => {
          if (displayed !== value) emit({ kind: "coverage", coverage: value });
          displayed = value;
        };
        const confirm = async () => {
          const account = await Effect.runPromise(revalidateBrowserSession, {
            signal,
          });
          if (account?.id !== accountId) {
            await Effect.runPromise(clearReplicaCaches(account?.id), {
              signal,
            });
            emit({ kind: "account", account });
            controller.abort();
            return false;
          }
          return current();
        };
        const run = async (revalidate: boolean) => {
          if (!current() || running) return;
          clearTimeout(timer);
          running = true;
          try {
            if (revalidate && !(await confirm())) return;
            // Yield between committed pages so browsing and other tabs can run.
            while (current()) {
              const download = await nextCalendarDownload(accountId);
              if (!download || !current()) break;
              show(download.coverage);
              const page = download.next
                ? null
                : await readPage(accountId, download.request, signal);
              if (!current()) break;
              if (page === "denied") {
                markBrowserSessionChanged();
                await Effect.runPromise(clearReplicaCaches(), { signal });
                emit({ kind: "account", account: null });
                controller.abort();
                break;
              }
              if (page === "account-changed") {
                if (await confirm())
                  throw new Error("Calendar authorization changed");
                break;
              }
              const status = await commitCalendarDownload(
                accountId,
                download,
                page,
                signal,
                zone,
              );
              if (status) show(status);
              if (
                download.request.mode === "checkpoint" &&
                status === "complete" &&
                page?.mode === "checkpoint" &&
                download.entry.position.phase === "ready" &&
                page.checkpoint <= download.entry.position.version
              )
                break;
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          } catch {
            // Keep the committed prefix. Check connectivity separately from
            // replica and storage errors, then retry the exact saved position.
            if (current()) {
              try {
                await confirm();
              } catch {
                emit({ kind: "unavailable" });
              }
            }
          } finally {
            running = false;
            if (current())
              timer = window.setTimeout(() => void run(true), 15_000);
          }
        };
        const resume = () => void run(true);
        window.addEventListener("focus", resume);
        window.addEventListener("online", resume);
        void run(false);
        return () => {
          controller.abort();
          clearTimeout(timer);
          window.removeEventListener("focus", resume);
          window.removeEventListener("online", resume);
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  );
