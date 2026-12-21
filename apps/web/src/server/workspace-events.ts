import type {
  D1Database,
  WebSocket as CloudflareWebSocket,
} from "@cloudflare/workers-types";
import { taskRunnerScope } from "@orumai/core/cli-auth";
import { changedChatChannel, isChatChannelChange } from "../chat-contract.ts";
import { projectChatQueued } from "../project-chat-contract.ts";
import { planningQueued } from "../decisions-contract.ts";
import { inboxChanged } from "../inbox-contract.ts";
import { defaultMailboxId } from "../mail-settings-contract.ts";
import {
  itemSourcesChanged,
  isRunnerWake,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import { ownerId } from "./auth.ts";
import { canReadConversation } from "./chat.ts";
import { hasCliScope } from "./cli-tokens.ts";
import { mailboxAccess } from "./mailbox.ts";
import { workspaceItemReaders } from "./workspace-access.ts";

export const workspaceSocketName = (accountId: string) =>
  accountId === ownerId ? defaultMailboxId : `workspace:${accountId}`;

export const workspaceSessionHeaders = {
  account: "x-oneapp-workspace-account",
  id: "x-oneapp-inbox-session-id",
  revision: "x-oneapp-inbox-security-revision",
  mailbox: "x-oneapp-inbox-mailbox",
  scopedItemChanges: "x-orumai-scoped-item-changes",
};
export const runnerSocketTokenHeader = "x-oneapp-runner-token-id";

type BrowserSocketSession = {
  accountId: string;
  sessionId: string;
  securityRevision: string;
  mailboxId: string | null;
  scopedItemChanges?: boolean;
};
type RunnerSocketSession = { runnerTokenId: string };
export type SocketSession = BrowserSocketSession | RunnerSocketSession;

export const socketSession = (headers: {
  get(name: string): string | null;
}): SocketSession | null => {
  const runnerTokenId = headers.get(runnerSocketTokenHeader);
  if (runnerTokenId) return { runnerTokenId };
  const accountId = headers.get(workspaceSessionHeaders.account);
  const sessionId = headers.get(workspaceSessionHeaders.id);
  const securityRevision = headers.get(workspaceSessionHeaders.revision);
  const mailboxId = headers.get(workspaceSessionHeaders.mailbox);
  return accountId && sessionId && securityRevision
    ? {
        accountId,
        sessionId,
        securityRevision,
        mailboxId,
        scopedItemChanges:
          headers.get(workspaceSessionHeaders.scopedItemChanges) === "1",
      }
    : null;
};

const activeBrowserSessions = async (
  db: D1Database,
  sessions: BrowserSocketSession[],
  now: number,
) => {
  if (!sessions.length) return new Set<number>();
  const { results } = await db
    .prepare(
      `
    SELECT requested.key AS position
    FROM json_each(?) requested
    JOIN oneapp_auth_sessions s
      ON s.session_id = json_extract(requested.value, '$.sessionId')
      AND s.subject_id = json_extract(requested.value, '$.accountId')
      AND s.security_revision = json_extract(requested.value, '$.securityRevision')
    JOIN accounts a ON a.id = s.subject_id AND a.security_revision = s.security_revision
    WHERE a.active = 1 AND s.expires_at > ? AND s.absolute_expires_at > ?
      AND (json_extract(requested.value, '$.mailboxId') IS NULL OR EXISTS (
        SELECT 1 FROM mailboxes b
        WHERE b.id = json_extract(requested.value, '$.mailboxId') AND (
          ${mailboxAccess("b.id", "a.id")}
        )
      ))
  `,
    )
    .bind(JSON.stringify(sessions), now, now)
    .all<{ position: number }>();
  return new Set(results.map(({ position }) => position));
};

const activeRunnerTokens = async (
  db: D1Database,
  ids: Set<string>,
  now: number,
) => {
  if (ids.size === 0) return new Set<string>();
  const { results } = await db
    .prepare(
      `
    SELECT t.id, t.scopes
    FROM cli_tokens t JOIN accounts a ON a.id = t.owner_id
    WHERE t.owner_id = ? AND a.active = 1
      AND (t.expires_at IS NULL OR t.expires_at > ?)
      AND t.id IN (SELECT value FROM json_each(?))
    `,
    )
    .bind(ownerId, now, JSON.stringify([...ids]))
    .all<{ id: string; scopes: string }>();
  return new Set(
    results
      .filter(({ scopes }) => hasCliScope(scopes, taskRunnerScope))
      .map(({ id }) => id),
  );
};

export const isActiveSocketSession = async (
  db: D1Database,
  session: SocketSession,
) => {
  const now = Date.now();
  return "runnerTokenId" in session
    ? (await activeRunnerTokens(db, new Set([session.runnerTokenId]), now)).has(
        session.runnerTokenId,
      )
    : (await activeBrowserSessions(db, [session], now)).has(0);
};

type WorkspaceSocket = Pick<
  CloudflareWebSocket,
  "readyState" | "deserializeAttachment" | "send" | "close"
>;

export const publishWorkspaceChange = async (
  db: D1Database,
  sockets: WorkspaceSocket[],
  change: WorkspaceChange,
  accountId?: string,
  sourceMailbox?: string,
) => {
  const scoped = typeof change === "object" && "workspaceId" in change;
  const browserSessions: BrowserSocketSession[] = [];
  const runnerIds = new Set<string>();
  const clients = sockets.flatMap((socket) => {
    if (socket.readyState !== WebSocket.OPEN) return [];
    const session = socket.deserializeAttachment() as SocketSession | null;
    const index = browserSessions.length;
    if (session && "runnerTokenId" in session) {
      if (accountId !== ownerId || !isRunnerWake(change)) return [];
      runnerIds.add(session.runnerTokenId);
    } else if (session?.accountId) {
      if (change === projectChatQueued || change === planningQueued) return [];
      if (
        scoped &&
        session.mailboxId !== null &&
        session.mailboxId !== defaultMailboxId
      )
        return [];
      if (change === inboxChanged) {
        if (accountId && session.accountId !== accountId) return [];
        if (
          sourceMailbox &&
          session.mailboxId &&
          session.mailboxId !== sourceMailbox &&
          !(
            session.accountId === ownerId &&
            session.mailboxId === defaultMailboxId
          )
        )
          return [];
        const mailboxId = sourceMailbox ?? session.mailboxId;
        if (!mailboxId) return [];
        browserSessions.push({ ...session, mailboxId });
      } else {
        if (session.accountId !== accountId) return [];
        browserSessions.push(session);
      }
    }
    return [{ socket, session, index }];
  });
  if (clients.length === 0) return;

  // Recheck authorization before disclosing even the timing of an update.
  const now = Date.now();
  const [browser, runners] = await Promise.all([
    activeBrowserSessions(db, browserSessions, now),
    activeRunnerTokens(db, runnerIds, now),
  ]);
  if (
    scoped &&
    change.type === "items.workspace-changed" &&
    !(await workspaceItemReaders(db, change.workspaceId)).some(
      (reader) =>
        reader.accountId === accountId &&
        reader.accessRevision === change.accessRevision,
    )
  )
    return;
  if (
    isChatChannelChange(change) &&
    (!accountId ||
      !(await canReadConversation(db, changedChatChannel(change), accountId)))
  )
    return;
  for (const { socket, session, index } of clients) {
    const active =
      session &&
      ("runnerTokenId" in session
        ? runners.has(session.runnerTokenId)
        : !!session.accountId && browser.has(index));
    try {
      if (active) {
        // Attachments from before negotiation also need the inventory wakeup.
        if (scoped && "accountId" in session && !session.scopedItemChanges) {
          socket.send(itemSourcesChanged);
          if (change.type === "items.workspace-changed") continue;
        }
        socket.send(
          typeof change === "string" ? change : JSON.stringify(change),
        );
      } else if (
        !sourceMailbox ||
        !session ||
        "runnerTokenId" in session ||
        session.mailboxId === sourceMailbox
      )
        socket.close(1008, "Session ended");
    } catch {
      // A peer can disconnect while the broadcast is in flight.
    }
  }
};
