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
} from "./task-projects-store.ts";
import type { CreationScope } from "./creation-destination.ts";
import {
  accountSoup,
  initialSoup,
  initialWorkspace,
  workspaceSoup,
} from "./soup-scope.ts";

type TaskSummary = Omit<Task, "description">;
type TaskRow<T extends TaskSummary = Task> = Omit<T, "tagIds" | "latestRun"> & {
  tagIds: string;
  latestRun: string | null;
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
    t.author, t.assignee, t.project_id AS projectId,
    ${latestRunExpression} AS latestRun,
    ${itemTagIdsColumn}`;
const taskSource = `
  FROM items i JOIN tasks t ON t.account_id = i.account_id AND t.item_id = i.id
  LEFT JOIN task_runs r ON r.account_id = i.account_id AND r.task_id = i.id
  WHERE i.account_id = ?1 AND i.kind = 'task'`;
const taskSoup = initialSoup("items", "tasks", "task_runs", "item_tags");
const taskProjection = `WITH ${taskSoup} SELECT ${taskColumns}, t.description ${taskSource}`;
const taskOrder = "ORDER BY i.updated_at DESC, i.id DESC";

const taskStatement = (db: D1Database, account: string, id: string) =>
  db.prepare(`${taskProjection} AND i.id = ?2`).bind(account, id);

const versionedTaskStatement = (db: D1Database, account: string, id: string) =>
  db
    .prepare(
      `WITH ${taskSoup} SELECT ${taskColumns}, t.description,
    coalesce((SELECT version FROM task_changes WHERE account_id = ?1), 0) AS version
    ${taskSource} AND i.id = ?2`,
    )
    .bind(account, id);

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
  ...fields
}: T) => ({
  ...fields,
  tagIds: JSON.parse(tagIds) as readonly string[],
  latestRun:
    latestRun === null ? null : (JSON.parse(latestRun) as Task["latestRun"]),
});

export const getTask = async (db: D1Database, account: string, id: string) => {
  const task = await taskStatement(db, account, id).first<TaskRow>();
  return task ? decodeTask(task) : null;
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

type TaskFilters = {
  query?: string | undefined;
  status?: "active" | "all" | Task["status"] | undefined;
  priority?: Task["priority"] | undefined;
  assignee?: Task["assignee"] | undefined;
  projectId?: Task["projectId"];
  tagId?: string | undefined;
  unblockedOnly?: boolean | undefined;
  runnerQueue?: boolean;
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
    dueOnOrAfter,
    dueOnOrBefore,
    limit,
    offset,
  }: TaskFilters,
) => {
  const filters: string[] = [];
  const parameters: Array<string | number | null> = [account];
  const filter = (sql: string, parameter: string | null) => {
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
    filters.push(
      `EXISTS (SELECT 1 FROM main.tasks original
      JOIN main.items original_item ON original_item.account_id = original.account_id
        AND original_item.id = original.item_id
      WHERE original.account_id = ?1 AND original.item_id = t.item_id
        AND original_item.revision = i.revision AND original_item.title = i.title
        AND original.status = 'not-started' AND original.assignee IS t.assignee
        AND original.description = t.description
        AND original.project_id = t.project_id AND ${runnerProject("t.project_id")}
        AND (original.assignee = 'oru' OR ${runnerReadyTag("i.id")}))`,
      runnerTaskIsUnblocked,
    );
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

export const createTask = async (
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
) => {
  const revision = crypto.randomUUID();
  const ids = JSON.stringify([...new Set(tagIds)]);
  const images = [...taskImageIds(description, id)];
  const tables =
    destination && !destination.initial ? workspaceSoup : accountSoup;
  const { prefix, column } = tables;
  const scope = prefix ? destination!.workspaceId : account;
  const guard = destination?.guard() ?? { sql: "1", bindings: [] };
  if (
    prerequisiteFor === id ||
    (prefix && (images.length || assignee === "oru"))
  )
    return { changed: false, task: null, version: 0 };
  const writes = await db.batch<TaskRow & { version: number }>([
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
        author,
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
    prefix
      ? db
          .prepare(
            `SELECT i.id, i.title, i.revision, i.created_at AS createdAt,
             i.updated_at AS updatedAt, t.description, t.status, t.priority,
             t.due_on AS dueOn, t.author, t.assignee, t.project_id AS projectId,
             NULL AS latestRun,
             (SELECT json_group_array(tag_id) FROM workspace_item_tags
               WHERE workspace_id = ?1 AND item_id = ?2) AS tagIds,
             (SELECT coalesce(max(version), 0) FROM workspace_item_changes WHERE workspace_id = ?1) AS version
           FROM workspace_items i JOIN workspace_tasks t
             ON t.workspace_id = i.workspace_id AND t.item_id = i.id
           WHERE i.workspace_id = ?1 AND i.id = ?2`,
          )
          .bind(scope, id)
      : versionedTaskStatement(db, account, id),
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
  account: string,
  id: string,
  input: typeof TaskUpdate.Type,
  now: number,
  revision: string,
  patch: string | undefined,
) => {
  const tagIds = JSON.stringify([...new Set(input.tagIds)]);
  const previous = await db
    .prepare(
      `SELECT description FROM tasks WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
    )
    .bind(account, id, input.revision)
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
        `UPDATE items SET title = ?4, revision = ?5, updated_at = ?6
         WHERE account_id = ?1 AND id = ?2 AND revision = ?3 AND kind = 'task'
         AND EXISTS (SELECT 1 FROM tasks WHERE account_id = ?1 AND item_id = ?2)
         AND ${tagsAreAvailable("?7")}
         AND ${projectIsAvailable("?10")}
         ${patch ? `AND ${dependencyProblem("?11")} IS NULL` : ""}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?8) requested
           WHERE NOT EXISTS (
             SELECT 1 FROM workspace_task_attachments
             WHERE workspace_id = (${initialWorkspace}) AND task_id = ?2 AND id = requested.value
               AND state IN ('ready', 'staged')
               AND (state = 'ready' OR object_id IS NULL OR (
                 inline_delete_after > ?6 AND ?9 IN ('not-started', 'in-review')
                 AND EXISTS (
                   SELECT 1 FROM workspace_tasks WHERE workspace_id = (${initialWorkspace}) AND item_id = ?2
                     AND status IN ('not-started', 'in-review')
                 )
               ))
           )
         )`,
      )
      .bind(
        account,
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
      ),
    db
      .prepare(
        `UPDATE tasks SET description = ?4, status = ?5, priority = ?6, due_on = ?7,
           assignee = CASE WHEN ?8 THEN ?9 ELSE assignee END,
           project_id = CASE WHEN ?10 THEN ?11 ELSE project_id END
         WHERE account_id = ?1 AND item_id = ?2 AND ${claimed}`,
      )
      .bind(
        account,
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
    deleteTags(db, account, id, revision),
    insertTags(db, account, id, revision, tagIds),
    ...reconcileTaskImages(db, account, id, revision, added, unlinked, now),
    recordTaskChange(db, account, id, revision),
  ];
};

