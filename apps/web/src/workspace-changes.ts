import { selectedMailbox, selectedMailboxUrl } from "./mailbox-client.ts";
import { defaultMailboxId, mailboxUrl } from "./mail-settings-contract.ts";
import { Effect, Queue, Schema, Stream } from "effect";
import {
  chatHistoryInvalidated,
  chatMembershipsChanged,
  isChatChannelChange,
} from "./chat-contract.ts";
import { decisionsChanged } from "./decisions-contract.ts";
import { filesChanged } from "./files-contract.ts";
import {
  inboxChanged,
  readableMailboxesPath,
  ReadableMailboxes,
  InboxVersion,
  inboxVersionPath,
} from "./inbox-contract.ts";
import { tagsChanged } from "./items-contract.ts";
import {
  itemRelationsChanged,
  privateMailRelationsChanged,
  taskDependenciesChanged,
} from "./item-relations-contract.ts";
import { projectsChanged } from "./task-projects-contract.ts";
import { personalViewsChanged, viewsChanged } from "./saved-views-contract.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import { WorkspaceId } from "./workspaces-contract.ts";
import {
  latestTaskDeploymentPath,
  TaskDeployment,
  type TaskRunLease,
  TaskRunLeaseChanged,
  TaskRunLeases,
  taskRunLeasesPath,
} from "./task-run-contract.ts";
import { tasksChanged, tasksAccountHeader } from "./tasks-contract.ts";
import {
  linksChanged,
  itemSourcesChanged,
  mailboxAccessChanged,
  scopedItemChangesParameter,
  ScopedItemsChanged,
  workspaceEventsPath,
  type WorkspaceChange,
} from "./workspace-change-contract.ts";

const decodeLeases = Schema.decodeUnknownSync(TaskRunLeases);

const readTaskRunLeases = async (accountId: string, signal: AbortSignal) => {
  const response = await fetch(taskRunLeasesPath, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    cache: "no-store",
    headers: { [tasksAccountHeader]: accountId },
  });
  return response.ok ? decodeLeases(await response.json()) : [];
};

const decodeDeployment = Schema.decodeUnknownSync(
  Schema.NullOr(TaskDeployment),
);
const decodeLeaseChange = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskRunLeaseChanged),
);
const decodeAccessChange = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("items.access-changed"),
      workspaceId: WorkspaceId,
    }),
  ),
);
const decodeScopedItemsChanged = Schema.decodeUnknownOption(
  Schema.fromJsonString(ScopedItemsChanged),
);

const coalescedCheck = (signal: AbortSignal, check: () => Promise<void>) => {
  let checking = false;
  let queued = false;
  const run = async () => {
    checking = true;
    do {
      queued = false;
      try {
        await check();
      } catch {
        // A later signal can recover from a failed request.
      }
    } while (queued && !signal.aborted);
    checking = false;
  };
  return () => {
    if (signal.aborted) return;
    if (checking) queued = true;
    else void run();
  };
};

type InboxChange = { inboxVersion: number | null };
type Update =
  | Exclude<Extract<WorkspaceChange, string>, typeof inboxChanged>
  | TaskDeployment
  | { taskRunLeases: readonly TaskRunLease[] }
  | InboxChange
  | typeof ReadableMailboxes.Type
  | "mail-search-changed"
  | "session-expired";

const isIndexChange = (change: unknown) =>
  change === tasksChanged ||
  change === filesChanged ||
  change === linksChanged ||
  change === tagsChanged ||
  change === projectsChanged ||
  change === viewsChanged ||
  change === personalViewsChanged ||
  change === itemRelationsChanged ||
  change === taskDependenciesChanged;

