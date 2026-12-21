import type { D1Database } from "@cloudflare/workers-types";
import type { Tag } from "../items-contract.ts";
import type { TaskAttachment } from "../task-attachment-contract.ts";
import { taskImageIds } from "../task-image-markdown.ts";
import type { Project } from "../task-projects-contract.ts";
import {
  type DependencyEdit,
  type DependencyProblem,
  dependencyProblem,
  dependencyStatements,
} from "./item-relations-store.ts";
import {
  claimed,
  claimedIn,
  deleteTags,
  incrementItemVersion,
  insertTags,
  itemTagIdsColumn,
  itemVersionStatement,
  tagCatalog,
  tagPageStatement,
  tagsAreAvailable,
  tagsByIdsStatement,
  validItemId,
} from "./items-store.ts";
import {
  defaultTaskStatus,
  type Task,
  type TaskCreate,
  type TaskUpdate,
  type WorkspaceActor,
} from "../tasks-contract.ts";
import {
  type TaskPage,
  type TaskPageRequest,
  taskPageByteLimit,
} from "../task-page-contract.ts";
import {
  commitDraftImages,
  draftImagesAvailable,
  reconcileTaskImages,
  taskAttachmentsByIdsStatement,
} from "./task-attachments-store.ts";
import {
  projectIsAvailable,
  projectsByIdsStatement,
  runnerProject,
  taskEditorScope,
  type TaskEditorScope,
} from "./task-projects-store.ts";
import type { ContentScope } from "./content-scope.ts";
import type { CreationScope } from "./creation-destination.ts";
import { runnerApprovalEligible } from "./task-authorization.ts";
import {
  accountSoup,
  initialSoup,
  initialWorkspace,
  scopedSoup,
  workspaceSoup,
} from "./soup-scope.ts";

type TaskSummary = Omit<Task, "description">;
type TaskRow<T extends TaskSummary = Task> = Omit<
  T,
  "tagIds" | "latestRun" | "authorName"
> & {
  tagIds: string;
  latestRun: string | null;
  authorName: string | null;
};
// Public fields only. Both the item feed and the Tasks API use this
// expression with task_runs r scoped by account and task.
export const latestRunExpression = `CASE WHEN r.id IS NOT NULL THEN json_patch(json_object(
      'id', r.id, 'phase', r.phase, 'startedAt', r.started_at,
      'updatedAt', r.updated_at, 'expiresAt', r.expires_at,
      'finishedAt', r.finished_at, 'outcome', r.outcome, 'summary', r.summary,
      'reason', r.reason,
      'deploymentUrl', CASE WHEN r.outcome IS NOT 'published' THEN r.deployment_url END
    ), CASE WHEN r.outcome = 'published'
      THEN json_object('reviewUrl', r.deployment_url)
      ELSE '{}' END
    ) END`;
const taskColumns = `
  i.id, i.title, i.revision, i.created_at AS createdAt,
    i.updated_at AS updatedAt, t.status, t.priority, t.due_on AS dueOn,
    t.author, t.author_name AS authorName, t.assignee, t.project_id AS projectId,
    ${latestRunExpression} AS latestRun,
    ${itemTagIdsColumn}`;
const taskSource = `
  FROM items i JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
  LEFT JOIN task_runs r ON r.account_id = i.account_id AND r.task_id = i.id
  WHERE i.account_id = ?1 AND i.kind = 'task'`;
const taskSoup = initialSoup("items", "tasks", "task_runs", "item_tags");
const taskProjection = `WITH ${taskSoup} SELECT ${taskColumns}, t.description ${taskSource}`;
const taskOrder = "ORDER BY i.updated_at DESC, i.id DESC";

const workspaceTaskSoup = `granted AS (SELECT ?1 AS workspaceId, NULL AS initialAccount),
  ${scopedSoup("items", "tasks", "task_runs", "item_tags")}`;
const versionedTaskStatement = (
  db: D1Database,
  scope: Pick<TaskEditorScope, "prefix" | "id" | "access">,
  id: string,
) => {
  const { prefix, access } = scope;
  const version = prefix
    ? "SELECT max(version) FROM workspace_item_changes WHERE workspace_id = ?1"
    : "SELECT version FROM task_changes WHERE account_id = ?1";
  return db
    .prepare(
      `WITH ${prefix ? workspaceTaskSoup : taskSoup}
       SELECT ${taskColumns}, t.description, coalesce((${version}), 0) AS version
       ${taskSource} AND i.id = ?2 AND ${access.sql}`,
    )
    .bind(scope.id, id, ...access.bindings);
};

