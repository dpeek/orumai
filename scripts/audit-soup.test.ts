import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyFilters } from "../apps/web/src/tasks-filters.ts";
import { auditContacts } from "./audit-contacts.ts";
import { auditFiles } from "./audit-files.ts";
import { auditLinks } from "./audit-links.ts";
import {
  auditSoup,
  auditWorkspaceSnapshot,
  runSoupAudit,
  soupAuditSql,
  soupHasGaps,
} from "./audit-soup.ts";
import { workspaceAuditHasGaps } from "./audit-soup-workspaces.ts";
import { retireDeliveryColumns } from "./fixtures/retire-delivery-columns.ts";
import {
  retireTaskViewMirror,
  taskViewRetirementMigration,
} from "./fixtures/retire-task-view-mirror.ts";
import { auditTags } from "./audit-tags.ts";
import { auditTasks } from "./audit-tasks.ts";
import { mirrorTableExists } from "./task-view-mirror-schema.ts";

const fixture = async (db: Database) => {
  const root = new URL("../apps/web/drizzle/", import.meta.url).pathname;
  const migrations = [...new Bun.Glob("*/migration.sql").scanSync(root)].sort();
  const mirrorDrop = migrations.indexOf(
    `${taskViewRetirementMigration}/migration.sql`,
  );
  // Start with the last mirrored schema so tests can audit both sides of the drop.
  for (const file of migrations.slice(0, mirrorDrop)) {
    db.exec(await Bun.file(root + file).text());
  }
  const project = crypto.randomUUID();
  const view = crypto.randomUUID();
  const filters = JSON.stringify(emptyFilters);
  db.exec(`
    PRAGMA foreign_keys=ON;
    INSERT INTO accounts (id,active,security_revision) VALUES ('owner',1,'r'),('other',1,'r');
    INSERT INTO task_projects VALUES ('${project}','owner','Private project','https://example.org/private','main',1,'Private notes');
    INSERT INTO items VALUES
      ('owner','${crypto.randomUUID()}','task','Private task','${crypto.randomUUID()}',1,1),
      ('owner','${crypto.randomUUID()}','file','Private file','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id,project_id) SELECT account_id,id,'${project}' FROM items WHERE kind='task';
    INSERT INTO files SELECT account_id,id,'image/png',7,NULL,NULL FROM items WHERE kind='file';
    INSERT INTO tags VALUES ('owner','${crypto.randomUUID()}','Private tag','private tag');
    INSERT INTO links VALUES ('${crypto.randomUUID()}','owner','https://private.example.org/',1);
    INSERT INTO task_views VALUES
      ('owner','${view}','Private view',1,'${filters}','priority',NULL),
      ('other','${view}','Private hidden',2,'${filters}','due','${crypto.randomUUID()}');
  `);
  const migrateAfterMirrorDrop = async () => {
    for (const file of migrations.slice(mirrorDrop + 1)) {
      db.exec(await Bun.file(root + file).text());
    }
  };
  return { project, view, migrateAfterMirrorDrop };
};

