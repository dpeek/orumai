import type { D1Database } from "@cloudflare/workers-types";
import {
  homeDocumentWindowMs,
  homeItemLimit,
  homeRequestSources,
  type HomeFeed,
  type HomeRequestSource,
  type HomeSource,
} from "../home-contract.ts";
import type { Mailbox } from "../mail-settings-contract.ts";
import { ownerId } from "./auth.ts";
import { recentDocuments } from "./files-store.ts";
import { unreadInboxConversations } from "./mail-index.ts";
import { mailDatabase } from "./mailbox.ts";
import { listTasks } from "./tasks-store.ts";

export const readHome = async (
  db: D1Database,
  account: string,
  readMailboxes: () => Promise<readonly Mailbox[]>,
  source: HomeRequestSource | null,
  now: number,
): Promise<HomeFeed> => {
  const sources = homeRequestSources(source);
  const load = async <A>(key: HomeSource, read: () => Promise<A>) => {
    if (!sources.includes(key)) return undefined;
    try {
      return await read();
    } catch {
      return null;
    }
  };
  const [tasks, documents, mail] = await Promise.all([
    load("tasks", async () => {
      const tasks = await listTasks(db, account, {
        assignee: "owner",
        status: "active",
        limit: homeItemLimit,
        offset: 0,
      });
      return tasks.map(({ id, title, updatedAt, status, dueOn }) => ({
        id,
        title,
        updatedAt,
        status,
        dueOn,
      }));
    }),
    load("documents", () =>
      recentDocuments(
        db,
        account,
        now - homeDocumentWindowMs,
        now,
        homeItemLimit,
      ),
    ),
    load("mail", async () => {
      const ids = (await readMailboxes()).map(({ id }) => id);
      const primary = ids[0];
      if (!primary) return [];
      return unreadInboxConversations(
        mailDatabase(db, primary, account === ownerId ? undefined : account),
        homeItemLimit,
        ids,
      );
    }),
  ]);
  return {
    ...(tasks === undefined ? {} : { tasks }),
    ...(documents === undefined ? {} : { documents }),
    ...(mail === undefined ? {} : { mail }),
  };
};
