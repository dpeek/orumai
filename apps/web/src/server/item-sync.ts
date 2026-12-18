import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { FilePreviewType } from "../files-contract.ts";
import { directoryContact } from "../item-contacts.ts";
import { itemTagLimit } from "../items-contract.ts";
import { replicaProbeIndependent } from "../replica-release-proof.ts";
import {
  itemPageBytes,
  itemPageRecords,
  hasDirectoryProjection,
  IndexedContact,
  isCatalogFormat,
  itemsFormat,
  workspaceDirectoryItemsFormat,
  workspaceItemsFormat,
  type IndexedFile,
  type IndexedItem,
  type IndexedProject,
  type IndexedTask,
  type ItemChange,
  type ItemPage,
  type parseItemCursor,
} from "../item-sync-contract.ts";
import {
  Project,
  baseBranchLimit,
  projectDescriptionLimit,
  repositoryUrlLimit,
} from "../task-projects-contract.ts";
import { TaskRunOutcome, taskRunPhases } from "../task-run-contract.ts";
import {
  Task,
  taskDescriptionLimit,
  taskPriorities,
  taskStatuses,
  taskTitleLimit,
  workspaceActorKinds,
  taskAuthorKinds,
} from "../tasks-contract.ts";
import {
  itemTagIdsColumn,
  ownedLink,
  readableItem,
  readableViewDefinition,
  validItemId,
} from "./items-store.ts";
import { latestRunExpression } from "./tasks-store.ts";
import { itemCursorCondition, legacyCursorCondition } from "./item-cursor.ts";
import {
  accountSoup,
  initialSoup,
  initialWorkspace,
  scopedSoup,
  workspaceSoup,
} from "./soup-scope.ts";
import {
  activeWorkspaceActor,
  itemReadSources,
  type WorkspaceActor,
} from "./workspace-access.ts";
import {
  contactDetailsColumn,
  contactsCoverWorkspace,
} from "./contact-item-projection.ts";

const tagsComplete = `NOT EXISTS (
  SELECT 1 FROM tags t
  LEFT JOIN items i ON i.account_id = t.account_id AND i.id = t.id AND i.kind = 'tag'
  LEFT JOIN item_changes c ON c.account_id = t.account_id AND c.resource = 'item'
    AND c.id = t.id AND c.second_id = ''
  WHERE t.account_id = ?1 AND ${validItemId("t.id")} AND (c.id IS NULL OR i.title IS NOT t.name)
) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = ?1 AND i.kind = 'tag' AND ${validItemId("i.id")}
    AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.account_id = i.account_id AND t.id = i.id)
)`;

// Match normalizeLinkUrl and the link item triggers: a bare HTTP(S) origin
// drops its final slash, while paths, fragments and queries keep theirs.
export const normalizedLinkSql = `CASE WHEN (l.url LIKE 'http://_%/' OR l.url LIKE 'https://_%/')
    AND substr(l.url, instr(l.url, '://') + 3) NOT GLOB '*[/?#\\ ]?*'
  THEN substr(l.url, 1, length(l.url) - 1) ELSE l.url END`;

// Check both directions. Each link also needs a publishable cursor key.
// Compare the original save time, independent of subsequent item edits.
const maxDate = 8_640_000_000_000_000;
export const linksCoverAccount = (
  account: "?1" | "owners.account_id",
) => `NOT EXISTS (
  SELECT 1 FROM links l
  LEFT JOIN items i ON i.account_id = l.owner_id AND i.id = l.id AND i.kind = 'link'
  LEFT JOIN item_changes c ON c.account_id = l.owner_id AND c.resource = 'item'
    AND c.id = l.id AND c.second_id = ''
  WHERE l.owner_id = ${account} AND (NOT ${validItemId("l.id")} OR c.id IS NULL
    OR i.title IS NOT ${normalizedLinkSql} OR i.created_at IS NOT l.saved_at
    OR typeof(l.saved_at) <> 'integer' OR l.saved_at NOT BETWEEN -${maxDate} AND ${maxDate})
) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = ${account} AND i.kind = 'link' AND NOT ${ownedLink}
)`;

// Use the same checks for the page and for account coverage. A malformed
// file must not prevent a client from reading the rest of the item index.
const previewTypes = [
  ...FilePreviewType.members[0].literals,
  FilePreviewType.members[1].literal,
]
  .map((type) => `'${type}'`)
  .join(", ");
// A JSON escape can take six bytes. Reserve 4 KiB for the envelope, title,
// tags and other bounded fields so one bad media type cannot stall a page.
export const validFile = `(typeof(i.revision) = 'text' AND ${validItemId("i.revision")}
  AND typeof(i.title) = 'text'
  AND typeof(i.updated_at) = 'integer' AND i.updated_at BETWEEN -${maxDate} AND ${maxDate}
  AND typeof(i.created_at) = 'integer' AND i.created_at BETWEEN -${maxDate} AND ${maxDate}
  AND typeof(f.media_type) = 'text' AND length(CAST(f.media_type AS BLOB)) * 6 + 4096 <= ${itemPageBytes}
  AND typeof(f.size) = 'integer' AND f.size BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
  AND (f.preview_type IS NULL OR f.preview_type IN (${previewTypes})))`;