it("checks Tasks and Files integrity with or without the retired delivery columns", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  db.exec(`
    INSERT INTO task_changes (account_id, version, projected_version) VALUES ('owner',2,1);
    INSERT INTO file_changes (account_id, version, projected_version) VALUES ('owner',1,'stale');
  `);
  const read = () => {
    const report = auditSoup(db);
    expect(report.tasks).toEqual(auditTasks(db));
    expect(report.files).toEqual(auditFiles(db));
    return report;
  };
  const clean = read();
  expect(clean.tags).toEqual(auditTags(db));
  expect(clean.links).toEqual(auditLinks(db));
  expect(clean.projects).toMatchObject({ projects: 1, items: 1 });
  expect(clean.views).toMatchObject({
    views: 2,
    taskViews: 2,
    mirrors: 2,
    hiddenViews: 1,
    hiddenTaskViewsWithoutItemKey: 1,
  });
  expect(soupHasGaps(clean)).toBe(false);
  expect(JSON.stringify(clean)).not.toContain("Private");

  for (const withDeliveryColumns of [true, false]) {
    if (!withDeliveryColumns) retireDeliveryColumns(db);
    expect(read()).toEqual(clean);
    db.exec(`
      SAVEPOINT audit_drift;
      UPDATE task_changes SET version = 'invalid';
      UPDATE file_changes SET version = -1;
      DELETE FROM item_changes WHERE resource='item';
    `);
    const missingKeys = read();
    for (const key of ["projects", "views", "tasks", "files", "tags"] as const)
      expect(missingKeys[key].missingItemKeys).toBe(1);
    expect(missingKeys.links.incompleteAccounts).toBe(1);
    expect(missingKeys.tasks.invalidCounters).toBe(1);
    expect(missingKeys.files.invalidCounters).toBe(1);
    expect(soupHasGaps(missingKeys)).toBe(true);

    db.exec("UPDATE items SET kind='tag' WHERE kind IN ('task','file')");
    const missingItems = read();
    expect(missingItems.tasks.missingItems).toBe(1);
    expect(missingItems.files.missingItems).toBe(1);
    expect(soupHasGaps(missingItems)).toBe(true);
    db.exec("ROLLBACK TO audit_drift; RELEASE audit_drift");
  }
});

it("compares project and mirror records within the same account even when global counts balance", async () => {
  using db = new Database(":memory:");
  const { project, view } = await fixture(db);
  // Simulate an interrupted rollout with a missing and an orphaned mirror.
  db.exec(`
    DELETE FROM items WHERE id='${project}';
    INSERT INTO items VALUES ('other','${project}','project','Private project','${crypto.randomUUID()}',1,1);
    DROP TRIGGER legacy_task_views_delete;
    DROP TRIGGER legacy_task_views_insert;
    DROP TRIGGER legacy_task_views_update;
    DELETE FROM task_views WHERE account_id='owner';
    INSERT INTO task_views VALUES ('owner','${crypto.randomUUID()}','Private view',1,'{}','due',NULL);
    UPDATE task_views SET deleted_receipt = NULL WHERE id='${view}';
    PRAGMA query_only=ON;
  `);
  const report = auditSoup(db);
  expect(report.projects).toMatchObject({
    projects: 1,
    items: 1,
    incompleteAccounts: 2,
    missingItems: 1,
    orphanItems: 1,
  });
  expect(report.views).toMatchObject({
    taskViews: 2,
    mirrors: 2,
    missingMirrors: 1,
    orphanMirrors: 1,
    mismatchedMirrors: 1,
    mismatchedVisibility: 1,
  });
  expect(soupHasGaps(report)).toBe(true);
});

it("checks every mirrored field on a hidden view, including one with no published key", async () => {
  using db = new Database(":memory:");
  const { view } = await fixture(db);
  db.exec("DROP TRIGGER legacy_task_views_update");
  for (const edit of [
    "name = 'Private stale name'",
    "created_at = created_at + 1",
    "filters = json_set(filters, '$.statuses', json('[\"completed\"]'))",
    "sort = 'updated'",
    "deleted_receipt = 'Private stale receipt'",
  ]) {
    db.exec("SAVEPOINT drift");
    db.run(
      `UPDATE task_views SET ${edit} WHERE account_id = 'other' AND id = ?`,
      [view],
    );
    const report = auditSoup(db);
    expect(report.views).toMatchObject({
      mirrors: 2,
      mismatchedMirrors: 1,
      mismatchedVisibility: 0,
      hiddenTaskViewsWithoutItemKey: 1,
    });
    expect(soupHasGaps(report)).toBe(true);
    expect(JSON.stringify(report)).not.toContain("Private");
    db.exec("ROLLBACK TO drift; RELEASE drift");
  }

  db.run(
    "INSERT INTO item_changes (account_id, resource, id, version) VALUES ('other', 'item', ?, 0)",
    [view],
  );
  const report = auditSoup(db);
  expect(report.views).toMatchObject({
    hiddenTaskViewsWithoutItemKey: 0,
    missingItemKeys: 0,
    invalidItemKeys: 1,
  });
  expect(soupHasGaps(report)).toBe(true);
});