const versionStatement = (db: D1Database, account: string) =>
  itemVersionStatement(db, "task", account);

export const incrementTaskVersion = (db: D1Database, condition: string) =>
  incrementItemVersion(db, "task", condition);

const recordTaskChange = (
  db: D1Database,
  account: string,
  id: string,
  revision: string,
) => incrementTaskVersion(db, claimed).bind(account, id, revision);

const decodeTask = <T extends TaskRow<TaskSummary>>({
  tagIds,
  latestRun,
  authorName,
  ...fields
}: T) => ({
  ...fields,
  ...(authorName ? { authorName } : {}),
  tagIds: JSON.parse(tagIds) as readonly string[],
  latestRun:
    latestRun === null ? null : (JSON.parse(latestRun) as Task["latestRun"]),
});

export const getTask = async (
  db: D1Database,
  source: ContentScope,
  id: string,
) => {
  const scope = await taskEditorScope(db, source);
  const row = await versionedTaskStatement(db, scope, id).first<
    TaskRow & { version: number }
  >();
  if (!row) return null;
  const { version: _, ...task } = row;
  return decodeTask(task);
};

export const resolveTaskRelations = async <T extends TaskSummary>(
  db: D1Database,
  account: string,
  tasks: readonly T[],
) => {
  if (!tasks.length) return [];
  const projectIds = new Set<string>();
  const tagIds = new Set<string>();
  for (const task of tasks) {
    if (task.projectId) projectIds.add(task.projectId);
    for (const id of task.tagIds) tagIds.add(id);
  }
  type AttachmentRow = TaskAttachment & { taskId: string };
  const [projectRows, tagRows, attachmentRows] = await db.batch<
    Project | Tag | AttachmentRow
  >([
    projectsByIdsStatement(db, account, [...projectIds]),
    tagsByIdsStatement(db, account, [...tagIds]),
    taskAttachmentsByIdsStatement(
      db,
      account,
      tasks.map(({ id }) => id),
    ),
  ]);
  const projects = new Map(
    (projectRows!.results as Project[]).map((project) => [project.id, project]),
  );
  const tags = new Map((tagRows!.results as Tag[]).map((tag) => [tag.id, tag]));
  const attachments = Map.groupBy(
    attachmentRows!.results as AttachmentRow[],
    ({ taskId }) => taskId,
  );
  return tasks.map(({ projectId, tagIds, ...task }) => ({
    ...task,
    project: projectId ? (projects.get(projectId) ?? null) : null,
    tags: tagIds.flatMap((id) => {
      const tag = tags.get(id);
      return tag ? [tag] : [];
    }),
    attachments: (attachments.get(task.id) ?? []).map(
      ({ taskId, ...attachment }) => attachment,
    ),
  }));
};

export const taskVersion = async (db: D1Database, account: string) =>
  (await versionStatement(db, account).first<number>("version")) ?? 0;

export const taskIndex = async (
  db: D1Database,
  account: string,
  assignee?: Task["assignee"],
) => {
  const filter = assignee === undefined ? "" : "AND t.assignee IS ?2";
  const [taskRows, tagRows, versionRows] = await db.batch<
    TaskRow | Tag | { version: number }
  >([
    db
      .prepare(`${taskProjection} ${filter} ${taskOrder}`)
      .bind(...(assignee === undefined ? [account] : [account, assignee])),
    tagCatalog(db, account),
    versionStatement(db, account),
  ]);
  return {
    tasks: (taskRows!.results as TaskRow[]).map(decodeTask),
    tags: tagRows!.results as Tag[],
    version:
      (versionRows!.results[0] as { version: number } | undefined)?.version ??
      0,
  };
};

const taskPageRows = 32;
const encoder = new TextEncoder();
const bytes = (value: unknown) =>
  encoder.encode(JSON.stringify(value)).byteLength;