export const fileProjectionSource = `FROM files f
  LEFT JOIN items i ON i.account_id = f.account_id AND i.id = f.item_id AND i.kind = 'file'
  LEFT JOIN item_changes c ON c.account_id = f.account_id AND c.resource = 'item'
    AND c.id = f.item_id AND c.second_id = ''
    AND typeof(c.version) = 'integer' AND c.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}`;
export const filesCoverAccount = (
  account: "?1" | "owners.account_id",
) => `NOT EXISTS (
  SELECT 1 ${fileProjectionSource}
  WHERE f.account_id = ${account} AND (i.id IS NULL OR c.id IS NULL
    OR NOT ${validItemId("f.item_id")} OR NOT ${validFile})
) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = ${account} AND i.kind = 'file'
    AND NOT EXISTS (SELECT 1 FROM files f WHERE f.account_id = i.account_id AND f.item_id = i.id)
)`;
const filesComplete = filesCoverAccount("?1");

// Reject oversized or malformed values before building run JSON. SQLite
// length(text) stops at NUL, so also bound UTF-8 bytes per UTF-16 code unit.
const textWithin = (
  column: string,
  limit: number,
) => `(typeof(${column}) = 'text'
  AND length(CAST(${column} AS BLOB)) <= ${limit * 3} AND length(${column}) <= ${limit})`;

// Malformed details can still leave a useful title in the index. If the
// summary itself cannot fit on the wire, send only the removal for its ID.
const readableSummary = `(typeof(i.title) = 'text'
  AND length(CAST(i.title AS BLOB)) * 6 + 4096 <= ${itemPageBytes}
  AND typeof(i.updated_at) = 'integer'
  AND NOT EXISTS (
    SELECT 1 FROM item_tags it WHERE it.account_id = i.account_id AND it.item_id = i.id
      AND ${validItemId("it.tag_id")} LIMIT 1 OFFSET ${itemTagLimit}
  ))`;

// Accept both URL and scp-style repository paths. The Project schema also
// validates the parsed URL and branch before serializing any project data.
const repositoryPath = `substr(p.repository_url, instr(p.repository_url, '://') + 3)`;
const repositoryHost = `substr(${repositoryPath}, 1, instr(${repositoryPath}, '/') - 1)`;
const validRepository = `(${textWithin("p.repository_url", repositoryUrlLimit)}
  AND p.repository_url NOT GLOB '*[ ?#\\]*'
  AND CASE WHEN instr(p.repository_url, '://') = 0
    THEN p.repository_url GLOB '?*:?*' AND p.repository_url NOT GLOB '*:*:*'
    ELSE (p.repository_url GLOB 'https://?*/?*' OR p.repository_url GLOB 'http://?*/?*'
      OR p.repository_url GLOB 'ssh://?*/?*' OR p.repository_url GLOB 'git://?*/?*')
      AND (instr(${repositoryHost}, '@') = 0 OR (p.repository_url GLOB 'ssh://*'
        AND ${repositoryHost} NOT GLOB '*:*@*'))
    END)`;
const validProjectDetails = `(i.title IS p.name AND i.created_at IS p.created_at
  AND typeof(p.created_at) = 'integer' AND p.created_at BETWEEN -${maxDate} AND ${maxDate}
  AND ${textWithin("p.name", taskTitleLimit)}
  AND trim(p.name) = p.name AND p.name <> ''
  AND ((p.repository_url = '' AND p.base_branch = '') OR (${validRepository}
  AND ${textWithin("p.base_branch", baseBranchLimit)}
  AND p.base_branch NOT IN ('','HEAD') AND p.base_branch NOT GLOB '[-./]*'
  AND p.base_branch NOT GLOB '*[./]' AND p.base_branch NOT GLOB '*[ ~^:?*\\[]*'
  AND instr(p.base_branch, '..') = 0 AND instr(p.base_branch, '@{') = 0
  AND instr(p.base_branch, '/.') = 0 AND instr(p.base_branch, '//') = 0
  AND instr(p.base_branch || '/', '.lock/') = 0))
  AND ${textWithin("p.description", projectDescriptionLimit)})`;
export const validProject = `(${readableSummary} AND ${validProjectDetails})`;
export const projectProjectionSource = `FROM task_projects p
  LEFT JOIN items i ON i.account_id = p.account_id AND i.id = p.id AND i.kind = 'project'
  LEFT JOIN item_changes c ON c.account_id = p.account_id AND c.resource = 'item'
    AND c.id = p.id AND c.second_id = ''
    AND typeof(c.version) = 'integer' AND c.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}`;
