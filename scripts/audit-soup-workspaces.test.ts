import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itemsFormat } from "../apps/web/src/item-sync-contract.ts";
import { testD1Database } from "../apps/web/src/server/d1-test-adapter.ts";
import { probeItemFeed } from "../apps/web/src/server/replica-release-probe.ts";
import { readItemPage } from "../apps/web/src/server/item-sync.ts";
import { auditWorkspaceSnapshot, runSoupAudit } from "./audit-soup.ts";
import { workspaceAuditHasGaps } from "./audit-soup-workspaces.ts";
import { retireDeliveryColumns } from "./fixtures/retire-delivery-columns.ts";
import {
  seedSoupWorkspaceFixture,
  soupFixture as f,
  writeSoupWorkspaceFixture,
  upgradeSoupWorkspaceFixture,
} from "./fixtures/soup-workspaces.ts";

const key = new Uint8Array(32).fill(47);
const audit = (db: Database) => auditWorkspaceSnapshot(db, key);

it("accounts for both copies of a shared item ID, legacy rows and retained cleanup without writing", async () => {
  using db = new Database(":memory:");
  await seedSoupWorkspaceFixture(db);
  db.exec("PRAGMA query_only=ON");
  const report = audit(db);
  expect(workspaceAuditHasGaps(report)).toBe(false);
  expect(report.initialWorkspaces).toHaveLength(3);
  expect(
    new Set(report.initialWorkspaces.map((scope) => scope.workspace)).size,
  ).toBe(3);
  expect(report.unassignedWorkspaces).toHaveLength(2);
  expect(
    report.unassignedWorkspaces.every(
      ({ inheritedRows }) => inheritedRows === 0,
    ),
  ).toBe(true);
  expect(report.inventory).toEqual({
    legacyItemIds: 1,
    legacyCatalogIds: 2,
    hiddenViews: 1,
    itemTombstones: 1,
    pendingTeamInvitations: 1,
    pendingAccountInvitations: 1,
  });
  expect(
    report.initialWorkspaces.map(({ source }) => source.tasks!.count).sort(),
  ).toEqual([0, 2, 3]);
  expect(
    report.initialWorkspaces
      .map(({ source }) => source.object_keys!.count)
      .sort(),
  ).toEqual([0, 3, 6]);
  for (const scope of report.initialWorkspaces)
    expect(scope.source).toEqual(scope.projected);
  expect(
    Object.values(report.retainedAccountData).some(
      (scope) =>
        scope.account_deletion_objects?.count === 1 &&
        scope.account_object_writes?.count === 1,
    ),
  ).toBe(true);
  expect(
    Object.values(report.retainedAccountData).some(
      (scope) =>
        scope.mail_items?.count === 1 && scope.mail_conversations?.count === 1,
    ),
  ).toBe(true);
  expect(audit(db)).toEqual(report);

  db.exec("PRAGMA query_only=OFF");
  await upgradeSoupWorkspaceFixture(db);
  const migrated = audit(db);
  expect(migrated.version).toBe(5);
  expect(migrated).not.toHaveProperty("linkOutboxSequenceDigest");
  for (const { source, projected } of migrated.initialWorkspaces) {
    expect(source).not.toHaveProperty("link_changes");
    expect(projected).not.toHaveProperty("link_changes");
  }
  const d1 = testD1Database(db);
  expect(await probeItemFeed(d1, f.owner)).toEqual({
    items: true,
    projects: true,
    tasks: true,
    files: true,
    links: true,
    tags: true,
    contacts: true,
    relationships: true,
    dependencies: true,
  });
  const pages = await Promise.all(
    [f.owner, f.teammate].map((account) =>
      readItemPage(d1, account, 0, itemsFormat),
    ),
  );
  for (const [index, title] of [
    "Fixture owner task",
    "Fixture teammate task",
  ].entries()) {
    const item = pages[index]!.changes.find(
      (change) => change.kind === "item" && change.id === f.sharedTask,
    );
    expect(item).toMatchObject({ value: { title } });
  }
});