const driftTaskView = (db: Database) =>
  db.transaction(() => {
    const { sql } = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE name = 'legacy_task_views_update'",
      )
      .get()!;
    db.exec("DROP TRIGGER legacy_task_views_update");
    db.exec(
      "UPDATE task_views SET name = 'Stale title' WHERE account_id = 'owner'",
    );
    db.exec(sql);
  })();

it("audits mirror drift and partial retirement without hiding other findings", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  const key = new Uint8Array(32);
  const workspace = () => auditWorkspaceSnapshot(db, key);

  driftTaskView(db);
  const drift = auditSoup(db);
  expect(drift.views).toMatchObject({
    mismatchedMirrors: 1,
    mirrorSchemaGaps: 0,
  });
  expect(soupHasGaps(drift)).toBe(true);
  expect(workspace().issues.invalidSavedViews).toBe(1);

  db.exec("INSERT INTO task_changes (account_id, version) VALUES ('owner', -1)");
  for (const ddl of [
    "DROP TRIGGER task_views_account_required",
    "DROP TABLE task_views",
  ]) {
    db.exec("SAVEPOINT partial");
    db.exec(ddl);
    const counts = auditSoup(db);
    const report = workspace();
    expect(counts.views.mirrorSchemaGaps).toBe(1);
    expect(counts.tasks.invalidCounters).toBe(1);
    expect(soupHasGaps(counts)).toBe(true);
    expect(report.issues.invalidSavedViews).toBeGreaterThan(0);
    expect(report.issues.invalidReplicaCounters).toBe(1);
    expect(workspaceAuditHasGaps(report)).toBe(true);
    expect(() => retireTaskViewMirror(db)).toThrow("complete task view mirror");
    db.exec("ROLLBACK TO partial; RELEASE partial");
  }
});

it("checks canonical definitions, metadata, Related and active publication keys after retirement", async () => {
  using db = new Database(":memory:");
  const { view } = await fixture(db);
  const key = new Uint8Array(32);
  const workspace = () => auditWorkspaceSnapshot(db, key);
  db.run(
    `INSERT INTO item_relations
    SELECT 'owner', min(id, ?1), max(id, ?1) FROM items WHERE account_id = 'owner' AND kind = 'task'`,
    [view],
  );
  retireTaskViewMirror(db);
  const clean = auditSoup(db);
  expect(clean.views).toMatchObject({
    mirrorPresent: 0,
    mirrors: 0,
    hiddenTaskViewsWithoutItemKey: 1,
  });
  expect(soupHasGaps(clean)).toBe(false);
  expect(workspaceAuditHasGaps(workspace())).toBe(false);
  for (const [field, sql] of [
    [
      "invalidDefinitions",
      "UPDATE saved_views SET definition = 'private invalid JSON' WHERE account_id = 'owner'",
    ],
    [
      "invalidDefinitions",
      "UPDATE saved_views SET definition = json_set(definition, '$.layout', 'list') WHERE account_id = 'owner'",
    ],
    [
      "invalidMetadata",
      "UPDATE items SET revision = 'invalid' WHERE account_id = 'owner' AND kind = 'view'",
    ],
    [
      "missingItemKeys",
      "DELETE FROM item_changes WHERE account_id = 'owner' AND resource = 'item' AND id = ?1",
    ],
    [
      "missingRelatedKeys",
      "DELETE FROM item_changes WHERE account_id = 'owner' AND resource = 'related' AND ?1 IN (id, second_id)",
    ],
    [
      "workspaceKeyGaps",
      "DELETE FROM workspace_item_changes WHERE resource = 'item' AND id = ?1",
    ],
  ] as const) {
    db.exec("SAVEPOINT corruption");
    db.run(sql, sql.includes("?1") ? [view] : []);
    const counts = auditSoup(db);
    const report = workspace();
    expect(counts.views[field]).toBeGreaterThan(0);
    expect(report.savedViews[field]).toBe(counts.views[field]);
    expect(soupHasGaps(counts)).toBe(true);
    expect(workspaceAuditHasGaps(report)).toBe(true);
    db.exec("ROLLBACK TO corruption; RELEASE corruption");
  }
});

