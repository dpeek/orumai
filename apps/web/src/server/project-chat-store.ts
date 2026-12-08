import type { D1Database } from "@cloudflare/workers-types";
import { instanceOwnerId } from "../auth-contract.ts";
import type { ChatHistory, PostChatMessage } from "../chat-contract.ts";
import {
  projectChatAssistantId,
  projectChatLeaseMs,
  runnerRepositoryName,
  type ProjectChatAction,
  type ProjectChatBatch,
  type ProjectChatBatchResult,
  type ProjectChatClaim,
  type ProjectChatState,
  type ProjectChatStatus,
} from "../project-chat-contract.ts";
import { listTaskProjects } from "./task-projects-store.ts";

const pending = "'queued', 'active', 'stopping', 'interrupted'";
const projectOwnership =
  "SELECT 1 FROM task_projects WHERE id = ?1 AND account_id = ?2";
type Revision = { branch: string | null; commit: string | null };
const revisionOf = (row: Revision | null | undefined) =>
  row?.branch && row.commit ? { branch: row.branch, commit: row.commit } : null;

export const listProjectChannels = async (db: D1Database, account: string) =>
  account === instanceOwnerId
    ? (await listTaskProjects(db, account))
        .filter(({ repositoryUrl }) => runnerRepositoryName(repositoryUrl))
        .map(({ id, name }) => ({ id, name, role: "project" as const }))
    : [];

export const canReadProjectChat = async (
  db: D1Database,
  id: string,
  account: string,
) => {
  if (account !== instanceOwnerId) return false;
  const project = await db
    .prepare(
      "SELECT repository_url AS repositoryUrl FROM task_projects WHERE id = ?1 AND account_id = ?2",
    )
    .bind(id, account)
    .first<{ repositoryUrl: string }>();
  return !!project && !!runnerRepositoryName(project.repositoryUrl);
};

export const canReadProjectAuthorPhoto = async (
  db: D1Database,
  id: string,
  account: string,
  key: string,
) =>
  (await canReadProjectChat(db, id, account)) &&
  (await db
    .prepare(
      `SELECT 1 FROM people
      WHERE account_id = ?2 AND photo = ?3
        AND EXISTS (SELECT 1 FROM project_chat_turns WHERE project_id = ?1 AND body <> '')`,
    )
    .bind(id, account, key)
    .first()) !== null;