it("fingerprints live Tasks and Files versions independently of retired delivery columns", async () => {
  using db = new Database(":memory:");
  await seedSoupWorkspaceFixture(db);
  await upgradeSoupWorkspaceFixture(db, { beforeDeliveryRetirement: true });
  const baseline = audit(db);
  expect(workspaceAuditHasGaps(baseline)).toBe(false);

  db.exec(`
    UPDATE task_changes SET projected_version = -1;
    UPDATE file_changes SET projected_version = 'stale';
  `);
  expect(audit(db)).toEqual(baseline);

  retireDeliveryColumns(db);
  const withoutColumns = audit(db);
  expect(withoutColumns.initialWorkspaces).toEqual(baseline.initialWorkspaces);
  expect(workspaceAuditHasGaps(withoutColumns)).toBe(false);

  for (const table of ["task_changes", "file_changes"]) {
    db.exec(`
      SAVEPOINT counter;
      UPDATE ${table} SET version=version+1 WHERE account_id='${f.owner}';
    `);
    const changed = audit(db);
    expect(workspaceAuditHasGaps(changed)).toBe(false);
    for (const [index, scope] of changed.initialWorkspaces.entries()) {
      const before = withoutColumns.initialWorkspaces[index]!;
      expect(scope.source[table]!.count).toBe(before.source[table]!.count);
      expect(scope.source[table]).toEqual(scope.projected[table]);
    }
    expect(
      changed.initialWorkspaces.filter(
        (scope, index) =>
          scope.source[table]!.digest !==
          withoutColumns.initialWorkspaces[index]!.source[table]!.digest,
      ),
    ).toHaveLength(1);
    db.exec("ROLLBACK TO counter; RELEASE counter");
  }

  db.exec(`
    UPDATE task_changes SET version=9007199254740992 WHERE account_id='${f.owner}';
    UPDATE file_changes SET version='invalid' WHERE account_id='${f.owner}';
    DELETE FROM workspace_files WHERE item_id='${f.file}';
    DELETE FROM item_changes WHERE account_id='${f.owner}' AND resource='item' AND id='${f.sharedTask}';
  `);
  const invalid = audit(db);
  expect(invalid.issues).toMatchObject({
    invalidReplicaCounters: 2,
    orphanFileItems: 1,
    missingChangeKeys: 1,
  });
  expect(workspaceAuditHasGaps(invalid)).toBe(true);
});

it("finds Links projection and publication gaps after removing the outbox", async () => {
  using db = new Database(":memory:");
  await seedSoupWorkspaceFixture(db);
  await upgradeSoupWorkspaceFixture(db);
  const where = `WHERE account_id='${f.owner}' AND id='${f.link}'`;
  for (const [sql, finding] of [
    [`DELETE FROM items ${where}`, "missingLinkItems"],
    [
      `INSERT INTO items VALUES ('${f.owner}','${crypto.randomUUID()}','link','Orphan','r',1,1)`,
      "orphanLinkItems",
    ],
    [
      `DELETE FROM item_changes ${where} AND resource='item'`,
      "missingChangeKeys",
    ],
    [
      `UPDATE item_changes SET version=0 ${where} AND resource='item'`,
      "invalidChangeKeys",
    ],
  ] as const) {
    expect(audit(db).issues[finding]).toBe(0);
    db.exec("SAVEPOINT link_drift");
    db.exec(sql);
    const report = audit(db);
    expect(report.issues[finding]).toBeGreaterThan(0);
    expect(workspaceAuditHasGaps(report)).toBe(true);
    db.exec("ROLLBACK TO link_drift; RELEASE link_drift");
  }
});

it("detects a missing mapping and a dependency whose other endpoint exists only in another account", async () => {
  using db = new Database(":memory:");
  await seedSoupWorkspaceFixture(db);
  db.exec(`
    DELETE FROM account_initial_workspaces WHERE account_id='${f.teammate}';
    PRAGMA foreign_keys=OFF;
    DROP TRIGGER item_edges_immutable;
    UPDATE item_edges SET target_id='${f.otherTask}';
    PRAGMA query_only=ON;
  `);
  const report = audit(db);
  expect(report.issues).toMatchObject({
    missingMappings: 1,
    invalidDependencyEndpoints: 1,
    foreignKeyViolations: 1,
    missingChangeKeys: 1,
  });
  expect(report.issues.missingMappingsForRows).toBeGreaterThan(0);
  expect(workspaceAuditHasGaps(report)).toBe(true);
});

