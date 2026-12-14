import {
  taskProjectionSource,
  tasksCoverAccount,
  validTask,
} from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import { countAudit } from "./audit-counts.ts";

// Count live leases at audit time. A pending legacy delivery may remain even
// after the last task has been deleted. An absent counter means version 0.
const audit = `WITH owners(account_id) AS (
  SELECT account_id FROM tasks
  UNION SELECT account_id FROM items WHERE kind = 'task'
  UNION SELECT account_id FROM task_changes
), projections AS (
  SELECT i.id IS NULL AS missingItem, c.id IS NULL AS missingKey,
    ${validItemId("t.item_id")} AS validId, ${validTask} AS validMetadata
  ${taskProjectionSource}
)
SELECT count(*) AS accounts,
  (SELECT count(*) FROM tasks) AS tasks,
  (SELECT count(*) FROM items WHERE kind = 'task') AS items,
  (SELECT count(*) FROM task_runs) AS runs,
  (SELECT count(*) FROM task_runs WHERE expires_at > unixepoch('subsec') * 1000) AS activeRuns,
  count(*) FILTER (WHERE NOT (${tasksCoverAccount("owners.account_id")})) AS incompleteAccounts,
  (SELECT count(*) FROM projections WHERE missingItem) AS missingItems,
  (SELECT count(*) FROM items i WHERE i.kind = 'task' AND NOT EXISTS (
    SELECT 1 FROM tasks t WHERE t.account_id = i.account_id AND t.item_id = i.id
  )) AS orphanItems,
  (SELECT count(*) FROM projections WHERE NOT missingItem AND missingKey) AS missingItemKeys,
  (SELECT count(*) FROM projections WHERE NOT validId) AS legacyIds,
  (SELECT count(*) FROM projections WHERE NOT missingItem AND NOT validMetadata) AS invalidMetadata,
  count(*) FILTER (WHERE tc.account_id IS NULL) AS missingCounters,
  count(*) FILTER (WHERE tc.account_id IS NOT NULL AND (
    typeof(tc.version) <> 'integer' OR tc.version NOT BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
    OR typeof(tc.projected_version) <> 'integer' OR tc.projected_version NOT BETWEEN 0 AND tc.version
  )) AS invalidCounters,
  count(*) FILTER (WHERE tc.projected_version < tc.version) AS pendingProjections
FROM owners LEFT JOIN task_changes tc ON tc.account_id = owners.account_id;`;

export const tasksAudit = countAudit(
  audit,
  ["accounts", "tasks", "items", "runs", "activeRuns", "missingCounters"],
  [
    "incompleteAccounts",
    "missingItems",
    "orphanItems",
    "missingItemKeys",
    "legacyIds",
    "invalidMetadata",
    "invalidCounters",
    "pendingProjections",
  ],
);
export const auditTasks = tasksAudit.read;

if (import.meta.main) tasksAudit.run();