export const nextProjectChat = async (
  db: D1Database,
  account: string,
  skip: readonly string[],
) => {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.repository_url AS repositoryUrl
    FROM project_chat_turns t JOIN task_projects p ON p.id = t.project_id
    WHERE t.status = 'queued' AND p.account_id = ?1
      AND p.id NOT IN (SELECT value FROM json_each(?2))
    ORDER BY t.sent_at, p.id`,
    )
    .bind(account, JSON.stringify(skip))
    .all<{ id: string; repositoryUrl: string }>();
  return results.find(({ repositoryUrl }) =>
    runnerRepositoryName(repositoryUrl),
  )?.id;
};

const expire = (db: D1Database, id: string, account: string, now: number) =>
  db
    .prepare(
      `UPDATE project_chat_turns
    SET status = CASE status WHEN 'stopping' THEN 'stopped' ELSE 'interrupted' END,
        lease_until = NULL
    WHERE project_id = ?1 AND EXISTS (${projectOwnership})
      AND status IN ('active', 'stopping') AND lease_until <= ?3`,
    )
    .bind(id, account, now);

const setSession = (
  db: D1Database,
  id: string,
  account: string,
  sessionId: string,
  refresh: boolean,
) =>
  db
    .prepare(
      `INSERT INTO project_chat_sessions (project_id, session_id, repository_url, branch)
    SELECT id, ?3, repository_url, base_branch FROM task_projects
    WHERE id = ?1 AND account_id = ?2
      AND NOT EXISTS (SELECT 1 FROM project_chat_turns WHERE project_id = ?1 AND status IN (${pending}))
    ON CONFLICT(project_id) DO ${
      refresh
        ? "UPDATE SET session_id = excluded.session_id, repository_url = excluded.repository_url, branch = excluded.branch"
        : "NOTHING"
    }
    RETURNING session_id`,
    )
    .bind(id, account, sessionId);

export const postProjectMessage = async (
  db: D1Database,
  id: string,
  account: string,
  input: typeof PostChatMessage.Type,
) => {
  const now = Date.now();
  const [, , inserted, existing] = await db.batch([
    expire(db, id, account, now),
    setSession(db, id, account, crypto.randomUUID(), false),
    db
      .prepare(
        `INSERT INTO project_chat_turns
      (project_id, sequence, request_id, session_id, body, sent_at, status)
      SELECT s.project_id,
        COALESCE((SELECT MAX(sequence) + 2 FROM project_chat_turns WHERE project_id = ?1), 1),
        ?3, s.session_id, ?4, ?5, 'queued'
      FROM project_chat_sessions s
      WHERE s.project_id = ?1 AND EXISTS (${projectOwnership})
        AND NOT EXISTS (SELECT 1 FROM project_chat_turns WHERE project_id = ?1 AND status IN (${pending}))
      ON CONFLICT (project_id, request_id) DO NOTHING RETURNING sequence`,
      )
      .bind(id, account, input.requestId, input.body, now),
    db
      .prepare(
        `SELECT sequence FROM project_chat_turns
      WHERE project_id = ?1 AND EXISTS (${projectOwnership}) AND request_id = ?3`,
      )
      .bind(id, account, input.requestId),
  ]);
  return inserted!.results.length
    ? "queued"
    : existing!.results.length
      ? "saved"
      : "busy";
};

export const readProjectHistory = async (
  db: D1Database,
  id: string,
  account: string,
  cursor: string | null,
  ascending: boolean,
  pageSize: number,
): Promise<typeof ChatHistory.Type> => {
  const [, page, state, inspected] = await db.batch<
    (typeof ChatHistory.Type.messages)[number] &
      Revision &
      NonNullable<typeof ProjectChatState.Type.turn>
  >([
    expire(db, id, account, Date.now()),
    db
      .prepare(
        `WITH messages AS (
      SELECT t.sequence, ?2 AS authorId, p.name AS authorName, p.photo AS authorPhoto,
        (SELECT value FROM oneapp_auth_identifiers
         WHERE subject_id = ?2 AND namespace = 'email' AND active = 1
         ORDER BY value LIMIT 1) AS authorEmail,
        t.body, t.sent_at AS sentAt, NULL AS branch, NULL AS "commit"
      FROM project_chat_turns t LEFT JOIN people p ON p.account_id = ?2
      WHERE t.project_id = ?1 AND t.body <> ''
      UNION ALL
      SELECT sequence + 1, ?5, 'Oru', NULL, NULL,
        reply, replied_at, branch, commit_sha
      FROM project_chat_turns WHERE project_id = ?1 AND status = 'completed' AND body <> ''
    ) SELECT * FROM messages
    WHERE EXISTS (${projectOwnership}) AND ${ascending ? "sequence > ?3" : "(?3 IS NULL OR sequence < ?3)"}
    ORDER BY sequence ${ascending ? "ASC" : "DESC"} LIMIT ?4`,
      )
      .bind(
        id,
        account,
        cursor === null ? null : Number(cursor),
        pageSize + 1,
        projectChatAssistantId,
      ),
    db
      .prepare(
        `SELECT sequence, status, activity, reply FROM project_chat_turns
      WHERE project_id = ?1 AND EXISTS (${projectOwnership})
        AND session_id = (SELECT session_id FROM project_chat_sessions WHERE project_id = ?1)
      ORDER BY sequence DESC LIMIT 1`,
      )
      .bind(id, account),
    db
      .prepare(
        `SELECT branch, commit_sha AS "commit" FROM project_chat_turns
      WHERE project_id = ?1 AND EXISTS (${projectOwnership}) AND commit_sha IS NOT NULL
        AND session_id = (SELECT session_id FROM project_chat_sessions WHERE project_id = ?1)
      ORDER BY sequence DESC LIMIT 1`,
      )
      .bind(id, account),
  ]);
  const messages = page!.results
    .slice(0, pageSize)
    .map(({ branch, commit, ...message }) => {
      const revision = revisionOf({ branch, commit });
      return revision ? { ...message, revision } : message;
    });
  if (!ascending) messages.reverse();
  const turn = state!.results[0];
  return {
    messages,
    hasMore: page!.results.length > pageSize,
    project: {
      revision: revisionOf(inspected!.results[0]),
      turn: !turn || turn.status === "completed" ? null : turn,
    },
  };
};

export const changeProjectChat = async (
  db: D1Database,
  id: string,
  account: string,
  input: typeof ProjectChatAction.Type,
) => {
  if (input.action === "refresh") {
    const sessionId = crypto.randomUUID();
    const now = Date.now();
    const [, , , refreshed] = await db.batch([
      expire(db, id, account, now),
      db
        .prepare(
          `UPDATE project_chat_turns SET status = 'cancelled', reply = ''
        WHERE project_id = ?1 AND EXISTS (${projectOwnership}) AND status = 'interrupted'`,
        )
        .bind(id, account),
      setSession(db, id, account, sessionId, true),
      db
        .prepare(
          `INSERT INTO project_chat_turns
        (project_id, sequence, request_id, session_id, body, sent_at, status)
        SELECT project_id, COALESCE((SELECT MAX(sequence) + 2 FROM project_chat_turns WHERE project_id = ?1), 1),
          ?3, session_id, '', ?4, 'queued'
        FROM project_chat_sessions
        WHERE project_id = ?1 AND EXISTS (${projectOwnership}) AND session_id = ?3
        RETURNING sequence`,
        )
        .bind(id, account, sessionId, now),
    ]);
    return refreshed!.results.length > 0;
  }
  const transitions = {
    cancel: ["cancelled", "'queued', 'interrupted'"],
    stop: ["stopping", "'active'"],
    retry: ["queued", "'interrupted'"],
  } as const;
  const [status, allowed] = transitions[input.action];
  const [, changed] = await db.batch([
    expire(db, id, account, Date.now()),
    db
      .prepare(
        `UPDATE project_chat_turns
      SET status = ?4, reply = CASE WHEN ?4 = 'stopping' THEN reply ELSE '' END,
          activity = NULL
      WHERE project_id = ?1 AND EXISTS (${projectOwnership})
        AND sequence = ?3 AND status IN (${allowed}) RETURNING sequence`,
      )
      .bind(id, account, input.sequence, status),
  ]);
  return changed!.results.length > 0;
};

export const claimProjectChat = async (
  db: D1Database,
  id: string,
  account: string,
  tokenId: string,
): Promise<typeof ProjectChatClaim.Type | null> => {
  const now = Date.now();
  const leaseId = crypto.randomUUID();
  const [, claimed, config, previous, inspected] = await db.batch<
    {
      sequence: number;
      body: string;
      sessionId: string;
      name: string;
      repositoryUrl: string;
      baseBranch: string;
    } & Revision
  >([
    expire(db, id, account, now),
    db
      .prepare(
        `UPDATE project_chat_turns
      SET status = 'active', lease_id = ?3, lease_token_id = ?4, lease_until = ?5, activity = 'Preparing repository'
      WHERE project_id = ?1 AND EXISTS (${projectOwnership}) AND status = 'queued'
      RETURNING sequence, body, session_id AS sessionId`,
      )
      .bind(id, account, leaseId, tokenId, now + projectChatLeaseMs),
    db
      .prepare(
        `SELECT p.name, s.repository_url AS repositoryUrl, s.branch AS baseBranch
      FROM project_chat_sessions s JOIN task_projects p ON p.id = s.project_id
      WHERE p.id = ?1 AND p.account_id = ?2`,
      )
      .bind(id, account),
    db
      .prepare(
        `SELECT t.sequence FROM project_chat_turns t JOIN project_chat_sessions s
      ON s.project_id = t.project_id AND s.session_id = t.session_id
      WHERE t.project_id = ?1 AND EXISTS (${projectOwnership}) AND t.status = 'completed' AND t.body <> ''
      ORDER BY t.sequence DESC LIMIT 1`,
      )
      .bind(id, account),
    db
      .prepare(
        `SELECT t.branch, t.commit_sha AS "commit" FROM project_chat_turns t JOIN project_chat_sessions s
      ON s.project_id = t.project_id AND s.session_id = t.session_id
      WHERE t.project_id = ?1 AND EXISTS (${projectOwnership}) AND t.commit_sha IS NOT NULL
      ORDER BY t.sequence DESC LIMIT 1`,
      )
      .bind(id, account),
  ]);
  const turn = claimed!.results[0];
  const project = config!.results[0];
  return turn && project
    ? {
        ...turn,
        leaseId,
        project: {
          id,
          name: project.name,
          repositoryUrl: project.repositoryUrl,
          baseBranch: project.baseBranch,
        },
        previousSequence: previous!.results[0]?.sequence ?? null,
        revision: revisionOf(inspected!.results[0]),
      }
    : null;
};

export const updateProjectChat = async (
  db: D1Database,
  account: string,
  tokenId: string,
  input: typeof ProjectChatBatch.Type,
): Promise<{
  result: typeof ProjectChatBatchResult.Type;
  changed: boolean;
}> => {
  const now = Date.now();
  const check = `project_id = ?1 AND EXISTS (${projectOwnership}) AND sequence = ?3
    AND lease_id = ?4 AND lease_token_id = ?5 AND lease_until > ?6`;
  if (input.outcome === "running") {
    const changed = await db
      .prepare(
        `UPDATE project_chat_turns
      SET reply = ?7, activity = ?8, branch = COALESCE(branch, ?9), commit_sha = COALESCE(commit_sha, ?10),
          lease_until = ?11
      WHERE ${check} AND status = 'active'
        AND (reply <> ?7 OR activity IS NOT ?8 OR (commit_sha IS NULL AND ?10 IS NOT NULL))
      RETURNING status`,
      )
      .bind(
        input.projectId,
        account,
        input.sequence,
        input.leaseId,
        tokenId,
        now,
        input.reply,
        input.activity,
        input.revision?.branch ?? null,
        input.revision?.commit ?? null,
        now + projectChatLeaseMs,
      )
      .first();
    if (changed) return { result: "continue", changed: true };
    const heartbeat = await db
      .prepare(
        `UPDATE project_chat_turns
      SET lease_until = ?7 WHERE ${check} AND status IN ('active', 'stopping') RETURNING status`,
      )
      .bind(
        input.projectId,
        account,
        input.sequence,
        input.leaseId,
        tokenId,
        now,
        now + projectChatLeaseMs,
      )
      .first<{ status: typeof ProjectChatStatus.Type }>();
    return {
      result:
        heartbeat?.status === "stopping"
          ? "stop"
          : heartbeat
            ? "continue"
            : "closed",
      changed: false,
    };
  }
  const completed = input.outcome === "completed" && !!input.revision;
  const changed = await db
    .prepare(
      `UPDATE project_chat_turns SET
      status = CASE WHEN status = 'stopping' OR ?7 = 'stopped' THEN 'stopped'
        WHEN ?8 AND (body = '' OR length(trim(?9)) > 0) THEN 'completed' ELSE 'interrupted' END,
      reply = CASE WHEN status = 'active' AND ?8 THEN ?9 ELSE '' END,
      replied_at = CASE WHEN status = 'active' AND ?8 THEN ?6 ELSE NULL END,
      branch = COALESCE(branch, ?10), commit_sha = COALESCE(commit_sha, ?11),
      activity = NULL, lease_until = NULL
    WHERE ${check} AND status IN ('active', 'stopping') RETURNING status`,
    )
    .bind(
      input.projectId,
      account,
      input.sequence,
      input.leaseId,
      tokenId,
      now,
      input.outcome,
      Number(completed),
      input.reply,
      input.revision?.branch ?? null,
      input.revision?.commit ?? null,
    )
    .first();
  return { result: "closed", changed: !!changed };
};
