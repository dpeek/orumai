import type { D1Database } from "@cloudflare/workers-types";
import type { CreationScope } from "./creation-destination.ts";
import { accountSoup, workspaceSoup } from "./soup-scope.ts";

// Strings are authenticated legacy callers. A workspace-qualified caller
// must supply the acting account separately from the workspace identity.
export type ContentScope =
  | string
  | { workspaceId: string; accountId: string; guard?: CreationScope["guard"] };

export const resolveContentScope = async (
  db: D1Database,
  scope: ContentScope,
) => {
  const accountId = typeof scope === "string" ? scope : scope.accountId;
  const requested = typeof scope === "string" ? null : scope.workspaceId;
  const row = await db
    .prepare(
      `SELECT t.id, m.account_id AS initialAccount
       FROM accounts a JOIN teams t ON t.owner_id = a.id
       LEFT JOIN account_initial_workspaces m ON m.workspace_id = t.id
       WHERE a.id = ?1 AND a.active = 1
         AND (m.account_id = ?1 OR m.account_id IS NULL)
         AND (t.id = ?2 OR (?2 IS NULL AND m.account_id = ?1))`,
    )
    .bind(accountId, requested)
    .first<{ id: string; initialAccount: string | null }>();
  if (!row) throw new Error("Workspace unavailable");
  return {
    ...(row.initialAccount === null ? workspaceSoup : accountSoup),
    id: row.initialAccount ?? row.id,
    workspaceId: row.id,
    accountId,
    guard: typeof scope === "string" ? undefined : scope.guard,
  };
};

export type ResolvedContentScope = Awaited<
  ReturnType<typeof resolveContentScope>
>;

// Include in the statement that uses the workspace, including the
// transaction that publishes an item after an asynchronous object put.
export const contentOwner = (workspace: string, actor: string) => `EXISTS (
  SELECT 1 FROM teams t JOIN accounts a ON a.id = t.owner_id AND a.active = 1
  WHERE t.id = ${workspace} AND t.owner_id = ${actor}
)`;

export const contentWriteGuard = (
  scope: ResolvedContentScope,
  actor: string,
) =>
  scope.column === "account_id"
    ? contentOwner(
        "(SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?1)",
        actor,
      )
    : contentOwner("?1", actor);

export const contentCreationGuard = (scope: ResolvedContentScope) =>
  scope.guard?.() ?? { sql: "1", bindings: [] };
