import { Database } from "bun:sqlite";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { Schema } from "effect";
import { contactsCoverWorkspace } from "../apps/web/src/server/contact-item-projection.ts";
import {
  projectProjectionSource,
  projectsCoverAccount,
  validProject,
} from "../apps/web/src/server/item-sync.ts";
import { validItemId } from "../apps/web/src/server/items-store.ts";
import { auditContacts, contactsAuditHasGaps } from "./audit-contacts.ts";
import { countAudit } from "./audit-counts.ts";
import { filesAudit } from "./audit-files.ts";
import { linksAudit } from "./audit-links.ts";
import {
  auditSoupWorkspaces,
  workspaceAuditHasGaps,
} from "./audit-soup-workspaces.ts";
import { tagsAudit } from "./audit-tags.ts";
import { tasksAudit } from "./audit-tasks.ts";
import { openSource } from "./backup/cloudflare.ts";
import { Manifest } from "./backup/snapshot.ts";
import { cloudflareEnvironment } from "./cloudflare-env.ts";

const projectsAudit = countAudit(
  `WITH owners(account_id) AS (
    SELECT account_id FROM task_projects
    UNION SELECT account_id FROM items WHERE kind = 'project'
  ), projections AS (
    SELECT i.id IS NULL AS missingItem, c.id IS NULL AS missingKey,
      ${validItemId("p.id")} AS validId, ${validProject} AS validMetadata
    ${projectProjectionSource}
  )
  SELECT count(*) AS accounts,
    (SELECT count(*) FROM task_projects) AS projects,
    (SELECT count(*) FROM items WHERE kind = 'project') AS items,
    count(*) FILTER (WHERE NOT (${projectsCoverAccount("owners.account_id")})) AS incompleteAccounts,
    (SELECT count(*) FROM projections WHERE missingItem) AS missingItems,
    (SELECT count(*) FROM items i WHERE i.kind = 'project' AND NOT EXISTS (
      SELECT 1 FROM task_projects p WHERE p.account_id = i.account_id AND p.id = i.id
    )) AS orphanItems,
    (SELECT count(*) FROM projections WHERE NOT missingItem AND missingKey) AS missingItemKeys,
    (SELECT count(*) FROM projections WHERE NOT validId) AS legacyIds,
    (SELECT count(*) FROM projections WHERE NOT missingItem AND NOT validMetadata) AS invalidMetadata
  FROM owners;`,
  ["accounts", "projects", "items"],
  [
    "incompleteAccounts",
    "missingItems",
    "orphanItems",
    "missingItemKeys",
    "legacyIds",
    "invalidMetadata",
  ],
);