it("validates independent workspace views even when their IDs also exist on the account feed", async () => {
  using db = new Database(":memory:");
  const { view } = await fixture(db);
  retireTaskViewMirror(db);
  const workspace = crypto.randomUUID();
  const related = crypto.randomUUID();
  db.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Independent', 'owner')",
    [workspace],
  );
  db.run(
    `INSERT INTO workspace_items VALUES
    (?1, ?2, 'view', 'Workspace view', ?3, 1, 1),
    (?1, ?4, 'task', 'Related task', ?3, 1, 1)`,
    [workspace, view, crypto.randomUUID(), related],
  );
  db.run("INSERT INTO workspace_saved_views VALUES (?, ?, ?)", [
    workspace,
    view,
    JSON.stringify({
      source: "search",
      query: { query: "", type: "all", tagIds: [], workspaceIds: [workspace] },
      sort: "default",
      layout: "list",
      grouped: false,
      columns: ["title"],
    }),
  ]);
  db.run(
    "INSERT INTO workspace_item_relations VALUES (?1, min(?2, ?3), max(?2, ?3))",
    [workspace, view, related],
  );
  expect(auditSoup(db).views).toMatchObject({
    invalidWorkspaceViews: 0,
    missingRelatedKeys: 0,
  });
  db.run("DELETE FROM workspace_item_changes WHERE workspace_id = ?", [
    workspace,
  ]);
  expect(auditSoup(db).views).toMatchObject({
    invalidWorkspaceViews: 1,
    missingRelatedKeys: 1,
    missingItemKeys: 0,
  });
  const report = auditWorkspaceSnapshot(db, new Uint8Array(32));
  expect(report.savedViews).toMatchObject({
    invalidWorkspaceViews: 1,
    missingRelatedKeys: 1,
  });
  expect(report.issues.invalidSavedViews).toBe(2);
});

it("rolls back all mirror DDL if a post-drop integrity check fails", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.run("INSERT INTO workspace_saved_views VALUES (?, ?, '{}')", [
    crypto.randomUUID(),
    crypto.randomUUID(),
  ]);
  const before = db
    .query("SELECT * FROM sqlite_schema ORDER BY type, name")
    .all();
  expect(() => retireTaskViewMirror(db)).toThrow("broken foreign keys");
  expect(
    db.query("SELECT * FROM sqlite_schema ORDER BY type, name").all(),
  ).toEqual(before);
  expect(auditSoup(db).views).toMatchObject({
    mirrors: 2,
    mirrorSchemaGaps: 0,
  });
});

it("flags omitted legacy tags and item keys unreachable from a fresh cursor", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  db.exec("INSERT INTO tags VALUES ('owner','legacy','Old','old')");
  const legacy = auditSoup(db);
  expect(legacy.tags.legacyIds).toBe(1);
  expect(soupHasGaps(legacy)).toBe(true);
  db.exec(`
    DELETE FROM tags WHERE id='legacy';
    UPDATE item_changes SET version=0 WHERE id IN (SELECT id FROM links);
    UPDATE item_changes SET version=-1 WHERE resource='item' AND id IN (SELECT id FROM tags);
    PRAGMA query_only=ON;
  `);
  const report = auditSoup(db);
  expect(report.links.incompleteAccounts).toBe(1);
  expect(report.tags.missingItemKeys).toBe(1);
  expect(soupHasGaps(report)).toBe(true);
});