export const projectsCoverAccount = (
  account: "?1" | "owners.account_id",
) => `NOT EXISTS (
  SELECT 1 ${projectProjectionSource}
  WHERE p.account_id = ${account} AND (i.id IS NULL OR c.id IS NULL
    OR NOT ${validItemId("p.id")} OR NOT ${validProject})
) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = ${account} AND i.kind = 'project'
    AND NOT EXISTS (SELECT 1 FROM task_projects p WHERE p.account_id = i.account_id AND p.id = i.id)
)`;

const literals = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(", ");
const validTaskRun = `(r.id IS NULL OR (
  typeof(r.id) = 'text' AND ${validItemId("r.id")}
  AND r.phase IN (${literals(taskRunPhases)})
  AND typeof(r.started_at) = 'integer' AND typeof(r.updated_at) = 'integer'
  AND typeof(r.expires_at) IN ('integer','null') AND typeof(r.finished_at) IN ('integer','null')
  AND (r.outcome IS NULL OR r.outcome IN (${literals(TaskRunOutcome.literals)}))
  AND (r.summary IS NULL OR ${textWithin("r.summary", 2000)})
  AND (r.reason IS NULL OR ${textWithin("r.reason", 2000)})
  AND (r.deployment_url IS NULL OR (${textWithin("r.deployment_url", 2048)}
    AND ltrim(r.deployment_url) LIKE 'https:%'))
))`;
const validTaskDetails = `(typeof(i.revision) = 'text' AND ${validItemId("i.revision")}
  AND ${textWithin("i.title", taskTitleLimit)} AND trim(i.title) = i.title AND i.title <> ''
  AND typeof(i.created_at) = 'integer'
  AND ${textWithin("t.description", taskDescriptionLimit)}
  AND t.status IN (${literals(taskStatuses)})
  AND (t.priority IS NULL OR t.priority IN (${literals(taskPriorities)}))
  AND (t.due_on IS NULL OR (length(t.due_on) = 10 AND substr(t.due_on,1,4) <> '0000'
    AND date(t.due_on,'+0 days') IS t.due_on))
  AND (t.author IS NULL OR t.author IN (${literals(taskAuthorKinds)}))
  AND (t.assignee IS NULL OR t.assignee IN (${literals(workspaceActorKinds)}))
  AND (t.project_id IS NULL OR (typeof(t.project_id) = 'text' AND ${validItemId("t.project_id")}
    AND EXISTS (SELECT 1 FROM task_projects p WHERE p.id = t.project_id AND p.account_id = t.account_id)))
  AND ${validTaskRun})`;
export const validTask = `(${readableSummary} AND ${validTaskDetails})`;
export const taskProjectionSource = `FROM tasks t
  LEFT JOIN items i ON i.account_id = t.account_id AND i.id = t.item_id AND i.kind = 'task'
  LEFT JOIN task_runs r ON r.account_id = t.account_id AND r.task_id = t.item_id
  LEFT JOIN item_changes c ON c.account_id = t.account_id AND c.resource = 'item'
    AND c.id = t.item_id AND c.second_id = ''
    AND typeof(c.version) = 'integer' AND c.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}`;
export const tasksCoverAccount = (
  account: "?1" | "owners.account_id",
) => `NOT EXISTS (
  SELECT 1 ${taskProjectionSource}
  WHERE t.account_id = ${account} AND (i.id IS NULL OR c.id IS NULL
    OR NOT ${validItemId("t.item_id")} OR NOT ${validTask})
) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = ${account} AND i.kind = 'task'
    AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.account_id = i.account_id AND t.item_id = i.id)
)`;

const bodyBytes = (columns: readonly string[]) =>
  columns
    .map((column) => `coalesce(length(CAST(${column} AS BLOB)),0)`)
    .join(" + ");
const projectBodyBytes = bodyBytes([
  "pr.repository_url",
  "pr.base_branch",
  "pr.description",
]);
const taskBodyBytes = bodyBytes([
  "t.description",
  "r.summary",
  "r.reason",
  "r.deployment_url",
]);
const taskJoins = `LEFT JOIN tasks t ON p.resource = 'item'
    AND t.account_id = p.account_id AND t.item_id = p.id
  LEFT JOIN task_runs r ON r.account_id = t.account_id AND r.task_id = t.item_id`;
const taskColumn = `CASE WHEN t.item_id IS NOT NULL AND ${validTaskDetails} THEN json_patch(json_object(
  'revision', i.revision, 'createdAt', i.created_at, 'description', t.description,
  'status', t.status, 'priority', t.priority, 'dueOn', t.due_on, 'author', t.author,
  'assignee', t.assignee, 'projectId', t.project_id, 'latestRun', json(${latestRunExpression})
), json_object('authorName', nullif(t.author_name, ''))) END AS task`;

const excludedItem = (kind: "file" | "link" | "task" | "project") => `EXISTS (
  SELECT 1 FROM item_changes c JOIN items i ON i.account_id = c.account_id AND i.id = c.id
  WHERE c.account_id = ?1 AND c.version > ?2 AND c.resource = 'item' AND i.kind = '${kind}'
)`;