// Hidden task views migrated from the original table may never have had
// a published item key. They still need a mirror with the same receipt.
const viewsAudit = countAudit(
  `WITH definitions AS (
    SELECT account_id, item_id, deleted_receipt,
      CASE WHEN json_valid(definition) THEN definition END AS doc
    FROM saved_views
  ), views AS (
    SELECT *, json_extract(doc, '$.source') AS source FROM definitions
  )
  SELECT count(*) AS views,
    (SELECT count(*) FROM items WHERE kind = 'view') AS items,
    count(*) FILTER (WHERE v.source = 'tasks') AS taskViews,
    (SELECT count(*) FROM task_views) AS mirrors,
    count(*) FILTER (WHERE v.deleted_receipt IS NOT NULL) AS hiddenViews,
    count(*) FILTER (WHERE v.source = 'tasks' AND v.deleted_receipt IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM item_changes k WHERE k.account_id = v.account_id AND k.id = v.item_id
          AND k.resource = 'item' AND k.second_id = ''
      )) AS hiddenTaskViewsWithoutItemKey,
    count(*) FILTER (WHERE i.id IS NULL) AS missingItems,
    (SELECT count(*) FROM items x WHERE x.kind = 'view' AND NOT EXISTS (
      SELECT 1 FROM saved_views s WHERE s.account_id = x.account_id AND s.item_id = x.id
    )) AS orphanItems,
    count(*) FILTER (WHERE v.deleted_receipt IS NULL AND c.id IS NULL) AS missingItemKeys,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM item_changes k WHERE k.account_id = v.account_id AND k.id = v.item_id
        AND k.resource = 'item' AND (k.second_id <> '' OR typeof(k.version) <> 'integer'
          OR k.version NOT BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})
    )) AS invalidItemKeys,
    count(*) FILTER (WHERE NOT ${validItemId("v.item_id")}) AS legacyIds,
    count(*) FILTER (WHERE v.source IS NULL OR v.source NOT IN ('tasks','files','search')
      OR (v.source <> 'tasks' AND v.deleted_receipt IS NOT NULL)
      OR (i.id IS NOT NULL AND (NOT ${validItemId("i.revision")}
        OR typeof(i.updated_at) <> 'integer' OR typeof(i.created_at) <> 'integer'))) AS invalidMetadata,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NULL) AS missingMirrors,
    (SELECT count(*) FROM task_views m WHERE NOT EXISTS (
      SELECT 1 FROM views s WHERE s.account_id = m.account_id AND s.item_id = m.id AND s.source = 'tasks'
    )) AS orphanMirrors,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NOT NULL
      AND (t.deleted_receipt IS NULL) <> (v.deleted_receipt IS NULL)) AS mismatchedVisibility,
    count(*) FILTER (WHERE v.source = 'tasks' AND t.id IS NOT NULL AND (
      t.name IS NOT i.title OR t.created_at IS NOT i.created_at
      OR t.deleted_receipt IS NOT v.deleted_receipt
      OR t.sort IS NOT json_extract(v.doc, '$.sort')
      OR json_type(v.doc, '$.query.filters') IS NOT 'object'
      OR CASE WHEN json_valid(t.filters) THEN json(t.filters) IS NOT json_extract(v.doc,'$.query.filters') ELSE 1 END
    )) AS mismatchedMirrors
  FROM views v
  LEFT JOIN items i ON i.account_id = v.account_id AND i.id = v.item_id AND i.kind = 'view'
  LEFT JOIN item_changes c ON c.account_id = v.account_id AND c.id = v.item_id
    AND c.resource = 'item' AND c.second_id = ''
    AND typeof(c.version) = 'integer' AND c.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
  LEFT JOIN task_views t ON t.account_id = v.account_id AND t.id = v.item_id;`,
  [
    "views",
    "items",
    "taskViews",
    "mirrors",
    "hiddenViews",
    "hiddenTaskViewsWithoutItemKey",
  ],
  [
    "missingItems",
    "orphanItems",
    "missingItemKeys",
    "invalidItemKeys",
    "legacyIds",
    "invalidMetadata",
    "missingMirrors",
    "orphanMirrors",
    "mismatchedVisibility",
    "mismatchedMirrors",
  ],
);

// Count incomplete owners directly in the aggregate. Nesting coverage in a
// scalar count subquery exceeds D1's expression-depth limit when SQLite
// compiles the combined audit.
const contactsAudit = countAudit(
  `WITH owners AS (
    SELECT directory_owner_id AS account_id FROM people WHERE account_id IS NULL AND directory_owner_id IS NOT NULL
    UNION SELECT directory_owner_id FROM contact_deletions
    UNION SELECT account_id FROM items WHERE kind = 'contact'
    UNION SELECT account_id FROM item_changes WHERE resource = 'kind' AND second_id = 'contact'
  )
  SELECT
    (SELECT count(*) FROM people WHERE account_id IS NULL AND directory_owner_id IS NOT NULL) AS directoryRecords,
    (SELECT count(*) FROM workspace_contact_sources) AS eligible,
    (SELECT count(*) FROM workspace_items WHERE kind = 'contact') AS items,
    count(*) FILTER (WHERE NOT ${contactsCoverWorkspace("m.workspace_id", "owners.account_id")}) AS incompleteAccounts,
    (SELECT count(*) FROM workspace_items i WHERE i.kind = 'contact' AND NOT EXISTS (
      SELECT 1 FROM workspace_contact_sources s WHERE s.workspace_id = i.workspace_id AND s.id = i.id
    )) AS orphanItems,
    (SELECT count(*) FROM workspace_item_changes w WHERE w.resource = 'kind' AND w.second_id = 'contact' AND NOT EXISTS (
      SELECT 1 FROM account_initial_workspaces m JOIN item_changes k ON k.account_id = m.account_id
       AND k.resource = 'kind' AND k.second_id = 'contact' AND k.id = w.id
      WHERE m.workspace_id = w.workspace_id
    )) AS orphanMarkers
  FROM owners LEFT JOIN account_initial_workspaces m USING (account_id);`,
  ["directoryRecords", "eligible", "items"],
  ["incompleteAccounts", "orphanItems", "orphanMarkers"],
);