export const updateTask = async (
  db: D1Database,
  account: string,
  id: string,
  input: TaskEdit,
  now: number,
): Promise<TaskUpdateResult> => {
  const fields = "title" in input ? input : undefined;
  const revision = fields ? crypto.randomUUID() : input.revision;
  const patch = input.dependencies && JSON.stringify(input.dependencies);
  const fieldWrites = fields
    ? await taskFieldStatements(db, account, id, fields, now, revision, patch)
    : [];
  const dependencies = patch
    ? dependencyStatements(db, account, id, revision, patch, !!fields)
    : [];
  const writes = await db.batch<
    TaskRow & { version: number; problem?: DependencyProblem | null }
  >([...fieldWrites, ...dependencies, versionedTaskStatement(db, account, id)]);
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
  account: string,
  id: string,
  revision: string,
) => {
  const [deleted, , remaining, versions] = await db.batch<{
    id: string;
    version: number;
  }>([
    db
      .prepare(
        `DELETE FROM items
         WHERE account_id = ?1 AND id = ?2 AND revision = ?3 AND kind = 'task'
           AND EXISTS (SELECT 1 FROM tasks WHERE account_id = ?1 AND item_id = ?2)
         RETURNING id`,
      )
      .bind(account, id, revision),
    incrementTaskVersion(db, "changes() = 1").bind(account),
    db
      .prepare(`WITH ${taskSoup} SELECT i.id ${taskSource} AND i.id = ?2`)
      .bind(account, id),
    versionStatement(db, account),
  ]);
  const status = deleted!.results.length
    ? "deleted"
    : remaining!.results.length
      ? "conflict"
      : "missing";
  return { status, version: versions!.results[0]?.version ?? 0 };
};