type Status = {
  access?: "session-expired" | "access-lost" | "cursor-stale" | "current";
  linksComplete: number | null;
  projectsComplete?: number | null;
  tagsComplete: number | null;
  filesComplete?: number | null;
  filesVersion?: number | null;
  tasksComplete?: number | null;
  tasksVersion?: number | null;
  contactsCount?: number | null;
};

// A no-op tag rename advances the collection versions without moving an item
// key. Idle polls can advance an existing snapshot, never certify a new one.
const collectionVersion = (
  version: number | null | undefined,
  complete: number | null | undefined,
  idle: boolean,
) => {
  if (complete === 0) return null;
  if (version == null) return idle ? undefined : 0;
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
};

type Row = {
  version: number;
  resource: ItemChange["kind"];
  id: string;
  secondId: string;
  kind: IndexedItem["kind"] | null;
  title: string | null;
  updatedAt: number | null;
  createdAt: number;
  revision: string;
  task?: string | null;
  contact?: string | null;
  repositoryUrl?: string | null;
  baseBranch: string;
  description: string;
  deferred: number;
  mediaType?: string | null;
  size: number;
  authored: number;
  previewType: IndexedFile["previewType"];
  definition: string | null;
  tagIds: string;
  name?: string | null;
  removed?: number;
  linked: number;
};

const catalogChange = ({ id, name }: Row): ItemChange => ({
  kind: "tag",
  id,
  value: name == null ? null : { id, name },
});

const isTask = Schema.is(Task);
const isProject = Schema.is(Project);
const isContact = Schema.is(IndexedContact);

const changeFor = (row: Row): ItemChange => {
  const { resource: kind, id, secondId, title, updatedAt } = row;
  switch (kind) {
    case "related":
      return { kind, firstId: id, secondId, linked: row.linked === 1 };
    case "dependency":
      return {
        kind,
        sourceId: id,
        targetId: secondId,
        linked: row.linked === 1,
      };
    case "tag":
      return catalogChange(row);
    case "item":
      if (row.kind === null || title === null || updatedAt === null)
        return { kind, id, value: null };
      if (row.kind === "view") {
        if (row.definition === null)
          throw new Error("Missing view definition.");
        return {
          kind,
          id,
          value: {
            id,
            kind: "view",
            title,
            updatedAt,
            tagIds: [],
            view: {
              id,
              name: title,
              updatedAt,
              createdAt: row.createdAt,
              revision: row.revision,
              definition: JSON.parse(row.definition),
            },
          },
        };
      }
      const tagIds = JSON.parse(row.tagIds) as string[];
      const contact: unknown = row.contact ? JSON.parse(row.contact) : null;
      const task =
        row.kind === "task" && row.task
          ? (JSON.parse(row.task) as IndexedTask)
          : undefined;
      const project: IndexedProject | undefined =
        row.kind === "project" && row.repositoryUrl != null
          ? {
              createdAt: row.createdAt,
              repositoryUrl: row.repositoryUrl,
              baseBranch: row.baseBranch,
              description: row.description,
            }
          : undefined;
      return {
        kind,
        id,
        value: {
          id,
          kind: row.kind,
          title,
          updatedAt,
          ...(project && isProject({ id, name: title, ...project })
            ? { project }
            : {}),
          ...(task && isTask({ id, title, updatedAt, tagIds, ...task })
            ? { task }
            : {}),
          ...(row.kind === "contact" && isContact(contact) ? { contact } : {}),
          ...(row.kind === "file" && row.mediaType != null
            ? {
                file: {
                  revision: row.revision,
                  createdAt: row.createdAt,
                  mediaType: row.mediaType,
                  size: row.size,
                  authored: row.authored === 1,
                  previewType: row.previewType,
                },
              }
            : {}),
          ...(row.kind === "link" &&
          Number.isSafeInteger(row.createdAt) &&
          Math.abs(row.createdAt) <= maxDate
            ? { savedAt: row.createdAt }
            : {}),
          tagIds,
        },
      };
  }
};

const encoder = new TextEncoder();
const envelopeBytes = encoder.encode(
  JSON.stringify({
    version: Number.MAX_SAFE_INTEGER,
    more: false,
    linksComplete: false,
    projectsComplete: false,
    tagsComplete: false,
    filesVersion: Number.MAX_SAFE_INTEGER,
    tasksVersion: Number.MAX_SAFE_INTEGER,
    contactsCount: Number.MAX_SAFE_INTEGER,
    changes: [],
  }),
).byteLength;

type ScopedRead = {
  workspaceId: string;
  accessRevision: string;
  active: ReturnType<typeof activeWorkspaceActor>;
};