const audits = {
  tasks: tasksAudit,
  files: filesAudit,
  tags: tagsAudit,
  links: linksAudit,
  projects: projectsAudit,
  views: viewsAudit,
  contacts: contactsAudit,
};

type Report = {
  [K in keyof typeof audits]: ReturnType<(typeof audits)[K]["read"]>;
};
const groups = Object.entries(audits);

// A single statement gives the counts the same snapshot, even while
// writers are active. Only fixed, aggregate columns can leave the database.
const auditSql = (contactsSql: string) => `SELECT ${groups
  .flatMap(([name, audit]) =>
    audit.fields.map((key) => `${name}.${key} AS ${name}_${key}`),
  )
  .join(",\n  ")}
FROM ${groups
  .map(
    ([name, audit]) =>
      `(${(name === "contacts" ? contactsSql : audit.sql).replace(/;$/, "")}) AS ${name}`,
  )
  .join("\nCROSS JOIN ")};`;
export const soupAuditSql = auditSql(contactsAudit.sql);

// The populated upgrade rehearsal also audits the pre-publication database.
const beforeContactsSql = auditSql(`SELECT
  count(*) AS directoryRecords, 0 AS eligible, 0 AS items,
  count(DISTINCT directory_owner_id) AS incompleteAccounts,
  0 AS orphanItems, 0 AS orphanMarkers
FROM people WHERE account_id IS NULL AND directory_owner_id IS NOT NULL`);

const counts = (row: unknown) => {
  if (!row || typeof row !== "object")
    throw new Error("Missing aggregate counts.");
  return Object.fromEntries(
    groups.map(([name, audit]) => [
      name,
      Object.fromEntries(
        audit.fields.map((key) => {
          const value = (row as Record<string, unknown>)[name + "_" + key];
          if (
            typeof value !== "number" ||
            !Number.isSafeInteger(value) ||
            value < 0
          )
            throw new Error("Invalid aggregate counts.");
          return [key, value];
        }),
      ),
    ]),
  ) as Report;
};

export const auditSoup = (db: Database) => {
  const hasContacts = db
    .query(
      "SELECT 1 FROM sqlite_schema WHERE type = 'view' AND name = 'workspace_contact_sources'",
    )
    .get();
  return counts(db.query(hasContacts ? soupAuditSql : beforeContactsSql).get());
};
export const soupHasGaps = (report: Report, { requireDrained = false } = {}) =>
  (requireDrained &&
    (report.tasks.legacyLagAccounts > 0 ||
      report.files.legacyLagAccounts > 0)) ||
  report.tags.legacyIds > 0 ||
  groups.some(([name, audit]) => {
    const section: Record<string, number> = report[name as keyof Report];
    return audit.gaps.some((key) => section[key]! > 0);
  });

