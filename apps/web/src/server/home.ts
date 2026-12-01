import type { D1Database } from "@cloudflare/workers-types";
import {
  homeItemLimit,
  type HomeFeed,
  type HomeSource,
} from "../home-contract.ts";
import { recentDocuments } from "./files-store.ts";
import { unreadInboxConversations } from "./mail-index.ts";
import { defaultMailboxId, mailDatabase, ownedMailboxIds } from "./mailbox.ts";
import { listTasks } from "./tasks-store.ts";

const documentWindowMs = 14 * 24 * 60 * 60 * 1000;

export const readHome = async (
  db: D1Database,
  account: string,
  hasDefaultMailbox: () => Promise<boolean>,
  source: HomeSource | null,
  now: number,
): Promise<HomeFeed> => {
  const load = async <A>(key: HomeSource, read: () => Promise<A>) => {
    if (source !== null && source !== key) return undefined;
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
      recentDocuments(db, account, now - documentWindowMs, now, homeItemLimit),
    ),
    load("mail", async () => {
      if (!(await hasDefaultMailbox())) return null;
      return unreadInboxConversations(
        mailDatabase(db, defaultMailboxId),
        homeItemLimit,
        await ownedMailboxIds(db, account),
      );
    }),
  ]);
  return {
    ...(tasks === undefined ? {} : { tasks }),
    ...(documents === undefined ? {} : { documents }),
    ...(mail === undefined ? {} : { mail }),
  };
};