const readPage = async (
  db: D1Database,
  source: string | ScopedRead,
  after: number,
  format: string,
): Promise<ItemPage | "session-expired" | "access-lost" | "cursor-stale"> => {
  const scope = typeof source === "string" ? null : source;
  const contactMetadata = hasDirectoryProjection(format);
  const projectMetadata =
    format === itemsFormat ||
    format === workspaceItemsFormat ||
    isCatalogFormat(format);
  const taskMetadata = projectMetadata || format === "4";
  const fileMetadata = taskMetadata || format === "3";
  const legacyTags = !fileMetadata && format !== "2";
  const tables = [
    "items",
    "tags",
    "item_tags",
    "item_changes",
    "item_relations",
    "item_edges",
    "links",
    "files",
    "tasks",
    "task_projects",
    "task_runs",
  ] as const;
  // Reuse the one authorized scope in the visibility and projection queries.
  // Inlining it throughout the feed exceeds workerd's SQLite query limits.
  const projection = scope
    ? `cursor_input AS (SELECT ?5 AS revision),
       active_actor AS (${scope.active.sql}),
       readable AS (${itemReadSources}),
       selected AS (SELECT * FROM readable WHERE workspaceId = ?1),
       granted AS MATERIALIZED (SELECT * FROM selected, cursor_input
         WHERE revision = accessRevision AND ?2 <= coalesce((
           SELECT max(version) FROM workspace_item_changes WHERE workspace_id = ?1
         ), 0)),
       ${scopedSoup(...tables)}`
    : initialSoup(...tables);
  const counterAccount = scope ? "(SELECT initialAccount FROM granted)" : "?1";
  const viewWorkspace = scope
    ? "(SELECT workspaceId FROM granted)"
    : `(${initialWorkspace})`;
  // Resolve keys and values in the same read. A subsequent write moves its
  // key past the cursor, even if this page already included its old value.
  // Bound view definitions, project and task descriptions and run text before
  // transferring them from D1. Check the exact encoded bytes again below.
  // The one-row status CTE checks parity in this same snapshot. Skip the
  // account scan on intermediate pages. Contacts also check idle polls so
  // an unreachable key or a change in privacy can invalidate coverage.
  const { results } = await db
    .prepare(
      `WITH ${projection}, pending AS (
         SELECT * FROM item_changes WHERE account_id = ?1 AND version > ?2
           AND typeof(version) = 'integer' AND version <= ${Number.MAX_SAFE_INTEGER}
           AND ${legacyTags ? legacyCursorCondition(format, viewWorkspace) : itemCursorCondition(format, viewWorkspace)}
         ORDER BY version LIMIT ?3
       )${
         contactMetadata
           ? `, contact_details AS MATERIALIZED (
         SELECT s.id, ${contactDetailsColumn} AS contact
         FROM pending c
         JOIN workspace_contact_sources s ON s.workspace_id = ${viewWorkspace} AND s.account_id = ${counterAccount} AND s.id = c.id
         JOIN workspace_items i ON i.workspace_id = s.workspace_id AND i.id = s.id
           AND i.kind = 'contact' AND i.revision = s.revision AND i.title = s.title
         JOIN people p ON p.id = s.id
         WHERE c.resource = 'item' AND c.second_id = ''
       )`
           : ""
       }, measured AS (
         SELECT p.*, ${contactMetadata ? "d.contact," : ""}
           sum(coalesce(length(CAST(v.definition AS BLOB)), 0)
           ${projectMetadata ? `+ min(?4, ${projectBodyBytes})` : ""}
           ${taskMetadata ? `+ min(?4, ${taskBodyBytes})` : ""}
           ${contactMetadata ? `+ ${bodyBytes(["d.contact"])}` : ""})
           OVER (ORDER BY p.version) AS payloadBytes
         FROM pending p LEFT JOIN saved_views v ON p.resource = 'item'
           AND v.account_id = p.account_id AND v.item_id = p.id AND v.deleted_receipt IS NULL
         ${taskMetadata ? taskJoins : ""}
         ${contactMetadata ? "LEFT JOIN contact_details d ON p.resource = 'item' AND p.second_id = '' AND d.id = p.id" : ""}
         ${
           projectMetadata
             ? `LEFT JOIN task_projects pr ON p.resource = 'item'
           AND pr.account_id = p.account_id AND pr.id = p.id`
             : ""
         }
       ), status AS (
         SELECT CASE
           WHEN count(*) = ?3 OR max(payloadBytes) > ?4 THEN NULL
           WHEN count(*) = 0 AND ?2 > 0 THEN CASE WHEN ${excludedItem("link")} THEN 0 END
           ELSE ${linksCoverAccount("?1")}
         END AS linksComplete,
         CASE WHEN count(*) < ?3 AND coalesce(max(payloadBytes),0) <= ?4 AND (count(*) > 0 OR ?2 = 0)
           THEN ${tagsComplete} END AS tagsComplete
         ${
           contactMetadata
             ? `,
         CASE WHEN count(*) < ?3 AND coalesce(max(payloadBytes),0) <= ?4
           AND ${contactsCoverWorkspace(viewWorkspace, counterAccount)}
         THEN (SELECT count(*) FROM people p WHERE p.directory_owner_id = ${counterAccount} AND p.account_id IS NULL)
         END AS contactsCount`
             : ""
         }
         ${
           projectMetadata
             ? `,
         CASE
           WHEN count(*) = ?3 OR max(payloadBytes) > ?4 THEN NULL
           WHEN count(*) = 0 AND ?2 > 0 THEN CASE WHEN ${excludedItem("project")} THEN 0 END
           ELSE ${projectsCoverAccount("?1")}
         END AS projectsComplete`
             : ""
         }
         ${
           fileMetadata
             ? `,
         (SELECT version FROM file_changes WHERE account_id = ${counterAccount}) AS filesVersion,
         CASE
           WHEN count(*) = ?3 OR max(payloadBytes) > ?4 THEN NULL
           WHEN count(*) = 0 AND ?2 > 0 THEN NOT ${excludedItem("file")}
           ELSE ${filesComplete}
         END AS filesComplete`
             : ""
         }
         ${
           taskMetadata
             ? `,
         (SELECT version FROM task_changes WHERE account_id = ${counterAccount}) AS tasksVersion,
         CASE
           WHEN count(*) = ?3 OR max(payloadBytes) > ?4 THEN NULL
           WHEN count(*) = 0 AND ?2 > 0 THEN NOT ${excludedItem("task")}
           ELSE ${tasksCoverAccount("?1")}
         END AS tasksComplete`
             : ""
         }
         FROM measured
       )
       SELECT s.*,
        ${
          scope
            ? `CASE
          WHEN NOT EXISTS (SELECT 1 FROM active_actor) THEN 'session-expired'
          WHEN NOT EXISTS (SELECT 1 FROM selected) THEN 'access-lost'
          WHEN NOT EXISTS (SELECT 1 FROM granted) THEN 'cursor-stale'
          ELSE 'current' END AS access,
          EXISTS (SELECT 1 FROM granted WHERE initialAccount IS NULL) AS independent,`
            : ""
        }
        c.version, c.resource, c.id, c.second_id AS secondId, (c.payloadBytes > ?4) AS deferred,
        i.kind, i.title, i.updated_at AS updatedAt, i.created_at AS createdAt,
        i.revision, v.definition, ${itemTagIdsColumn},
        ${contactMetadata ? "CASE WHEN c.payloadBytes <= ?4 THEN c.contact END AS contact," : ""}
        ${
          projectMetadata
            ? `
          ${scope ? "CASE WHEN p.id IS NOT NULL AND NOT (SELECT owner FROM granted) THEN '' ELSE p.repository_url END" : "p.repository_url"} AS repositoryUrl,
          ${scope ? "CASE WHEN p.id IS NOT NULL AND NOT (SELECT owner FROM granted) THEN '' ELSE p.base_branch END" : "p.base_branch"} AS baseBranch,
          p.description,`
            : ""
        }
        ${taskMetadata ? `${taskColumn},` : ""}
        ${
          fileMetadata
            ? `f.media_type AS mediaType, f.size, f.preview_type AS previewType,
          (f.document_key IS NOT NULL) AS authored,`
            : ""
        }
        ${
          legacyTags
            ? `(SELECT name FROM tags WHERE account_id = c.account_id AND id = c.id) AS name,
          (i.id IS NULL AND NOT EXISTS (
            SELECT 1 FROM items original WHERE original.account_id = c.account_id AND original.id = c.id
          )) AS removed,`
            : ""
        }
        (rel.first_id IS NOT NULL OR e.source_id IS NOT NULL) AS linked
       FROM status s LEFT JOIN measured c ON 1
       LEFT JOIN items i ON c.resource = 'item' AND i.account_id = c.account_id
         AND i.id = c.id AND ${readableItem(format, false, viewWorkspace)}
         ${isCatalogFormat(format) ? `AND (i.kind <> 'contact' OR ${readableSummary})` : ""}
         ${taskMetadata ? `AND (i.kind NOT IN (${projectMetadata ? "'task','project'" : "'task'"}) OR ${readableSummary})` : ""}
       ${
         projectMetadata
           ? `LEFT JOIN task_projects p ON i.kind = 'project' AND p.account_id = i.account_id
         AND p.id = i.id AND c.payloadBytes <= ?4 AND ${validProjectDetails}`
           : ""
       }
       ${
         taskMetadata
           ? `LEFT JOIN tasks t ON i.kind = 'task' AND t.account_id = i.account_id
         AND t.item_id = i.id AND c.payloadBytes <= ?4
       LEFT JOIN task_runs r ON r.account_id = t.account_id AND r.task_id = t.item_id`
           : ""
       }
       ${
         fileMetadata
           ? `LEFT JOIN files f ON i.kind = 'file' AND f.account_id = i.account_id
         AND f.item_id = i.id AND ${validFile}`
           : ""
       }
       LEFT JOIN saved_views v ON i.kind = 'view' AND v.account_id = i.account_id
         AND v.item_id = i.id AND c.payloadBytes <= ?4
       LEFT JOIN item_relations rel ON c.resource = 'related' AND rel.account_id = c.account_id
         AND rel.first_id = c.id AND rel.second_id = c.second_id
         AND NOT EXISTS (SELECT 1 FROM saved_views hidden WHERE hidden.account_id = c.account_id
           AND hidden.item_id IN (c.id, c.second_id)
           AND (hidden.deleted_receipt IS NOT NULL
             OR NOT ${readableViewDefinition("hidden.definition", format, viewWorkspace)}))
       LEFT JOIN item_edges e ON c.resource = 'dependency' AND e.account_id = c.account_id
         AND e.kind = c.resource AND e.source_id = c.id AND e.target_id = c.second_id
       ORDER BY c.version`,
    )
    .bind(
      typeof source === "string" ? source : source.workspaceId,
      after,
      itemPageRecords + 1,
      itemPageBytes,
      ...(scope ? [scope.accessRevision, ...scope.active.bindings] : []),
    )
    .all<(Row | { version: null }) & Status & { independent?: number }>();
  const status = results[0]!;
  if (status.access && status.access !== "current") return status.access;
  const changes: ItemChange[] = [];
  let version = after;
  let bytes = envelopeBytes;
  for (const row of results) {
    if (row.version === null) break;
    // The version belongs to the whole source row. Never split a legacy
    // catalog event from its item, including deletes with no remaining kind.
    const catalog =
      legacyTags &&
      row.resource === "item" &&
      (row.kind === "tag" || row.removed === 1);
    if (changes.length + (catalog ? 2 : 1) > itemPageRecords) break;
    if (row.deferred && changes.length) break;
    const entries = catalog
      ? [catalogChange(row), changeFor(row)]
      : [changeFor(row)];
    for (const change of entries)
      bytes += encoder.encode(JSON.stringify(change)).byteLength + 1;
    if (bytes > itemPageBytes) {
      if (changes.length === 0) throw new Error("Item exceeds page limit.");
      break;
    }
    changes.push(...entries);
    version = row.version;
  }
  const more = (results.at(-1)?.version ?? after) > version;
  const idle = version === after && after > 0;
  const filesVersion =
    !more && fileMetadata
      ? collectionVersion(
          status.independent ? version : status.filesVersion,
          status.filesComplete,
          idle,
        )
      : undefined;
  const tasksVersion =
    !more && taskMetadata
      ? changes.some(
          (change) =>
            change.kind === "item" &&
            change.value?.kind === "task" &&
            !change.value.task,
        )
        ? null
        : collectionVersion(
            status.independent ? version : status.tasksVersion,
            status.tasksComplete,
            idle,
          )
      : undefined;
  return {
    version,
    more,
    changes,
    ...(!more && status.linksComplete != null
      ? { linksComplete: status.linksComplete === 1 }
      : {}),
    ...(!more && status.projectsComplete != null
      ? {
          projectsComplete:
            status.projectsComplete === 1 &&
            !changes.some(
              (change) =>
                change.kind === "item" &&
                change.value?.kind === "project" &&
                !change.value.project,
            ),
        }
      : {}),
    ...(!more && status.tagsComplete === 0 ? { tagsComplete: false } : {}),
    ...(filesVersion !== undefined ? { filesVersion } : {}),
    ...(tasksVersion !== undefined ? { tasksVersion } : {}),
    ...(!more && contactMetadata
      ? {
          contactsCount: changes.some(
            (change) =>
              change.kind === "item" &&
              change.value?.kind === "contact" &&
              !directoryContact(change.value),
          )
            ? null
            : (status.contactsCount ?? null),
        }
      : {}),
  };
};