const productionCounts = async () => {
  const { account, database } = await openSource("orumai");
  const env = await cloudflareEnvironment();
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(database)}/query`,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ sql: soupAuditSql }),
    },
  );
  if (!response.ok) throw new Error("D1 query failed.");
  const data = (await response.json()) as {
    success: boolean;
    result: { success: boolean; results: unknown[] }[];
  };
  if (
    data.success !== true ||
    !Array.isArray(data.result) ||
    data.result.length !== 1 ||
    data.result[0]?.success !== true ||
    !Array.isArray(data.result[0].results) ||
    data.result[0].results.length !== 1
  )
    throw new Error("Invalid D1 query result.");
  return counts(data.result[0].results[0]);
};

async function runSnapshotAudit(
  mode: "contacts" | "workspaces",
  args: readonly string[],
) {
  const contacts = mode === "contacts";
  const name = contacts ? "Contacts" : "workspace";
  const usage = `Use --${mode} <snapshot.sqlite> --key-file <32-byte-key> [--compare <baseline.json>]${contacts ? " [--photo-manifest <restored-manifest.json>]" : ""}.`;
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        "key-file": { type: "string", multiple: true },
        compare: { type: "string", multiple: true },
        "photo-manifest": { type: "string", multiple: true },
      },
    });
  } catch {
    return { code: 2, output: usage };
  }
  const [snapshot] = parsed.positionals;
  const {
    "key-file": keys,
    compare,
    "photo-manifest": manifests,
  } = parsed.values;
  if (
    !snapshot ||
    parsed.positionals.length !== 1 ||
    keys?.length !== 1 ||
    (compare && compare.length !== 1) ||
    (manifests && (!contacts || manifests.length !== 1))
  )
    return { code: 2, output: usage };
  try {
    const key = await Bun.file(keys[0]!).bytes();
    if (key.length !== 32)
      return {
        code: 2,
        output: `The ${name} audit key file must contain exactly 32 bytes.`,
      };
    const manifest = manifests
      ? Schema.decodeUnknownSync(Manifest)(await Bun.file(manifests[0]!).json())
      : undefined;
    using db = new Database(snapshot, { readonly: true });
    const { report, hasGaps } = contacts
      ? auditSnapshot(
          db,
          key,
          (source, secret) => auditContacts(source, secret, manifest),
          contactsAuditHasGaps,
        )
      : auditSnapshot(db, key, auditWorkspaceSnapshot, workspaceAuditHasGaps);
    if (!compare)
      return {
        code: hasGaps ? 1 : 0,
        output: JSON.stringify(report, null, 2),
      };
    const baseline = await Bun.file(compare[0]!).json();
    if (
      baseline?.version !== report.version ||
      baseline?.keyId !== report.keyId
    )
      return {
        code: 2,
        output: `The ${name} audit baseline uses a different report version or key.`,
      };
    const comparable =
      contacts && !("projection" in baseline) && "projection" in report
        ? Object.fromEntries(
            Object.entries(report).filter(([key]) => key !== "projection"),
          )
        : report;
    const matches = isDeepStrictEqual(baseline, comparable);
    return {
      code: !matches || hasGaps ? 1 : 0,
      output: JSON.stringify({ ...report, comparison: { matches } }, null, 2),
    };
  } catch {
    return {
      code: 2,
      output: `Could not read the ${name} audit snapshot, schema, key file, baseline or manifest.`,
    };
  }
}

const auditSnapshot = <A>(
  db: Database,
  key: Uint8Array,
  audit: (db: Database, key: Uint8Array) => A,
  hasGaps: (report: A) => boolean,
) => {
  const report = audit(db, key);
  return { report, hasGaps: hasGaps(report) };
};

export const auditWorkspaceSnapshot = (db: Database, key: Uint8Array) =>
  db.transaction(() => {
    const report = auditSoupWorkspaces(db, key);
    const views = audits.views.read(db);
    report.issues.invalidSavedViews = audits.views.gaps
      .filter((field) => field !== "legacyIds")
      .reduce((total, field) => total + views[field]!, 0);
    return { ...report, savedViews: views };
  })();

export const runSoupAudit = async (args: readonly string[]) => {
  if (args[0] === "--contacts")
    return runSnapshotAudit("contacts", args.slice(1));
  if (args[0] === "--workspaces")
    return runSnapshotAudit("workspaces", args.slice(1));
  if (args.length === 1 && args[0] === "--sql")
    return { code: 0, output: soupAuditSql };
  const requireDrained = args.includes("--require-drained");
  const arg = args.find((value) => value !== "--require-drained");
  if (
    args.length !== (requireDrained ? 2 : 1) ||
    !arg ||
    (arg.startsWith("-") && arg !== "--production")
  ) {
    return {
      code: 2,
      output:
        "Pass a migrated SQLite snapshot path or --production, optionally with --require-drained. Use --sql alone to print the query.",
    };
  }
  try {
    using db =
      arg === "--production" ? null : new Database(arg, { readonly: true });
    const report = db ? auditSoup(db) : await productionCounts();
    return {
      code: soupHasGaps(report, { requireDrained }) ? 1 : 0,
      output: JSON.stringify(report, null, 2),
    };
  } catch {
    return { code: 2, output: "Could not read all Soup audit counts." };
  }
};

if (import.meta.main) {
  const { code, output } = await runSoupAudit(Bun.argv.slice(2));
  if (code === 2) console.error(output);
  else console.log(output);
  process.exitCode = code;
}