export const changes = (accountId: string, isOwner: boolean) =>
  Stream.callback<Update>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let stopped = false;
          const mailboxId = selectedMailbox();
          let mailVersion = -1;
          let mailboxes: typeof ReadableMailboxes.Type | undefined;
          let latestDeployment: TaskDeployment | null | undefined;
          const checks = new AbortController();
          const changed = (change: Update) => {
            if (stopped) return;
            if (isIndexChange(change)) refreshItems(accountId);
            Queue.offerUnsafe(queue, change);
          };
          const checkMail = coalescedCheck(checks.signal, async () => {
            const result = await checkIndex(
              selectedMailboxUrl(inboxVersionPath),
              mailVersion,
              InboxVersion,
              checks.signal,
            );
            if (result === "expired") changed({ inboxVersion: null });
            else if (result !== "unchanged") {
              mailVersion = result.version;
              changed({ inboxVersion: isOwner ? mailVersion : null });
            }
          });
          const checkMailAccess = coalescedCheck(checks.signal, async () => {
            const response = await fetch(readableMailboxesPath, {
              cache: "no-store",
              signal: checks.signal,
            });
            if (response.status === 401) {
              changed("session-expired");
              return;
            }
            if (!response.ok) return;
            const next = Schema.decodeUnknownSync(ReadableMailboxes)(
              await response.json(),
            );
            if (
              !mailboxes ||
              !Schema.toEquivalence(ReadableMailboxes)(mailboxes, next)
            ) {
              mailboxes = next;
              mailVersion = -1;
              changed(next);
            }
            const selected = selectedMailbox();
            if (
              next.mailboxes.some(
                ({ id }) => selected === null || id === selected,
              )
            )
              checkMail();
          });
          const checkDeployment = coalescedCheck(checks.signal, async () => {
            const response = await fetch(latestTaskDeploymentPath, {
              signal: checks.signal,
              cache: "no-store",
            });
            if (!response.ok) return;
            const deployment = decodeDeployment(await response.json());
            if (latestDeployment === undefined) {
              latestDeployment = deployment;
            } else if (
              deployment &&
              (!latestDeployment ||
                (deployment.id !== latestDeployment.id &&
                  (deployment.finishedAt > latestDeployment.finishedAt ||
                    (deployment.finishedAt === latestDeployment.finishedAt &&
                      deployment.id > latestDeployment.id))))
            ) {
              // Removing or reclaiming a task can expose an older successful run.
              latestDeployment = deployment;
              changed(deployment);
            }
          });
          const checkLeases = coalescedCheck(checks.signal, async () => {
            const taskRunLeases = await readTaskRunLeases(
              accountId,
              checks.signal,
            );
            if (taskRunLeases.length) changed({ taskRunLeases });
          });
          const refresh = () => {
            checkMailAccess();
            if (isOwner) {
              checkDeployment();
              changed(decisionsChanged);
            }
            changed(tagsChanged);
            changed(itemSourcesChanged);
            changed(chatMembershipsChanged);
            changed("mail-search-changed");
          };
          const connect = (mailboxId: string | null, watchMail: boolean) => {
            const watchWorkspace =
              mailboxId === null || mailboxId === defaultMailboxId;
            const url = new URL(
              mailboxId
                ? mailboxUrl(workspaceEventsPath, mailboxId)
                : workspaceEventsPath,
              window.location.href,
            );
            if (watchWorkspace)
              url.searchParams.set(scopedItemChangesParameter, "1");
            url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
            let socket: WebSocket;
            let retry: number | undefined;
            let delay = 1000;
            const open = () => {
              socket = new WebSocket(url);
              socket.onopen = () => {
                delay = 1000;
                if (watchMail) checkMail();
                if (watchWorkspace) {
                  checkMailAccess();
                  checkLeases();
                  if (isOwner) {
                    checkDeployment();
                    changed(decisionsChanged);
                  }
                  changed(tagsChanged);
                  changed(itemSourcesChanged);
                  changed(chatHistoryInvalidated);
                  changed("mail-search-changed");
                }
              };
              socket.onmessage = ({ data }) => {
                if (stopped) return;
                if (
                  data === mailboxAccessChanged ||
                  (!isOwner && data === inboxChanged)
                )
                  checkMailAccess();
                else if (watchMail && data === inboxChanged) checkMail();
                if (data === mailboxAccessChanged || data === inboxChanged)
                  changed("mail-search-changed");
                if (!watchWorkspace) return;
                if (data === itemSourcesChanged) {
                  refreshItems(accountId);
                  changed(itemSourcesChanged);
                  return;
                }
                if (typeof data === "string" && data.startsWith("{")) {
                  const accessChange = decodeAccessChange(data);
                  if (accessChange._tag === "Some") {
                    recheckItemAccess(
                      accountId,
                      accessChange.value.workspaceId,
                    );
                    changed(itemSourcesChanged);
                    return;
                  }
                  const scopedChange = decodeScopedItemsChanged(data);
                  if (scopedChange._tag === "Some") {
                    refreshItems(accountId, scopedChange.value);
                    return;
                  }
                  const leaseChange = decodeLeaseChange(data);
                  if (leaseChange._tag === "Some")
                    changed({ taskRunLeases: [leaseChange.value.lease] });
                  return;
                }
                if (isOwner && data === tasksChanged) checkDeployment();
                // Proposal readiness and History also depend on project tasks.
                // Lease renewals were handled above and never reload Decisions.
                if (
                  isOwner &&
                  (data === decisionsChanged ||
                    data === tasksChanged ||
                    data === projectsChanged ||
                    data === taskDependenciesChanged)
                )
                  changed(decisionsChanged);
                if (
                  isIndexChange(data) ||
                  data === privateMailRelationsChanged ||
                  data === chatMembershipsChanged ||
                  data === chatHistoryInvalidated ||
                  isChatChannelChange(data)
                )
                  changed(data);
              };
              socket.onclose = (event) => {
                if (stopped) return;
                if (watchWorkspace) {
                  recheckItemAccess(accountId);
                  changed("mail-search-changed");
                }
                if (event.code === 1008) refresh();
                retry = window.setTimeout(open, delay);
                delay = Math.min(delay * 2, 30_000);
              };
            };
            open();
            return () => {
              window.clearTimeout(retry);
              socket.close();
            };
          };
          const resumed = () => {
            if (document.visibilityState !== "hidden") refresh();
          };
          const offline = () => changed("mail-search-changed");
          const restored = (event: PageTransitionEvent) => {
            if (event.persisted) resumed();
          };
          document.addEventListener("visibilitychange", resumed);
          window.addEventListener("online", resumed);
          window.addEventListener("offline", offline);
          window.addEventListener("focus", resumed);
          window.addEventListener("pageshow", restored);
          const poll = window.setInterval(() => {
            if (document.visibilityState === "visible") {
              checkMailAccess();
              changed(chatMembershipsChanged);
            }
          }, 30_000);
          checkMailAccess();
          if (isOwner) checkDeployment();
          const stopWorkspace = connect(
            isOwner ? defaultMailboxId : null,
            isOwner && (mailboxId === null || mailboxId === defaultMailboxId),
          );
          const stopMailbox =
            isOwner && mailboxId && mailboxId !== defaultMailboxId
              ? connect(mailboxId, true)
              : undefined;
          return () => {
            document.removeEventListener("visibilitychange", resumed);
            window.removeEventListener("online", resumed);
            window.removeEventListener("offline", offline);
            window.removeEventListener("focus", resumed);
            window.removeEventListener("pageshow", restored);
            stopped = true;
            checks.abort();
            window.clearInterval(poll);
            stopWorkspace();
            stopMailbox?.();
          };
        }),
        (stop) => Effect.sync(stop),
      ).pipe(Effect.andThen(Effect.never)),
    { bufferSize: 16, strategy: "sliding" },
  );

export const checkIndex = async <A>(
  path: string,
  version: number,
  schema: Schema.Decoder<A>,
  signal: AbortSignal,
  headers?: HeadersInit,
) => {
  const separator = path.includes("?") ? "&" : "?";
  const response = await fetch(`${path}${separator}since=${version}`, {
    signal,
    headers,
    cache: "no-store",
  });
  if (response.status === 401) return "expired";
  if (response.status === 204 || !response.ok) return "unchanged";
  return Schema.decodeUnknownSync(schema)(await response.json());
};