export const readItemPage = async (
  db: D1Database,
  account: string,
  after: number,
  format = itemsFormat,
): Promise<ItemPage> => {
  const page = await readPage(db, account, after, format);
  if (typeof page === "string")
    throw new Error("Cannot read initial item scope.");
  return page;
};

export const readWorkspaceItemPage = (
  db: D1Database,
  actor: WorkspaceActor,
  cursor: NonNullable<ReturnType<typeof parseItemCursor>>,
  format = workspaceItemsFormat as string,
) =>
  readPage(
    db,
    {
      workspaceId: cursor.workspaceId,
      accessRevision: cursor.accessRevision,
      active: activeWorkspaceActor(actor),
    },
    cursor.version,
    format,
  );

const probeActorSql = "SELECT id FROM accounts WHERE id = ? AND active = 1";
const probeActor = (account: string) => ({
  sql: probeActorSql,
  bindings: [account],
});

const probeReadable = `active_actor AS (${probeActorSql}), readable AS (${itemReadSources})`;

export type ProbeItemScope = {
  workspaceId: string;
  accessRevision: string;
  initialAccount: string | null;
  feedVersion: number;
  sourceVersion: number;
};

// The signed release probe has no browser session. Explicit scopes still
// use the selected account's item-read grant. Only a successful search by
// an active actor can report that no independent workspace is available.
const selectProbeItemScope = (
  db: D1Database,
  account: string,
  workspaceId?: string,
) => {
  const active = probeActor(account);
  return db
    .prepare(
      `WITH ${probeReadable}, selected AS MATERIALIZED (
        SELECT * FROM readable
        WHERE CASE WHEN ?2 = '${replicaProbeIndependent}' THEN initialAccount IS NULL
          ELSE workspaceId = coalesce(?2, (SELECT workspace_id FROM account_initial_workspaces
            WHERE account_id = (SELECT id FROM active_actor))) END
        ORDER BY workspaceId LIMIT 1
      )
      SELECT workspaceId, accessRevision, initialAccount,
        coalesce((SELECT max(version) FROM workspace_item_changes WHERE workspace_id = workspaceId), 0) AS feedVersion,
        coalesce((SELECT max(version) FROM main.item_changes WHERE account_id = initialAccount), 0) AS sourceVersion
      FROM active_actor LEFT JOIN selected ON 1
      WHERE workspaceId IS NOT NULL OR ?2 = '${replicaProbeIndependent}'`,
    )
    .bind(...active.bindings, workspaceId ?? null)
    .first<ProbeItemScope | { workspaceId: null }>();
};