const fitPage = <Row, Value>(
  page: TaskPage,
  entries: Value[],
  rows: readonly Row[],
  decode: (row: Row) => Value,
  cursor: (row: Row) => NonNullable<TaskPage["next"]>,
): TaskPage => {
  let entriesSize = 0;
  let next = page.next;
  for (const row of rows.slice(0, taskPageRows)) {
    const entry = decode(row);
    const size = entriesSize + bytes(entry) + (entries.length ? 1 : 0);
    const after = entries.length + 1 < rows.length ? cursor(row) : page.next;
    if (
      bytes({ ...page, tasks: [], tags: [], next: after }) + size >
      taskPageByteLimit
    ) {
      if (!entries.length)
        throw new Error("Task collection record exceeds page size");
      break;
    }
    entries.push(entry);
    entriesSize = size;
    next = after;
  }
  return { ...page, next };
};

// The version and rows come from the same D1 transaction. A cursor can only
// continue at that version, including across the boundary from tasks to tags.
export const taskPage = async (
  db: D1Database,
  account: string,
  continuation?: typeof TaskPageRequest.Type,
): Promise<TaskPage | null> => {
  const after = continuation?.after;
  const limit = taskPageRows + 1;
  const statement =
    after?._tag === "Tags"
      ? tagPageStatement(db, account, after.nameKey, limit)
      : db
          .prepare(
            `${taskProjection} ${after ? "AND (i.updated_at, i.id) < (?3, ?4)" : ""}
           ${taskOrder} LIMIT ?2`,
          )
          .bind(
            ...(after
              ? [account, limit, after.updatedAt, after.id]
              : [account, limit]),
          );
  type TagRow = Tag & { nameKey: string };
  const [versions, rows] = await db.batch<
    { version: number } | TaskRow | TagRow
  >([versionStatement(db, account), statement]);
  const version =
    (versions!.results[0] as { version: number } | undefined)?.version ?? 0;
  if (continuation && continuation.version !== version) return null;

  const tasks: Task[] = [];
  const tags: Tag[] = [];
  if (after?._tag === "Tags")
    return fitPage(
      { version, tasks, tags, next: null },
      tags,
      rows!.results as TagRow[],
      ({ id, name }) => ({ id, name }),
      ({ nameKey }) => ({ _tag: "Tags", nameKey }),
    );
  return fitPage(
    { version, tasks, tags, next: { _tag: "Tags", nameKey: null } },
    tasks,
    rows!.results as TaskRow[],
    decodeTask,
    ({ updatedAt, id }) => ({ _tag: "Tasks", updatedAt, id }),
  );
};

// Walk through completed tasks too, since an indirect prerequisite may reopen.
const taskIsUnblockedIn = (prefix: "main." | "workspace_", scope: string) =>
  `NOT EXISTS (
    WITH RECURSIVE prerequisites(id) AS (
      SELECT target_id FROM ${prefix}item_edges
      WHERE ${scope} AND source_id = t.item_id AND kind = 'dependency'
      UNION
      SELECT e.target_id FROM prerequisites p JOIN ${prefix}item_edges e
        ON e.${scope} AND e.source_id = p.id AND e.kind = 'dependency'
    )
    SELECT 1 FROM prerequisites p LEFT JOIN ${prefix}tasks required
      ON required.${scope} AND required.item_id = p.id
    WHERE required.status IS NOT 'completed'
  )`;

const taskIsUnblocked = taskIsUnblockedIn(
  "workspace_",
  `workspace_id = (${initialWorkspace})`,
);
export const runnerTaskIsUnblocked = `${taskIsUnblocked} AND ${taskIsUnblockedIn("main.", "account_id = ?1")}`;

export const runnerReadyTag = (taskId: string, tagId?: string) =>
  `EXISTS (SELECT 1 FROM main.item_tags it JOIN main.tags tag
    ON tag.account_id = it.account_id AND tag.id = it.tag_id
    WHERE it.account_id = ?1 AND it.item_id = ${taskId}
      AND tag.name_key = 'ready'${tagId ? ` AND it.tag_id = ${tagId}` : ""})`;