it("detects project metadata drift and malformed view JSON without returning record contents", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  db.exec(`
    UPDATE items SET title = 'Stale' WHERE kind='project';
    DROP TRIGGER legacy_task_views_update;
    DROP TRIGGER saved_views_legacy_update;
    UPDATE task_views SET filters='Private invalid JSON' WHERE account_id='owner';
    UPDATE saved_views SET definition='Private invalid JSON' WHERE account_id='other';
    PRAGMA query_only=ON;
  `);
  const report = auditSoup(db);
  expect(report.projects.invalidMetadata).toBe(1);
  expect(report.views.invalidMetadata).toBe(1);
  expect(report.views.mismatchedMirrors).toBe(1);
  expect(soupHasGaps(report)).toBe(true);
  expect(JSON.stringify(report)).not.toContain("Private");
});

it("opens snapshots read-only and prints the same fixed statement for D1", async () => {
  const directory = await mkdtemp(join(tmpdir(), "soup-audit-"));
  const path = join(directory, "private.sqlite");
  try {
    const missing = await runSoupAudit([path]);
    expect(missing.code).toBe(2);
    expect(missing.output).not.toContain(path);
    expect(await Bun.file(path).exists()).toBe(false);
    using db = new Database(path);
    const { migrateAfterMirrorDrop } = await fixture(db);
    retireTaskViewMirror(db);
    await migrateAfterMirrorDrop();
    const before = Bun.hash(await Bun.file(path).bytes());
    const report = await runSoupAudit([path]);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.output)).toEqual(auditSoup(db));
    expect(Bun.hash(await Bun.file(path).bytes())).toBe(before);
    db.exec("INSERT INTO task_changes (account_id, version) VALUES ('owner',1)");
    expect((await runSoupAudit([path])).code).toBe(0);
    expect((await runSoupAudit([path, "--require-drained"])).code).toBe(2);
    expect((await runSoupAudit(["--require-drained", path])).code).toBe(2);
    db.exec("UPDATE task_changes SET version=-1");
    expect((await runSoupAudit([path])).code).toBe(1);
    expect(await runSoupAudit(["--sql"])).toEqual({
      code: 0,
      output: soupAuditSql,
    });
    expect(new TextEncoder().encode(soupAuditSql).length).toBeLessThan(100_000);
    expect(soupAuditSql).toMatch(/^SELECT [^;]+;$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const queryAtD1Depth = (path: string, sql: string) => {
  const query = Bun.spawnSync(
    ["sqlite3", "-batch", "-bail", "-readonly", "-init", "/dev/null", path],
    {
      stdin: new TextEncoder().encode(`.output /dev/null
.limit expr_depth 100
.output stdout
.mode json
${sql}
`),
    },
  );
  expect(query.exitCode, query.stderr.toString()).toBe(0);
  return JSON.parse(query.stdout.toString()) as unknown[];
};

it("reads the populated Soup snapshot at D1's expression-depth limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "soup-audit-depth-"));
  const path = join(directory, "fixture.sqlite");
  try {
    using db = new Database(path);
    const { view } = await fixture(db);
    const contact = crypto.randomUUID();
    const deleted = crypto.randomUUID();
    db.exec(`
      INSERT INTO people (id, directory_owner_id, name, revision) VALUES
        ('${contact}', 'owner', 'Private contact', '${crypto.randomUUID()}'),
        ('${deleted}', 'other', 'Private deleted contact', '${crypto.randomUUID()}');
      INSERT INTO contact_deletions
        (id, directory_owner_id, receipt, revision, name, kind, addresses, domains, expires_at)
      SELECT id, directory_owner_id, '${crypto.randomUUID()}', revision, name, kind, '[]', '[]', 1
      FROM people WHERE id = '${deleted}';
      DELETE FROM people WHERE id = '${deleted}';
    `);

    const compareCounts = () => {
      const report = auditSoup(db);
      expect(queryAtD1Depth(path, soupAuditSql)).toEqual([
        Object.fromEntries(
          Object.entries(report).flatMap(([group, section]) =>
            Object.entries(section).map(([field, value]) => [
              `${group}_${field}`,
              value,
            ]),
          ),
        ),
      ]);
      expect(report.tasks).toEqual(auditTasks(db));
      expect(report.files).toEqual(auditFiles(db));
      expect(report.tags).toEqual(auditTags(db));
      expect(report.links).toEqual(auditLinks(db));
      const { projection } = auditContacts(db, new Uint8Array(32));
      expect(projection).toMatchObject({
        eligible: report.contacts.eligible,
        workspaceItems: report.contacts.items,
      });
      return { report, projection };
    };

    const healthy = compareCounts();
    expect(soupHasGaps(healthy.report)).toBe(false);
    expect(healthy.report.contacts).toMatchObject({
      directoryRecords: 1,
      eligible: 1,
      items: 1,
    });
    expect(healthy.projection).toMatchObject({
      tombstones: 1,
      summaryGaps: 0,
      keyGaps: 0,
    });

    db.run(
      "DELETE FROM workspace_item_changes WHERE resource = 'kind' AND second_id = 'contact' AND id = ?",
      [contact],
    );
    const missing = compareCounts();
    expect(soupHasGaps(missing.report)).toBe(true);
    expect(missing.report.contacts).toMatchObject({
      incompleteAccounts: 1,
      orphanItems: 0,
      orphanMarkers: 0,
    });
    expect(missing.projection).toMatchObject({
      tombstones: 1,
      summaryGaps: 0,
      keyGaps: 1,
    });

    db.exec(`
      DROP TRIGGER item_changes_workspace_delete;
      DELETE FROM item_changes WHERE resource = 'kind' AND second_id = 'contact' AND id = '${deleted}';
      DROP TRIGGER legacy_task_views_update;
      UPDATE task_views SET deleted_receipt = NULL WHERE account_id = 'other' AND id = '${view}';
    `);
    const inconsistent = compareCounts();
    expect(soupHasGaps(inconsistent.report)).toBe(true);
    expect(inconsistent.report.views).toMatchObject({
      hiddenViews: 1,
      mismatchedMirrors: 1,
    });
    expect(inconsistent.report.contacts).toMatchObject({
      incompleteAccounts: 2,
      orphanItems: 0,
      orphanMarkers: 1,
    });
    expect(inconsistent.projection).toMatchObject({
      tombstones: 0,
      summaryGaps: 0,
      keyGaps: 3,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const schemaDetectionSql = `SELECT ${mirrorTableExists} AS present;`;
const d1Result = (...results: unknown[]) =>
  Response.json({
    success: true,
    result: [{ success: true, results }],
  });

const mockD1 = (directory: string, query: (sql: string) => Response) => {
  const requests: Request[] = [];
  vi.stubEnv("ALCHEMY_HOME", directory);
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "fixture");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture-secret");
  vi.stubEnv("CLOUDFLARE_AUTH_PROFILE", "");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    requests.push(request.clone());
    if (url.endsWith("/settings"))
      return Response.json({
        success: true,
        result: {
          bindings: [
            { name: "DB", type: "d1", id: "fixture-db" },
            ...[
              "INBOX_MESSAGES",
              "SENT_MESSAGES",
              "PROFILE_PHOTOS",
              "VAULT_FILES",
            ].map((name) => ({ name, type: "r2_bucket", bucket_name: name })),
          ],
        },
      });
    const { sql } = (await request.json()) as { sql: string };
    return query(sql);
  });
  return {
    requests,
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    },
  };
};

it("audits populated mirrored and canonical fixtures over D1 at expression depth 100", async () => {
  const directory = await mkdtemp(join(tmpdir(), "soup-audit-d1-"));
  const path = join(directory, "fixture.sqlite");
  try {
    using db = new Database(path);
    const { view, migrateAfterMirrorDrop } = await fixture(db);
    db.exec(`
      INSERT INTO task_changes (account_id, version, projected_version) VALUES ('owner',1,2);
      INSERT INTO file_changes (account_id, version, projected_version) VALUES ('owner',2,0);
    `);
    db.run(
      `INSERT INTO item_relations
      SELECT 'owner', min(id, ?1), max(id, ?1) FROM items WHERE account_id = 'owner' AND kind = 'task'`,
      [view],
    );
    const mirrorTrigger = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE name = 'saved_views_legacy_update'",
      )
      .get()!.sql;
    const readProduction = async (code: number) => {
      const result = await runSoupAudit(["--production"]);
      expect(result.code, result.output).toBe(code);
      expect(result.output).not.toMatch(/private|fixture-secret/i);
      return JSON.parse(result.output) as ReturnType<typeof auditSoup>;
    };
    using d1 = mockD1(directory, (sql) => {
      expect(new TextEncoder().encode(sql).length).toBeLessThan(100_000);
      expect(sql).toMatch(/^SELECT [^;]+;$/);
      return d1Result(...queryAtD1Depth(path, sql));
    });
    const mirrored = await readProduction(0);
    expect(mirrored).toEqual(auditSoup(db));
    expect(mirrored.views).toMatchObject({ mirrorPresent: 1, mirrors: 2 });

    driftTaskView(db);
    expect((await readProduction(1)).views).toMatchObject({
      mismatchedMirrors: 1,
      mirrorSchemaGaps: 0,
    });

    retireTaskViewMirror(db);
    await migrateAfterMirrorDrop();
    const retired = await readProduction(0);
    expect(retired).toEqual(auditSoup(db));
    expect(retired.views).toMatchObject({
      mirrorPresent: 0,
      mirrors: 0,
      hiddenTaskViewsWithoutItemKey: 1,
      missingItemKeys: 0,
    });
    retireDeliveryColumns(db);
    expect(await readProduction(0)).toEqual(retired);
    const linkKey = "WHERE resource='item' AND id IN (SELECT id FROM links)";
    const { version } = db
      .query<{ version: number }, []>(
        `SELECT version FROM item_changes ${linkKey}`,
      )
      .get()!;
    db.exec(`UPDATE item_changes SET version=0 ${linkKey}`);
    const drift = await readProduction(1);
    expect(drift.links).toEqual(auditLinks(db));
    expect(drift.links.incompleteAccounts).toBe(1);
    db.run(`UPDATE item_changes SET version=? ${linkKey}`, [version]);

    db.exec(`
      ${mirrorTrigger};
      UPDATE task_changes SET version = -1;
    `);
    const partial = await readProduction(1);
    expect(partial.views).toMatchObject({
      mirrorPresent: 0,
      mirrorSchemaGaps: 1,
    });
    expect(partial.tasks.invalidCounters).toBe(1);
    db.exec("DROP TRIGGER saved_views_legacy_update");

    db.run(
      `DELETE FROM item_changes WHERE account_id = 'owner'
        AND ((resource = 'item' AND id = ?1)
          OR (resource = 'related' AND ?1 IN (id, second_id)))`,
      [view],
    );
    const missing = await readProduction(1);
    expect(missing.views).toMatchObject({
      missingItemKeys: 1,
      missingRelatedKeys: 1,
    });
    expect(missing.tasks.invalidCounters).toBe(1);

    db.exec(
      "UPDATE saved_views SET definition = 'Private invalid JSON' WHERE account_id = 'owner'",
    );
    const malformed = await readProduction(1);
    expect(malformed.views.invalidMetadata).toBe(1);
    expect(malformed.tasks.invalidCounters).toBe(1);

    db.exec(`
      UPDATE file_changes SET version = 'invalid';
      DELETE FROM item_changes WHERE resource='item'
        AND id IN (SELECT id FROM items WHERE kind IN ('task','file'));
    `);
    const deliveryDrift = await readProduction(1);
    for (const resource of ["tasks", "files"] as const)
      expect(deliveryDrift[resource]).toMatchObject({
        invalidCounters: 1,
        missingItemKeys: 1,
      });
    db.exec("UPDATE items SET kind='tag' WHERE kind IN ('task','file')");
    const missingDeliveryItems = await readProduction(1);
    expect(missingDeliveryItems.tasks.missingItems).toBe(1);
    expect(missingDeliveryItems.files.missingItems).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("only sends built-in queries and suppresses raw D1 responses and credentials", async () => {
  using db = new Database(":memory:");
  await fixture(db);
  const directory = await mkdtemp(join(tmpdir(), "soup-audit-auth-"));
  const row = db.query(soupAuditSql).get()!;
  let detect = () => d1Result({ present: 1 });
  let aggregate = () => d1Result({ ...row, extra: "private body" });
  try {
    using d1 = mockD1(directory, (sql) =>
      sql === schemaDetectionSql ? detect() : aggregate(),
    );
    const { requests } = d1;
    for (const args of [
      [],
      ["--production", "arg"],
      ["--sql", "--production"],
      ["--production=arg"],
      ["--require-drained"],
      ["--require-drained", "--sql"],
      ["--production", "--require-drained"],
    ])
      expect((await runSoupAudit(args)).code).toBe(2);
    expect(requests).toHaveLength(0);
    const result = await runSoupAudit(["--production"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toEqual(auditSoup(db));
    expect(requests).toHaveLength(3);
    expect(requests[0]!.url).toMatch(/\/workers\/scripts\/orumai\/settings$/);
    for (const [request, sql] of [
      [requests[1]!, schemaDetectionSql],
      [requests[2]!, soupAuditSql],
    ] as const) {
      expect(request.method).toBe("POST");
      expect(request.url).toMatch(
        /\/accounts\/fixture\/d1\/database\/fixture-db\/query$/,
      );
      expect(request.redirect).toBe("error");
      expect(await request.json()).toEqual({ sql });
    }
    aggregate = () => d1Result({ ...row, contacts_incompleteAccounts: 1 });
    expect((await runSoupAudit(["--production"])).code).toBe(1);

    const expectFailure = async () => {
      const failure = await runSoupAudit(["--production"]);
      expect(failure).toEqual({
        code: 2,
        output: "Could not read all Soup audit counts.",
      });
    };
    for (const invalid of [undefined, "1", true, -1, 2, null]) {
      detect = () => d1Result({ present: invalid, extra: "private data" });
      const before = requests.length;
      await expectFailure();
      expect(requests).toHaveLength(before + 2);
    }
    detect = () => new Response("private invalid JSON");
    await expectFailure();
    detect = () => d1Result({ present: 1 });

    for (const invalid of [
      { success: false, errors: ["private failure"] },
      { success: true, result: [{ success: true, results: [null] }] },
      {
        success: true,
        result: [
          {
            success: true,
            results: [{ ...row, tasks_tasks: "private data" }],
          },
        ],
      },
      {
        success: true,
        result: [
          {
            success: true,
            results: [{ ...row, contacts_orphanMarkers: undefined }],
          },
        ],
      },
      { success: true, result: [{ success: true, results: [] }] },
      { success: true, result: [{ success: false, results: [row] }] },
      { success: true, result: [{ success: true, results: [row, row] }] },
    ]) {
      aggregate = () => Response.json(invalid);
      await expectFailure();
    }
    aggregate = () => new Response("private failure", { status: 500 });
    await expectFailure();
    aggregate = () => d1Result({ ...row, views_mirrorPresent: 0 });
    await expectFailure();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