export const probeItemScope = async (
  db: D1Database,
  account: string,
  workspaceId?: string,
) => {
  const scope = await selectProbeItemScope(db, account, workspaceId);
  return scope?.workspaceId ? scope : null;
};

export const probeIndependentItemScope = (db: D1Database, account: string) =>
  selectProbeItemScope(db, account, replicaProbeIndependent);

export const readProbeItemPage = (
  db: D1Database,
  account: string,
  scope: { workspaceId: string; accessRevision: string },
  after: number,
) =>
  readPage(
    db,
    {
      ...scope,
      active: probeActor(account),
    },
    after,
    workspaceDirectoryItemsFormat,
  );

type ProbeRelationship = { firstId: string; secondId: string; valid: number };

// Initial workspaces still write account records and mirror them into Soup.
// Independent workspaces write Soup directly. Compare with the write side
// in both cases, independently of the change keys used to assemble the feed.
export const readProbeRelationships = (
  db: D1Database,
  account: string,
  scope: ProbeItemScope,
  relationLimit: number,
  dependencyLimit: number,
) => {
  const independent = scope.initialAccount === null;
  const { prefix, column } = independent ? workspaceSoup : accountSoup;
  const scopeKey = independent ? "g.workspaceId" : "g.initialAccount";
  const workspace = "(SELECT workspaceId FROM granted)";
  const format = workspaceDirectoryItemsFormat;
  const statement = (dependency: boolean, limit: number) => {
    const first = dependency ? "e.source_id" : "e.first_id";
    const second = dependency ? "e.target_id" : "e.second_id";
    const table = dependency ? "item_edges" : "item_relations";
    // Compute visibility once for the relationship endpoints. Inlining the
    // saved-view predicates inside the pair comparison exceeds D1's depth limit.
    const visible = dependency
      ? ""
      : `${independent ? `, ${scopedSoup("items", "links")}` : ""},
         visible AS MATERIALIZED (
           SELECT i.id FROM items i
           WHERE i.account_id = ${independent ? "?1" : "(SELECT initialAccount FROM granted)"}
             AND ${readableItem(format, false, workspace)}
         )`;
    return db
      .prepare(
        `WITH ${probeReadable}, granted AS MATERIALIZED (
           SELECT * FROM readable WHERE workspaceId = ?2 AND accessRevision = ?3
         )${visible}
         SELECT ${first} AS firstId, ${second} AS secondId,
           ${dependency ? "a.kind IS 'task' AND b.kind IS 'task'" : "a.id IS NOT NULL AND b.id IS NOT NULL"} AS valid
         FROM granted g JOIN main.${prefix}${table} e ON e.${column} = ${scopeKey}
         LEFT JOIN main.${prefix}items a ON a.${column} = e.${column} AND a.id = ${first}
         LEFT JOIN main.${prefix}items b ON b.${column} = e.${column} AND b.id = ${second}
         WHERE a.kind IS NOT 'mail-conversation' AND b.kind IS NOT 'mail-conversation'
           AND ${validItemId(first)} AND ${validItemId(second)}
           ${
             dependency
               ? "AND e.kind = 'dependency'"
               : `AND (a.id IS NULL OR b.id IS NULL OR (
                 ${first} IN visible AND ${second} IN visible
               ))`
           }
         LIMIT ?4`,
      )
      .bind(account, scope.workspaceId, scope.accessRevision, limit);
  };
  return db.batch<ProbeRelationship>([
    statement(false, relationLimit),
    statement(true, dependencyLimit),
  ]);
};