// Requires the workspace task and item as t and i, in the owner's initial
// workspace. The queue and automatic planning use the same eligibility test.
export const runnerQueueEligible = (supportsApprovals: boolean, now: string) =>
  `t.status = 'not-started' AND i.kind = 'task' AND ${validItemId("i.id")}
    AND EXISTS (SELECT 1 FROM main.tasks original
      JOIN main.items original_item ON original_item.account_id = original.account_id
        AND original_item.id = original.item_id
      WHERE original.account_id = ?1 AND original.item_id = t.item_id
        AND original_item.kind = 'task' AND original_item.revision = i.revision AND original_item.title = i.title
        AND original.status = t.status AND original.assignee IS t.assignee
        AND original.description = t.description
        AND original.project_id = t.project_id AND ${runnerProject("t.project_id")}
        AND (original.assignee = 'oru' OR ${runnerReadyTag("i.id")}))
    AND ${runnerTaskIsUnblocked} AND ${runnerApprovalEligible(supportsApprovals)}
    AND NOT EXISTS (SELECT 1 FROM task_claim_failures f
      WHERE f.account_id = ?1 AND f.task_id = i.id AND f.revision = i.revision AND f.retry_at > ${now})`;

type TaskFilters = {
  query?: string | undefined;
  status?: "active" | "all" | Task["status"] | undefined;
  priority?: Task["priority"] | undefined;
  assignee?: Task["assignee"] | undefined;
  projectId?: Task["projectId"];
  tagId?: string | undefined;
  unblockedOnly?: boolean | undefined;
  runnerQueue?: boolean;
  approvalProtocol?: 1 | undefined;
  dueOnOrAfter?: string | undefined;
  dueOnOrBefore?: string | undefined;
  limit: number;
  offset: number;
};

export const listTasks = async (
  db: D1Database,
  account: string,
  {
    query,
    status = "active",
    priority,
    assignee,
    projectId,
    tagId,
    unblockedOnly,
    runnerQueue,
    approvalProtocol,
    dueOnOrAfter,
    dueOnOrBefore,
    limit,
    offset,
  }: TaskFilters,
) => {
  const filters: string[] = [];
  const parameters: Array<string | number | null> = [account];
  const filter = (sql: string, parameter: string | number | null) => {
    filters.push(sql);
    parameters.push(parameter);
  };
  if (query) filter("instr(lower(i.title), lower(?)) > 0", query);
  if (status === "active")
    filters.push("t.status NOT IN ('completed', 'canceled')");
  else if (status !== "all") filter("t.status = ?", status);
  if (priority !== undefined) filter("t.priority IS ?", priority);
  if (assignee !== undefined) filter("t.assignee IS ?", assignee);
  if (projectId !== undefined)
    filter(
      `t.project_id IS ? AND ${projectIsAvailable("t.project_id")}`,
      projectId,
    );
  if (tagId)
    filter(
      runnerQueue
        ? runnerReadyTag("i.id", "?")
        : "EXISTS (SELECT 1 FROM item_tags WHERE account_id = i.account_id AND item_id = i.id AND tag_id = ?)",
      tagId,
    );
  if (dueOnOrAfter) filter("t.due_on >= ?", dueOnOrAfter);
  if (dueOnOrBefore) filter("t.due_on <= ?", dueOnOrBefore);
  if (runnerQueue)
    filter(runnerQueueEligible(approvalProtocol === 1, "?"), Date.now());
  else if (unblockedOnly) filters.push(taskIsUnblocked);
  const conditions = filters.map((clause) => `AND ${clause}`).join("\n");
  const { results } = await db
    .prepare(
      `WITH ${taskSoup} SELECT ${taskColumns} ${taskSource} ${conditions} ${taskOrder} LIMIT ? OFFSET ?`,
    )
    .bind(...parameters, limit, offset)
    .all<TaskRow<TaskSummary>>();
  return results.map(decodeTask);
};