it("finds an ambiguous destination, cross-account references and bad publication versions", async () => {
  using db = new Database(":memory:");
  await seedSoupWorkspaceFixture(db);
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP TRIGGER create_initial_workspace;
    DROP TRIGGER provision_account_workspace;
    DROP TRIGGER protect_initial_workspace_membership;
    ALTER TABLE account_initial_workspaces RENAME TO original_mappings;
    CREATE TABLE account_initial_workspaces AS SELECT * FROM original_mappings;
    UPDATE account_initial_workspaces SET workspace_id=(
      SELECT workspace_id FROM original_mappings WHERE account_id='${f.owner}'
    ) WHERE account_id='${f.teammate}';
    UPDATE tasks SET project_id='${f.project}' WHERE account_id='${f.owner}' AND item_id='${f.sharedTask}';
    UPDATE item_changes SET version=0 WHERE account_id='${f.teammate}' AND id='${f.sharedTask}';
  `);
  expect(audit(db).issues).toMatchObject({
    duplicateMappings: 1,
    invalidMappings: 1,
    collidingItemIds: 1,
    crossAccountTaskProjects: 1,
    invalidChangeKeys: 1,
  });
});

it("compares independently reopened snapshots and detects equal-count drift without revealing record data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "soup-workspace-test-"));
  try {
    const fixture = join(directory, "fixture");
    await writeSoupWorkspaceFixture(fixture);
    const database = join(fixture, "database.sqlite");
    {
      using db = new Database(database);
      db.exec("PRAGMA foreign_keys=ON");
      await upgradeSoupWorkspaceFixture(db);
    }
    const restored = join(directory, "restored.sqlite");
    const baseline = join(directory, "baseline.json");
    const args = (path: string) => [
      "--workspaces",
      path,
      "--key-file",
      join(fixture, "audit.key"),
    ];
    const before = await Bun.file(database).bytes();
    const result = await runSoupAudit(args(database));
    expect(result.code).toBe(0);
    for (const privateValue of [
      "Fixture owner task",
      f.teammate,
      f.project,
      f.converted,
      "private-fixture@",
      "fixture-claim-secret",
      "task-attachments/",
      "documents/",
    ])
      expect(result.output).not.toContain(privateValue);
    await Bun.write(baseline, result.output);
    expect(await Bun.file(database).bytes()).toEqual(before);

    using source = new Database(database, { readonly: true });
    await Bun.write(restored, source.serialize());
    const compare = () =>
      runSoupAudit([...args(restored), "--compare", baseline]);
    expect(await compare()).toMatchObject({
      code: 0,
      output: expect.stringContaining('"matches": true'),
    });
    await Bun.write(
      baseline,
      JSON.stringify({ ...JSON.parse(result.output), version: 4 }),
    );
    expect(await compare()).toEqual({
      code: 2,
      output:
        "The workspace audit baseline uses report version 4. Expected version 5.",
    });
    await Bun.write(baseline, result.output);

    using copy = new Database(restored);
    copy
      .query(
        "UPDATE items SET title='Different private data' WHERE account_id=? AND id=?",
      )
      .run(f.owner, f.sharedTask);
    const changed = await compare();
    expect(changed.code).toBe(1);
    expect(changed.output).toContain('"matches": false');
    expect(changed.output).not.toContain("Different private data");
    expect(JSON.parse(changed.output).inventory).toEqual(
      JSON.parse(result.output).inventory,
    );
    expect(workspaceAuditHasGaps(JSON.parse(changed.output))).toBe(false);
    expect(
      (await runSoupAudit(args(join(directory, "missing.sqlite")))).code,
    ).toBe(2);
    expect(await Bun.file(join(directory, "missing.sqlite")).exists()).toBe(
      false,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
