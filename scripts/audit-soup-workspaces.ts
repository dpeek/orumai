import type { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { normalizedLinkSql } from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import { hasTaskViewMirror } from "./task-view-mirror-schema.ts";

const checksSql = readFileSync(
  new URL("./audit-soup-workspaces.sql", import.meta.url),
  "utf8",
);

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

// Only metadata is read here. Preserve existing R2 lookup keys, including the
// original account prefix and the alternate object ID used by runner uploads.
const objectKeys = `
  SELECT account_id, coalesce(document_key, account_id || '/' || item_id) AS key,
    'file' AS source, 'required' AS disposition FROM files
  UNION ALL SELECT account_id, key, kind,
    CASE WHEN state='live' AND expires_at IS NULL THEN 'required' ELSE 'reserved-or-cleanup' END
    FROM file_objects
  UNION ALL SELECT account_id, 'task-attachments/' || account_id || '/' || task_id || '/' || coalesce(object_id,id),
    'attachment', CASE WHEN state='ready' THEN 'required' ELSE 'reserved-or-cleanup' END FROM task_attachments
  UNION ALL SELECT account_id, 'task-attachments/' || account_id || '/' || task_id || '/' || object_id,
    'draft', 'reserved-or-cleanup' FROM task_attachment_drafts
  UNION ALL SELECT account_id, 'task-attachments/' || account_id || '/' || task_id || '/' || id,
    'deleted-attachment', 'reserved-or-cleanup' FROM deleted_task_attachments
`;

type InventoryEntry = Readonly<{
  from: string;
  owner: string;
  where?: string;
  retained?: boolean;
}>;

const account = (table: string, where?: string): InventoryEntry => ({
  from: table + " s",
  owner: "s.account_id",
  where,
});
const projectChild = (table: string): InventoryEntry => ({
  from: table + " s LEFT JOIN task_projects p ON p.id=s.project_id",
  owner: "p.account_id",
});
const retained = (entry: InventoryEntry) => ({ ...entry, retained: true });

const mailboxEndpoint = (endpoint: string) => `EXISTS (
  SELECT 1 FROM items i WHERE i.account_id=s.account_id AND i.kind='mail-conversation'
    AND i.id IN (${endpoint})
)`;
const mailTag = mailboxEndpoint("s.item_id");
const mailRelation = mailboxEndpoint("s.first_id, s.second_id");

const inventory = {
  items: account("items", "s.kind <> 'mail-conversation'"),
  saved_views: account("saved_views"),
  tags: account("tags"),
  item_tags: account("item_tags", `NOT ${mailTag}`),
  item_relations: account("item_relations", `NOT ${mailRelation}`),
  item_edges: account("item_edges"),
  item_changes: account("item_changes"),
  tasks: account("tasks"),
  task_projects: account("task_projects"),
  task_runs: account("task_runs"),
  task_changes: account("task_changes"),
  files: account("files"),
  file_objects: account("file_objects"),
  file_changes: account("file_changes"),
  links: { from: "links s", owner: "s.owner_id" },
  link_changes: { from: "link_changes s", owner: "s.owner_id" },
  task_attachments: account("task_attachments"),
  task_attachment_drafts: account("task_attachment_drafts"),
  deleted_task_attachments: account("deleted_task_attachments"),
  project_chat_sessions: projectChild("project_chat_sessions"),
  project_chat_turns: projectChild("project_chat_turns"),
  project_chat_images: projectChild("project_chat_images"),
  object_keys: { from: `(${objectKeys}) s`, owner: "s.account_id" },
  mail_items: retained(account("items", "s.kind = 'mail-conversation'")),
  mail_item_tags: retained(account("item_tags", mailTag)),
  mail_item_relations: retained(account("item_relations", mailRelation)),
  mail_conversations: retained(account("mail_conversations")),
  teams: retained({ from: "teams s", owner: "s.owner_id" }),
  team_memberships: retained(account("team_memberships")),
  account_invitations: retained(account("account_invitations")),
  account_deletions: retained(
    account(
      "account_deletions",
      `EXISTS (
    SELECT 1 FROM account_deletion_objects o WHERE o.account_id=s.account_id AND o.bucket='file'
  ) OR EXISTS (
    SELECT 1 FROM account_object_writes w WHERE w.account_id=s.account_id AND w.bucket='file'
  )`,
    ),
  ),
  account_object_writes: retained(
    account("account_object_writes", "s.bucket = 'file'"),
  ),
  account_deletion_objects: retained(
    account("account_deletion_objects", "s.bucket = 'file'"),
  ),
} satisfies Record<string, InventoryEntry>;

const workspaceTables = new Map([
  ["items", "workspace_items"],
  ["tags", "workspace_tags"],
  ["item_tags", "workspace_item_tags"],
  ["item_relations", "workspace_item_relations"],
  ["item_edges", "workspace_item_edges"],
  ["item_changes", "workspace_item_changes"],
]);

const workspaceContent = new Map<string, string>([
  ["links", "workspace_links"],
  ["files", "workspace_files"],
  ["file_objects", "workspace_file_objects"],
]);

const workspaceTaskContent = new Map([
  ["tasks", "workspace_tasks"],
  ["task_projects", "workspace_task_projects"],
  ["task_runs", "workspace_task_runs"],
  ["task_attachments", "workspace_task_attachments"],
  ["task_attachment_drafts", "workspace_task_attachment_drafts"],
  ["deleted_task_attachments", "workspace_deleted_task_attachments"],
]);

const contentInventory = (
  db: Database,
  name: string,
  table: string,
): InventoryEntry => {
  if (workspaceTaskContent.has(name)) {
    const columns = db
      .query(`SELECT * FROM ${quote(name)} LIMIT 0`)
      .columnNames.filter((column) => column !== "account_id")
      .map(quote);
    return {
      from: `(SELECT workspace_id, ${columns.join(", ")} FROM ${quote(table)}) s`,
      owner: "s.workspace_id",
    };
  }
  if (name === "files")
    return {
      from: "(SELECT workspace_id, item_id, media_type, size, preview_type, document_key FROM workspace_files) s",
      owner: "s.workspace_id",
    };
  if (name === "file_objects")
    return {
      from: `(SELECT key, workspace_id, item_id, kind, state, expires_at FROM workspace_file_objects
      UNION ALL SELECT o.key, m.workspace_id, o.item_id, o.kind, o.state, o.expires_at
      FROM file_objects o JOIN account_initial_workspaces m ON m.account_id = o.account_id
      WHERE o.kind = 'project-chat-image') s`,
      owner: "s.workspace_id",
    };
  return { from: table + " s", owner: "s.workspace_id" };
};

function contentItemGaps(db: Database, workspace: boolean) {
  const prefix = workspace ? "workspace_" : "";
  const scope = workspace ? "workspace_id" : "account_id";
  const linkScope = workspace ? "workspace_id" : "owner_id";
  const link = `l.${linkScope}=i.${scope} AND l.id=i.id`;
  const file = `f.${scope}=i.${scope} AND f.item_id=i.id`;
  return {
    missingLinkItems: count(
      db,
      `SELECT count(*) FROM ${prefix}links l
      WHERE ${validItemId("l.id")} AND NOT EXISTS (
        SELECT 1 FROM ${prefix}items i WHERE ${link}
        AND i.kind='link' AND i.title=${normalizedLinkSql} AND i.created_at=l.saved_at)`,
    ),
    orphanLinkItems: count(
      db,
      `SELECT count(*) FROM ${prefix}items i WHERE i.kind='link'
      AND NOT EXISTS (SELECT 1 FROM ${prefix}links l WHERE ${link})`,
    ),
    missingFileItems: count(
      db,
      `SELECT count(*) FROM ${prefix}files f
      WHERE NOT EXISTS (SELECT 1 FROM ${prefix}items i WHERE ${file} AND i.kind='file')`,
    ),
    orphanFileItems: count(
      db,
      `SELECT count(*) FROM ${prefix}items i WHERE i.kind='file'
      AND NOT EXISTS (SELECT 1 FROM ${prefix}files f WHERE ${file})`,
    ),
  };
}

const sourceTables = [
  ...Object.keys(inventory).filter(
    (name) =>
      ![
        "object_keys",
        "mail_items",
        "mail_item_tags",
        "mail_item_relations",
      ].includes(name),
  ),
  "accounts",
  "account_initial_workspaces",
  "workspace_items",
];

type Fingerprint = { count: number; digest: string };
type Fingerprints = Record<string, Fingerprint>;
type Scope = {
  account: string;
  workspace: string;
  source: Fingerprints;
  projected: Fingerprints;
};
const count = (db: Database, sql: string) =>
  db.query<{ total: number }, []>(`SELECT (${sql}) AS total`).get()!.total;
const encode = (value: unknown) =>
  JSON.stringify(value, (_key, cell: unknown) =>
    typeof cell === "bigint"
      ? { integer: cell.toString() }
      : cell instanceof Uint8Array
        ? { blob: Buffer.from(cell).toString("hex") }
        : cell,
  ) + "\n";

const mac = (key: Uint8Array, domain: string) =>
  createHmac("sha256", key).update(domain + "\n");

function fingerprints(
  db: Database,
  name: string,
  { from, owner, where }: InventoryEntry,
  key: Uint8Array,
  project = false,
) {
  const scope = project ? "m.workspace_id" : owner;
  // Order by every stored column. This gives the same digest after a dump
  // and restore, including tables with no stable rowid or with composite keys.
  const columns = db.query(`SELECT s.* FROM ${from} LIMIT 0`).columnNames;
  const order = columns.map((column) => `s.${quote(column)} COLLATE BINARY`);
  const result = new Map<string | null, Fingerprint>();
  const rows = db.query<
    { audit_scope: string | null } & Record<string, unknown>,
    []
  >(
    `SELECT ${scope} AS audit_scope, s.* FROM ${from}
     ${project ? `JOIN account_initial_workspaces m ON m.account_id=${owner}` : ""}
     ${where ? `WHERE ${where}` : ""}
     ORDER BY audit_scope COLLATE BINARY, ${order.join(", ")}`,
  );
  rows.safeIntegers(true);
  let previous: string | null = null;
  let digest = mac(key, name);
  let size = 0;
  const finish = () => {
    if (size)
      result.set(previous, { count: size, digest: digest.digest("hex") });
  };
  for (const { audit_scope, ...row } of rows.iterate()) {
    if (audit_scope !== previous) {
      finish();
      previous = audit_scope;
      digest = mac(key, name);
      size = 0;
    }
    if (owner.startsWith("s.")) delete row[owner.slice(2)];
    digest.update(encode(row));
    size++;
  }
  finish();
  return result;
}

// Run inside the audit's snapshot transaction with the saved-view checks.
export function auditSoupWorkspaces(db: Database, key: Uint8Array) {
  if (key.length !== 32) throw new Error("Expected a 32-byte audit key.");
  const issues = db.query<Record<string, number>, []>(checksSql).get()!;
  const migrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_item_changes'",
      )
      .get() !== null;
  const contentMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_file_objects'",
      )
      .get() !== null;
  const tasksMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_tasks'",
      )
      .get() !== null;
  const personalViewsMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_views'",
      )
      .get() !== null;
  const workspaceViewsMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_saved_views'",
      )
      .get() !== null;
  const privateMailMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE name='deleted_contact_mail_relations'",
      )
      .get() !== null;
  const planningMigrated =
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='planning_goals'",
      )
      .get() !== null;
  const privatePlanning: Record<string, InventoryEntry> = planningMigrated
    ? {
        planning_goals: retained(projectChild("planning_goals")),
        planning_history: retained(projectChild("planning_history")),
        planning_jobs: retained(projectChild("planning_jobs")),
        decisions: retained({
          from: "decisions s LEFT JOIN planning_goals g ON g.id = s.goal_id LEFT JOIN task_projects p ON p.id = g.project_id",
          owner: "p.account_id",
        }),
      }
    : {};
  if (
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_approvals'",
      )
      .get()
  )
    privatePlanning.task_approvals = retained({
      from: "task_approvals s",
      owner: "s.actor_id",
    });
  if (
    db
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_claim_failures'",
      )
      .get()
  )
    privatePlanning.task_claim_failures = retained({
      from: "task_claim_failures s",
      owner: "s.account_id",
    });
  for (const table of [
    "automatic_planning_settings",
    "automatic_planning_turns",
  ]) {
    if (
      db
        .query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
        .get(table)
    )
      privatePlanning[table] = retained(projectChild(table));
  }
  issues.invalidWorkspaceMailKeys = migrated
    ? count(
        db,
        `
    WITH mail_ids AS (
      SELECT workspace_id, id FROM workspace_items WHERE kind = 'mail-conversation'
      UNION
      SELECT w.workspace_id, i.id FROM account_initial_workspaces w JOIN items i
        ON i.account_id = w.account_id AND i.kind = 'mail-conversation'
    )
    SELECT (SELECT count(*) FROM workspace_items WHERE kind = 'mail-conversation')
      + (SELECT count(*) FROM workspace_item_relations r JOIN mail_ids i
        ON i.workspace_id = r.workspace_id AND i.id IN (r.first_id, r.second_id))
      + (SELECT count(*) FROM workspace_item_edges r JOIN mail_ids i
        ON i.workspace_id = r.workspace_id AND i.id IN (r.source_id, r.target_id))
      + (SELECT count(*) FROM workspace_item_tags t JOIN mail_ids i
        ON i.workspace_id = t.workspace_id AND i.id = t.item_id)
      + (SELECT count(*) FROM workspace_item_changes k WHERE EXISTS (
        SELECT 1 FROM mail_ids i WHERE i.workspace_id = k.workspace_id
          AND (i.id = k.id OR (k.resource IN ('related','dependency') AND i.id = k.second_id))
      ) OR (k.resource IN ('related','dependency') AND (
        NOT EXISTS (SELECT 1 FROM workspace_item_changes i WHERE i.workspace_id = k.workspace_id AND i.resource = 'item' AND i.id = k.id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = k.workspace_id AND i.id = k.id AND i.kind = 'view')
        OR NOT EXISTS (SELECT 1 FROM workspace_item_changes i WHERE i.workspace_id = k.workspace_id AND i.resource = 'item' AND i.id = k.second_id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = k.workspace_id AND i.id = k.second_id AND i.kind = 'view')
      )))`,
      )
    : 0;
  issues.orphanDeletedContactMailRelations = privateMailMigrated
    ? count(
        db,
        `
    SELECT count(*) FROM deleted_contact_mail_relations r WHERE NOT EXISTS (
      SELECT 1 FROM contact_deletions d WHERE d.id = r.contact_id AND d.directory_owner_id = r.account_id
    )`,
      )
    : 0;
  const destinations = new Map([
    ...(migrated ? workspaceTables : []),
    ...(contentMigrated ? workspaceContent : []),
    ...(tasksMigrated ? workspaceTaskContent : []),
  ]);
  Object.assign(issues, contentItemGaps(db, contentMigrated));
  issues.workspaceObjectReferenceGaps = contentMigrated
    ? count(
        db,
        `
    SELECT count(*) FROM workspace_files f
    LEFT JOIN account_initial_workspaces m ON m.workspace_id=f.workspace_id
    WHERE (f.document_key IS NULL AND (
      f.upload_key IS NULL OR (m.account_id IS NOT NULL AND f.upload_key <> m.account_id || '/' || f.item_id)
      OR (m.account_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM workspace_file_objects o WHERE o.workspace_id=f.workspace_id
          AND o.item_id=f.item_id AND o.key=f.upload_key AND o.kind='upload' AND o.state='live'
      ))
    )) OR (f.document_key IS NOT NULL AND (f.upload_key IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM workspace_file_objects o WHERE o.workspace_id=f.workspace_id
        AND o.item_id=f.item_id AND o.key=f.document_key AND o.kind='body' AND o.state='live'
    )))`,
      )
    : 0;
  const mirrored = hasTaskViewMirror(db);
  const relatedTables = [
    ...(mirrored ? ["task_views"] : []),
    ...new Set([...sourceTables, ...destinations.values()]),
    ...Object.keys(privatePlanning),
    ...(personalViewsMigrated ? ["personal_views"] : []),
    ...(workspaceViewsMigrated ? ["workspace_saved_views"] : []),
    ...(privateMailMigrated ? ["deleted_contact_mail_relations"] : []),
  ];
  const tableNames = relatedTables.map((name) => `'${name}'`).join(",");
  const dependentTables = [...relatedTables, "workspace_item_publications"];
  const schemaNames = dependentTables.map((name) => `'${name}'`).join(",");
  const inheritedRows = new Map<string, number>();
  if (migrated) {
    issues.populatedWorkspaceItems = 0;
    for (const table of destinations.values()) {
      const rows = db.query<{ workspace_id: string; total: number }, []>(
        `SELECT workspace_id, count(*) AS total FROM ${table} s
         WHERE NOT EXISTS (SELECT 1 FROM account_initial_workspaces m WHERE m.workspace_id=s.workspace_id)
         GROUP BY workspace_id`,
      );
      for (const { workspace_id, total } of rows.iterate()) {
        inheritedRows.set(
          workspace_id,
          (inheritedRows.get(workspace_id) ?? 0) + total,
        );
        issues.populatedWorkspaceItems += total;
      }
    }
  }
  issues.invalidMappings! += count(
    db,
    `SELECT count(*) FROM account_initial_workspaces
      WHERE NOT ${validItemId("workspace_id")}`,
  );
  issues.missingItemProjections = count(
    db,
    `SELECT count(*) FROM (
      SELECT account_id, id, 'project' AS kind FROM task_projects
      UNION ALL SELECT account_id, id, 'tag' FROM tags WHERE ${validItemId("id")}
      UNION ALL SELECT owner_id, id, 'link' FROM links WHERE ${validItemId("id")}
    ) s WHERE NOT EXISTS (
      SELECT 1 FROM items i WHERE i.account_id=s.account_id AND i.id=s.id AND i.kind=s.kind
    )`,
  );
  issues.foreignKeyViolations = 0;
  for (const table of relatedTables) {
    for (const _ of db
      .query(`PRAGMA foreign_key_check(${quote(table)})`)
      .iterate())
      issues.foreignKeyViolations++;
  }
  // Require review when a migration adds an FK dependent to the inventory.
  issues.uninventoriedDependents = count(
    db,
    `SELECT count(*) FROM sqlite_schema t
      JOIN pragma_foreign_key_list(t.name) f
      WHERE t.type='table' AND f."table" IN (
        'items','tasks','files','task_projects','tags','file_objects','task_views','saved_views',
        'workspace_items','workspace_tags','workspace_tasks','workspace_task_projects'
      ) AND t.name NOT IN (${tableNames})`,
  );
  issues.missingMappingsForRows = 0;
  issues.projectionDifferences = 0;

  const fingerprint = (domain: string, id: string) =>
    mac(key, domain).update(encode(id)).digest("hex");
  const scopes = new Map<string, { workspaceId: string; report: Scope }>();
  const mapped = db.query<{ account_id: string; workspace_id: string }, []>(
    "SELECT account_id, workspace_id FROM account_initial_workspaces",
  );
  for (const { account_id, workspace_id } of mapped.iterate()) {
    scopes.set(account_id, {
      workspaceId: workspace_id,
      report: {
        account: fingerprint("account", account_id),
        workspace: fingerprint("workspace", workspace_id),
        source: {},
        projected: {},
      },
    });
  }

  const canProject =
    !issues.missingMappings &&
    !issues.duplicateMappings &&
    !issues.invalidMappings;
  const retainedScopes = new Map<string, Fingerprints>();
  const auditedInventory: Record<string, InventoryEntry> = {
    ...inventory,
    ...(mirrored ? { task_views: account("task_views") } : {}),
    ...privatePlanning,
    ...(privateMailMigrated
      ? {
          deleted_contact_mail_relations: retained(
            account("deleted_contact_mail_relations"),
          ),
        }
      : {}),
    ...(personalViewsMigrated
      ? { personal_views: retained(account("personal_views")) }
      : {}),
    ...(workspaceViewsMigrated
      ? {
          workspace_saved_views: retained({
            from: "workspace_saved_views s LEFT JOIN teams w ON w.id=s.workspace_id",
            owner: "w.owner_id",
          }),
        }
      : {}),
  };
  for (const [name, entry] of Object.entries(auditedInventory)) {
    const source = fingerprints(db, name, entry, key);
    if (entry.retained) {
      for (const [owner, digest] of source) {
        const label = fingerprint("retained account", owner ?? "");
        const records = retainedScopes.get(label) ?? {};
        records[name] = digest;
        retainedScopes.set(label, records);
      }
      continue;
    }
    for (const [owner, digest] of source)
      if (owner === null || !scopes.has(owner))
        issues.missingMappingsForRows += digest.count;
    if (!canProject) continue;
    const destination = destinations.get(name);
    const projected = destination
      ? fingerprints(db, name, contentInventory(db, name, destination), key)
      : fingerprints(db, name, entry, key, true);
    const empty = { count: 0, digest: mac(key, name).digest("hex") };
    for (const [owner, { workspaceId, report: scope }] of scopes) {
      const before = source.get(owner) ?? empty;
      const after = projected.get(workspaceId) ?? empty;
      scope.source[name] = before;
      scope.projected[name] = after;
      if (before.count !== after.count || before.digest !== after.digest)
        issues.projectionDifferences++;
    }
  }
  const otherWorkspaces = db
    .query<{ id: string }, []>(
      `SELECT id FROM teams WHERE NOT EXISTS (
        SELECT 1 FROM account_initial_workspaces m WHERE m.workspace_id=teams.id
      )`,
    )
    .all()
    .map(({ id }) => ({
      workspace: fingerprint("workspace", id),
      inheritedRows: inheritedRows.get(id) ?? 0,
    }))
    .sort((a, b) => a.workspace.localeCompare(b.workspace));
  const schema = mac(key, "schema");
  for (const row of db
    .query(
      `SELECT type, name, tbl_name, sql FROM sqlite_schema
       WHERE tbl_name IN (${schemaNames})
       ORDER BY type, name`,
    )
    .iterate())
    schema.update(encode(row));

  return {
    version: 3,
    keyId: mac(key, "audit key").digest("hex"),
    schemaDigest: schema.digest("hex"),
    linkOutboxSequenceDigest: mac(key, "link outbox sequence")
      .update(
        encode(
          db
            .query("SELECT seq FROM sqlite_sequence WHERE name='link_changes'")
            .safeIntegers(true)
            .get(),
        ),
      )
      .digest("hex"),
    issues,
    initialWorkspaces: [...scopes.values()]
      .map(({ report }) => report)
      .sort((a, b) => a.account.localeCompare(b.account)),
    unassignedWorkspaces: otherWorkspaces,
    retainedAccountData: Object.fromEntries(
      [...retainedScopes].sort(([a], [b]) => a.localeCompare(b)),
    ),
    inventory: {
      legacyItemIds: count(
        db,
        `SELECT count(*) FROM items WHERE NOT ${validItemId("id")}`,
      ),
      legacyCatalogIds: count(
        db,
        `SELECT count(*) FROM (
          SELECT id FROM tags UNION ALL SELECT id FROM links
        ) WHERE NOT ${validItemId("id")}`,
      ),
      hiddenViews: count(
        db,
        "SELECT count(*) FROM saved_views WHERE deleted_receipt IS NOT NULL",
      ),
      itemTombstones: count(
        db,
        `SELECT count(*) FROM item_changes c
          WHERE resource='item' AND NOT EXISTS (
            SELECT 1 FROM items i WHERE i.account_id=c.account_id AND i.id=c.id
          )`,
      ),
      pendingTeamInvitations: count(
        db,
        "SELECT count(*) FROM team_memberships WHERE accepted_at IS NULL",
      ),
      pendingAccountInvitations: count(
        db,
        "SELECT count(*) FROM account_invitations WHERE consumed_at IS NULL",
      ),
    },
  };
}

export const workspaceAuditHasGaps = (
  report: ReturnType<typeof auditSoupWorkspaces>,
) => Object.values(report.issues).some((value) => value !== 0);