// Approval and manual creation share the same item, mirror and change writes.
// The caller must execute every statement in the same batch as the guard.
export const taskCreation = (
  db: D1Database,
  { accountId: account, kind: author }: WorkspaceActor,
  {
    id,
    title,
    description = "",
    status = defaultTaskStatus,
    priority = null,
    dueOn = null,
    tagIds = [],
    assignee = author,
    projectId = null,
    prerequisiteFor,
  }: typeof TaskCreate.Type,
  now: number,
  destination?: CreationScope,
  guard = destination?.guard() ?? { sql: "1", bindings: [] },
) => {
  const revision = crypto.randomUUID();
  const ids = JSON.stringify([...new Set(tagIds)]);
  const images = [...taskImageIds(description, id)];
  const tables =
    destination && !destination.initial ? workspaceSoup : accountSoup;
  const { prefix, column } = tables;
  const scope = prefix ? destination!.workspaceId : account;
  const authorKind = destination?.owner === false ? "contributor" : author;
  if (
    prerequisiteFor === id ||
    (prefix && (images.length || assignee === "oru"))
  )
    return null;
  const statements = [
    db
      .prepare(
        `INSERT INTO ${prefix}items (${column}, id, kind, title, revision, created_at, updated_at)
         SELECT ?1, ?2, 'task', ?3, ?4, ?5, ?5 WHERE ${tagsAreAvailable("?6", tables)}
           AND ${
             prefix
               ? "json_array_length(?7) = 0 AND ?8 = 'owner' AND (?9 IS NULL OR EXISTS (SELECT 1 FROM workspace_task_projects WHERE workspace_id = ?1 AND id = ?9))"
               : `${draftImagesAvailable("?7", "?8", "?5")} AND ${projectIsAvailable("?9")}`
           }
           AND ${guard.sql}
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        scope,
        id,
        title,
        revision,
        now,
        ids,
        JSON.stringify(images),
        author,
        projectId,
        ...guard.bindings,
      ),
    db
      .prepare(
        `INSERT INTO ${prefix}tasks (${column}, item_id, description, status, priority, due_on, author, assignee, project_id${prefix ? ", author_account_id" : ""})
         SELECT ?1, ?2, ?4, ?5, ?6, ?7, ?8, ?9, ?10${prefix ? ", ?11" : ""} WHERE ${claimedIn(tables)}`,
      )
      .bind(
        scope,
        id,
        revision,
        description,
        status,
        priority,
        dueOn,
        authorKind,
        assignee,
        projectId,
        ...(prefix ? [account] : []),
      ),
    db
      .prepare(
        `INSERT INTO ${prefix}item_tags (${column}, item_id, tag_id)
         SELECT ?1, ?2, value FROM json_each(?4) WHERE ${claimedIn(tables)}`,
      )
      .bind(scope, id, revision, ids),
    ...(prerequisiteFor
      ? [
          db
            .prepare(
              `INSERT INTO ${prefix}item_edges (${column}, kind, source_id, target_id)
           SELECT ?1, 'dependency', ?4, ?2 WHERE ${claimedIn(tables)}`,
            )
            .bind(scope, id, revision, prerequisiteFor),
        ]
      : []),
    ...(prefix
      ? []
      : [
          ...commitDraftImages(db, account, id, revision, images),
          recordTaskChange(db, account, id, revision),
        ]),
  ];
  return { revision, statements, scope, prefix, column, guard };
};

export const createTask = async (
  db: D1Database,
  actor: WorkspaceActor,
  input: typeof TaskCreate.Type,
  now: number,
  destination?: CreationScope,
) => {
  const creation = taskCreation(db, actor, input, now, destination);
  if (!creation) return { changed: false, task: null, version: 0 };
  const { id, prerequisiteFor } = input;
  const { revision, statements, scope, prefix, column, guard } = creation;
  const writes = await db.batch<TaskRow & { version: number }>([
    ...statements,
    versionedTaskStatement(db, { id: scope, prefix, access: guard }, id),
  ]);
  const row = writes.at(-1)!.results[0];
  if (
    !row ||
    (destination &&
      !writes[0]!.meta.changes &&
      !(await db
        .prepare(`SELECT 1 WHERE ${guard.sql}`)
        .bind(...guard.bindings)
        .first()))
  )
    return { changed: false, task: null, version: 0 };
  if (
    prerequisiteFor &&
    !writes[0]!.meta.changes &&
    !(await db
      .prepare(
        `SELECT 1 FROM ${prefix}item_edges WHERE ${column} = ? AND kind = 'dependency' AND source_id = ? AND target_id = ?`,
      )
      .bind(scope, prerequisiteFor, id)
      .first())
  )
    return { changed: false, task: null, version: 0 };
  const { version, ...task } = row;
  return {
    changed: task.revision === revision,
    task: decodeTask(task),
    version,
  };
};

type TaskEdit =
  | (typeof TaskUpdate.Type & { dependencies?: DependencyEdit | undefined })
  | { revision: string; dependencies: DependencyEdit };

type TaskUpdateResult =
  | {
      status: "updated";
      task: Task;
      version: number;
      dependenciesChanged: boolean;
    }
  | { status: "missing" }
  | { status: "stale"; task: Task; version: number }
  | { status: "unavailable"; dependencyProblem?: DependencyProblem };

const taskFieldStatements = async (
  db: D1Database,
  scope: TaskEditorScope,
  id: string,
  input: typeof TaskUpdate.Type,
  now: number,
  revision: string,
  patch: string | undefined,
) => {
  const { id: key, prefix, column, access } = scope;
  const workspace = prefix ? "?1" : `(${initialWorkspace})`;
  const projectAvailable = prefix
    ? "(?10 IS NULL OR EXISTS (SELECT 1 FROM workspace_task_projects WHERE workspace_id = ?1 AND id = ?10))"
    : projectIsAvailable("?10");
  const tagIds = JSON.stringify([...new Set(input.tagIds)]);
  const previous = await db
    .prepare(
      `SELECT description FROM ${prefix}tasks
       WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)} AND ${access.sql}`,
    )
    .bind(key, id, input.revision, ...access.bindings)
    .first<{ description: string }>();
  const textChanged = previous && previous.description !== input.description;
  const previousImages = textChanged
    ? taskImageIds(previous.description, id)
    : new Set<string>();
  const linked = textChanged
    ? taskImageIds(input.description, id)
    : new Set<string>();
  const added = [...linked].filter((image) => !previousImages.has(image));
  const unlinked = [...previousImages].filter((image) => !linked.has(image));
  return [
    db
      .prepare(
        `UPDATE ${prefix}items SET title = ?4, revision = ?5, updated_at = ?6
         WHERE ${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'task'
         AND EXISTS (SELECT 1 FROM ${prefix}tasks WHERE ${column} = ?1 AND item_id = ?2)
         AND ${tagsAreAvailable("?7", scope)}
         AND ${projectAvailable}
         ${patch ? `AND ${dependencyProblem("?11")} IS NULL` : ""}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?8) requested
           WHERE NOT EXISTS (
             SELECT 1 FROM workspace_task_attachments
             WHERE workspace_id = ${workspace} AND task_id = ?2 AND id = requested.value
               AND state IN ('ready', 'staged')
               AND (state = 'ready' OR object_id IS NULL OR (
                 inline_delete_after > ?6 AND ?9 IN ('not-started', 'in-review')
                 AND EXISTS (
                   SELECT 1 FROM workspace_tasks WHERE workspace_id = ${workspace} AND item_id = ?2
                     AND status IN ('not-started', 'in-review')
                 )
               ))
           )
         ) AND ${access.sql}`,
      )
      .bind(
        key,
        id,
        input.revision,
        input.title,
        revision,
        now,
        tagIds,
        JSON.stringify(added),
        input.status,
        input.projectId ?? null,
        ...(patch ? [patch] : []),
        ...access.bindings,
      ),
    db
      .prepare(
        `UPDATE ${prefix}tasks SET description = ?4, status = ?5, priority = ?6, due_on = ?7,
           assignee = CASE WHEN ?8 THEN ?9 ELSE assignee END,
           project_id = CASE WHEN ?10 THEN ?11 ELSE project_id END
         WHERE ${column} = ?1 AND item_id = ?2 AND ${claimedIn(scope)}`,
      )
      .bind(
        key,
        id,
        revision,
        input.description,
        input.status,
        input.priority,
        input.dueOn,
        input.assignee !== undefined ? 1 : 0,
        input.assignee ?? null,
        input.projectId !== undefined ? 1 : 0,
        input.projectId ?? null,
      ),
    deleteTags(db, key, id, revision, scope),
    insertTags(db, key, id, revision, tagIds, scope),
    ...reconcileTaskImages(db, scope, id, revision, added, unlinked, now),
    ...(prefix ? [] : [recordTaskChange(db, key, id, revision)]),
  ];
};

export const updateTask = async (
  db: D1Database,
  source: ContentScope,
  id: string,
  input: TaskEdit,
  now: number,
): Promise<TaskUpdateResult> => {
  const fields = "title" in input ? input : undefined;
  const scope = await taskEditorScope(db, source);
  // Runner assignments and combined MCP dependency edits remain private.
  // Shared dependencies are edited via the scoped relationship route.
  if (scope.prefix && (fields?.assignee === "oru" || input.dependencies))
    return { status: "unavailable" };
  const revision = fields ? crypto.randomUUID() : input.revision;
  const patch = input.dependencies && JSON.stringify(input.dependencies);
  const fieldWrites = fields
    ? await taskFieldStatements(db, scope, id, fields, now, revision, patch)
    : [];
  const dependencies = patch
    ? dependencyStatements(db, scope.id, id, revision, patch, !!fields)
    : [];
  const writes = await db.batch<
    TaskRow & { version: number; problem?: DependencyProblem | null }
  >([...fieldWrites, ...dependencies, versionedTaskStatement(db, scope, id)]);
  const row = writes.at(-1)!.results[0];
  if (!row) return { status: "missing" };
  const { version, ...task } = row;
  if (task.revision !== revision && task.revision !== input.revision)
    return { status: "stale", task: decodeTask(task), version };
  const [check, ...edgeWrites] = writes.slice(fieldWrites.length, -1);
  const problem = check?.results[0]?.problem;
  if (problem) return { status: "unavailable", dependencyProblem: problem };
  if (task.revision !== revision) return { status: "unavailable" };
  return {
    status: "updated",
    task: decodeTask(task),
    version,
    dependenciesChanged: edgeWrites.some((write) => write.meta.changes > 0),
  };
};

export const deleteTask = async (
  db: D1Database,
  source: ContentScope,
  id: string,
  revision: string,
) => {
  const { id: key, prefix, column, access } = await taskEditorScope(db, source);
  const matches = `${column} = ?1 AND id = ?2 AND revision = ?3 AND kind = 'task'
    AND EXISTS (SELECT 1 FROM ${prefix}tasks WHERE ${column} = ?1 AND item_id = ?2)
    AND ${access.sql}`;
  // The legacy cleanup trigger runs only on account tasks. Capture the exact
  // object keys before cascading a workspace delete, allowing pending uploads
  // to finish before collection.
  const retireAttachments = prefix
    ? [
        db
          .prepare(
            `INSERT INTO workspace_deleted_task_attachments
               (workspace_id, task_id, id, object_key, delete_after)
             SELECT ?1, ?2, coalesce(object_id, id), object_key,
               CASE WHEN state = 'pending' THEN created_at + 3600000 ELSE 0 END
             FROM workspace_task_attachments
             WHERE workspace_id = ?1 AND task_id = ?2
               AND EXISTS (SELECT 1 FROM workspace_items WHERE ${matches})
             ON CONFLICT DO NOTHING`,
          )
          .bind(key, id, revision, ...access.bindings),
      ]
    : [];
  const writes = await db.batch<{
    id: string;
    version: number;
  }>([
    ...retireAttachments,
    db
      .prepare(`DELETE FROM ${prefix}items WHERE ${matches} RETURNING id`)
      .bind(key, id, revision, ...access.bindings),
    ...(prefix ? [] : [incrementTaskVersion(db, "changes() = 1").bind(key)]),
    db
      .prepare(
        `WITH ${prefix ? workspaceTaskSoup : taskSoup}
         SELECT i.id ${taskSource} AND i.id = ?2 AND ${access.sql}`,
      )
      .bind(key, id, ...access.bindings),
    prefix
      ? db
          .prepare(
            `SELECT coalesce(max(version), 0) AS version FROM workspace_item_changes
             WHERE workspace_id = ?1 AND ${access.sql}`,
          )
          .bind(key, ...access.bindings)
      : versionStatement(db, key),
  ]);
  const status = writes[retireAttachments.length]!.results.length
    ? "deleted"
    : writes.at(-2)!.results.length
      ? "conflict"
      : "missing";
  return { status, version: writes.at(-1)!.results[0]?.version ?? 0 };
};
