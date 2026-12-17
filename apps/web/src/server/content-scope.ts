import type { D1Database } from "@cloudflare/workers-types";
import type { CreationScope } from "./creation-destination.ts";
import { accountSoup, workspaceSoup } from "./soup-scope.ts";
import { workspaceContentAccess } from "./workspace-access.ts";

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
  const guard = typeof scope === "string" ? undefined : scope.guard;
  const row = await db
    .prepare(
      `SELECT t.id, m.account_id AS initialAccount, t.owner_id = a.id AS owned
       FROM accounts a JOIN teams t ON ${workspaceContentAccess("t.id", "a.id", guard !== undefined)}
       LEFT JOIN account_initial_workspaces m ON m.workspace_id = t.id
       WHERE a.id = ?1 AND a.active = 1
         AND (m.account_id = ?1 OR m.account_id IS NULL)
         AND (t.id = ?2 OR (?2 IS NULL AND m.account_id = ?1))`,
    )
    .bind(accountId, requested)
    .first<{ id: string; initialAccount: string | null; owned: number }>();
  if (!row) throw new Error("Workspace unavailable");
  return {
    ...(row.initialAccount === null ? workspaceSoup : accountSoup),
    id: row.initialAccount ?? row.id,
    workspaceId: row.id,
    accountId,
    owned: Boolean(row.owned),
    guard,
  };
};

export type ResolvedContentScope = Awaited<
  ReturnType<typeof resolveContentScope>
>;

// Include in the statement that uses the workspace, including the
// transaction that publishes an item after an asynchronous object put.
export const contentWriteGuard = (scope: ResolvedContentScope, actor: string) =>
  workspaceContentAccess(
    scope.column === "account_id"
      ? "(SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?1)"
      : "?1",
    actor,
    scope.guard !== undefined,
  );

export const contentCreationGuard = (scope: ResolvedContentScope) =>
  scope.guard?.() ?? { sql: "1", bindings: [] };
