import { Schema } from "effect";
import { collectionFallback } from "./item-index-fallback.ts";
import { type ItemIndex, itemsFallbackHeader } from "./item-sync-contract.ts";
import { tasksFromItems } from "./item-tasks.ts";
import type { Tag } from "./items-contract.ts";
import { TaskPage, tasksPageApi } from "./task-page-contract.ts";
import {
  type Task,
  type TaskSnapshot,
  tasksAccountHeader,
} from "./tasks-contract.ts";

export const needsTaskFallback = (index: ItemIndex | null, failed: boolean) =>
  failed || (index !== null && !tasksFromItems(index));

const decodePage = Schema.decodeUnknownSync(TaskPage);
export const readTaskSnapshot = async (
  accountId: string,
  signal: AbortSignal,
  since?: number,
): Promise<typeof TaskSnapshot.Type | "session-expired" | null> => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const tasks: Task[] = [];
    const tags: Tag[] = [];
    let page: TaskPage | undefined;
    while (true) {
      const query = page
        ? "?" +
          new URLSearchParams({
            version: String(page.version),
            after: JSON.stringify(page.next),
          })
        : "";
      const response = await fetch(tasksPageApi + query, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        cache: "no-store",
        headers: {
          [tasksAccountHeader]: accountId,
          [itemsFallbackHeader]: "1",
        },
      });
      if (response.status === 401 || response.status === 403)
        return "session-expired";
      if (response.status === 409) break;
      if (!response.ok) throw new Error("Could not load tasks");
      const next = decodePage(await response.json());
      if (!page && since !== undefined && next.version <= since) return null;
      if (page && next.version !== page.version)
        throw new Error("Task collection changed between pages");
      tasks.push(...next.tasks);
      tags.push(...next.tags);
      page = next;
      // Publish only a complete, single-version response.
      if (!page.next) {
        signal.throwIfAborted();
        return { version: page.version, tasks, tags };
      }
    }
  }
  throw new Error("Task collection kept changing while loading");
};

export const taskIndexFallback = (accountId: string) =>
  collectionFallback(accountId, (signal, version) =>
    readTaskSnapshot(accountId, signal, version),
  );
