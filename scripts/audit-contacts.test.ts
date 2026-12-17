import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testD1Database } from "../apps/web/src/server/d1-test-adapter.ts";
import {
  listPeople,
  lookupContact,
  readContact,
  readMailProfile,
  restoreContact,
} from "../apps/web/src/server/people-store.ts";
import { auditContacts, contactsAuditHasGaps } from "./audit-contacts.ts";
import { runSoupAudit } from "./audit-soup.ts";
import type { Manifest } from "./backup/snapshot.ts";
import {
  contactsFixture as c,
  seedSoupWorkspaceFixture,
  soupFixture as f,
  upgradeSoupWorkspaceFixture,
  writeSoupWorkspaceFixture,
} from "./fixtures/soup-workspaces.ts";

const key = new Uint8Array(32).fill(63);
const seed = async (db: Database) => {
  await seedSoupWorkspaceFixture(db, { contacts: true });
  await upgradeSoupWorkspaceFixture(db, { beforeContacts: true });
};

it("counts both directory kinds while preserving private lookup, profiles, domain order and Undo", async () => {
  using db = new Database(":memory:");
  await seed(db);
  db.exec("PRAGMA query_only=ON");
  const report = auditContacts(db, key);
  expect(contactsAuditHasGaps(report)).toBe(false);
  expect(report.source).toMatchObject({
    people: { count: 6 },
    addresses: { count: 4 },
    domains: { count: 2 },
    undo: { count: 1 },
  });
  expect(report.owners).toHaveLength(3);
  expect(
    new Set(report.owners.flatMap(({ destinations }) => destinations)).size,
  ).toBe(3);
  expect(report.owners).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        person: expect.objectContaining({
          records: 1,
          missingHistoricalTimestamps: 1,
          photoReferences: 1,
          undoReceipts: 1,
          undoPhotoReferences: 1,
        }),
        company: expect.objectContaining({
          records: 1,
          missingHistoricalTimestamps: 1,
        }),
      }),
      expect.objectContaining({
        person: expect.objectContaining({
          records: 2,
          legacyIds: 1,
          outsidePersonId: 0,
        }),
      }),
      expect.objectContaining({
        person: expect.objectContaining({ records: 1, missingNames: 1 }),
      }),
    ]),
  );
  expect(auditContacts(db, key)).toEqual(report);

  const d1 = testD1Database(db);
  expect(await lookupContact(d1, f.teammate, c.sharedEmail)).toMatchObject({
    id: c.teammatePerson,
  });
  expect(await lookupContact(d1, f.invitee, c.sharedEmail)).toMatchObject({
    id: c.inviteePerson,
    name: "",
  });
  expect(await lookupContact(d1, f.owner, c.sharedEmail)).toBeNull();
  expect(await listPeople(d1, f.owner)).toHaveLength(2);
  expect(await readContact(d1, f.owner, c.company)).toMatchObject({
    domains: c.domains,
  });
  expect(await readContact(d1, f.teammate, c.company)).toBeNull();
  expect(await readMailProfile(d1, [])).toMatchObject({
    id: c.profile,
    addresses: expect.arrayContaining([c.profileAlias]),
  });
  expect(await readContact(d1, f.owner, c.profile)).toBeNull();
  expect(await readContact(d1, f.teammate, c.legacy)).toMatchObject({
    id: c.legacy,
  });

  using rollback = Database.deserialize(db.serialize());
  const previous = testD1Database(rollback);
  expect(await restoreContact(previous, f.invitee, c.receipt, 1)).toBeNull();
  expect(await restoreContact(previous, f.owner, c.receipt, 1)).toBe(c.deleted);
  expect(await lookupContact(previous, f.owner, c.deletedEmail)).toMatchObject({
    photo: c.undoPhoto,
  });
  expect(auditContacts(db, key)).toEqual(report);
});

it("fails closed on occupied keys in either scope, while allowing the same ID in an unrelated workspace", async () => {
  using db = new Database(":memory:");
  await seed(db);
  db.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Fixture unrelated record', ?, 1, 1)",
    [f.emptyTeam, c.person, c.person],
  );
  expect(contactsAuditHasGaps(auditContacts(db, key))).toBe(false);
  db.exec(`
    INSERT INTO items VALUES ('${f.owner}', '${c.company}', 'task', 'Fixture conflicting account record', '${c.company}', 1, 1);
    INSERT INTO items VALUES ('${f.teammate}', '${c.teammatePerson}', 'task', 'Fixture retired record', '${c.company}', 1, 1);
    DELETE FROM items WHERE account_id='${f.teammate}' AND id='${c.teammatePerson}';
    INSERT INTO workspace_items
      SELECT workspace_id, '${c.deleted}', 'file', 'Fixture conflicting workspace record', '${c.deleted}', 1, 1
      FROM account_initial_workspaces WHERE account_id='${f.owner}';
  `);
  const report = auditContacts(db, key);
  expect(report.issues).toMatchObject({
    accountItemCollisions: 2,
    workspaceItemCollisions: 3,
  });
  expect(contactsAuditHasGaps(report)).toBe(true);
});

it("detects absent, conflicting and exposed destinations and corrupt children without repairing them", async () => {
  using db = new Database(":memory:");
  await seed(db);
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP TRIGGER protect_initial_workspace_membership;
    DROP TRIGGER create_initial_workspace;
    DROP TRIGGER provision_account_workspace;
    ALTER TABLE account_initial_workspaces RENAME TO original_mappings;
    CREATE TABLE account_initial_workspaces AS SELECT * FROM original_mappings;
    DELETE FROM account_initial_workspaces WHERE account_id='${f.invitee}';
    UPDATE account_initial_workspaces SET workspace_id=(
      SELECT workspace_id FROM original_mappings WHERE account_id='${f.owner}'
    ) WHERE account_id='${f.teammate}';
    INSERT INTO account_initial_workspaces VALUES ('${f.owner}', '${f.converted}');
    INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
      SELECT workspace_id, '${f.invitee}', 'fixture-private-invite', NULL FROM original_mappings WHERE account_id='${f.owner}';
    INSERT INTO workspace_item_readers (workspace_id, account_id)
      SELECT workspace_id, '${f.invitee}' FROM original_mappings WHERE account_id='${f.owner}';
    INSERT INTO person_addresses VALUES ('orphan@example.invalid', '${f.owner}', 'missing-person');
    UPDATE person_addresses SET owner_account_id='${f.owner}' WHERE person_id='${c.teammatePerson}';
    INSERT INTO company_domains VALUES ('orphan.example.invalid', 'missing-company', 0);
    UPDATE company_domains SET company_id='${c.person}' WHERE position=1;
    UPDATE people SET photo='${c.undoPhoto}' WHERE id='${c.person}';
    UPDATE contact_deletions SET addresses='not an array';
    PRAGMA query_only=ON;
  `);
  const report = auditContacts(db, key);
  expect(report.issues).toMatchObject({
    missingMappings: 1,
    conflictingMappings: 2,
    invalidDestinations: 2,
    destinationsWithMemberships: 3,
    destinationsWithOtherReaders: 3,
    destinationsWithoutOwnerGrant: 2,
    orphanedAddresses: 1,
    invalidAddressParents: 1,
    orphanedDomains: 1,
    invalidDomainParents: 1,
    sharedPhotoKeys: 1,
    invalidUndoReceipts: 1,
  });
  expect(contactsAuditHasGaps(report)).toBe(true);
  expect(auditContacts(db, key)).toEqual(report);
});

it("compares private read-only copies and detects equal-count drift and missing photo objects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "soup-contacts-test-"));
  try {
    const fixture = join(directory, "fixture");
    const objects = await writeSoupWorkspaceFixture(fixture, {
      contacts: true,
    });
    const database = join(fixture, "database.sqlite");
    const copy = join(directory, "copy.sqlite");
    const baseline = join(directory, "baseline.json");
    const inventory = join(directory, "private-manifest.json");
    const bucket = { name: "fixture", jurisdiction: "fixture" };
    const manifest: Manifest = {
      version: 1,
      createdAt: new Date(0).toISOString(),
      completedAt: new Date(0).toISOString(),
      source: {
        account: "fixture",
        worker: "fixture",
        database: "fixture",
        buckets: {
          INBOX_MESSAGES: bucket,
          SENT_MESSAGES: bucket,
          PROFILE_PHOTOS: bucket,
          VAULT_FILES: bucket,
        },
      },
      database: { size: 0, sha256: "0".repeat(64), bookmark: "fixture" },
      objects,
    };
    await Bun.write(inventory, JSON.stringify(manifest));
    const args = (path: string) => [
      "--contacts",
      path,
      "--key-file",
      join(fixture, "audit.key"),
      "--photo-manifest",
      inventory,
    ];
    const before = await Bun.file(database).bytes();
    const result = await runSoupAudit(args(database));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output).photoInventory).toMatchObject({
      required: 3,
      missing: 0,
    });
    for (const value of [
      c.person,
      c.company,
      c.deleted,
      c.profile,
      c.receipt,
      c.personPhoto,
      c.undoPhoto,
      c.legacy,
      c.sharedEmail,
      c.profileAlias,
      ...c.domains,
      f.teammate,
      f.invitee,
      "Fixture private person",
      "Fixture private company",
    ])
      expect(result.output).not.toContain(value);

    await Bun.write(baseline, result.output);
    await Bun.write(copy, before);
    const compare = () => runSoupAudit([...args(copy), "--compare", baseline]);
    expect(await compare()).toMatchObject({
      code: 0,
      output: expect.stringContaining('"matches": true'),
    });
    using db = new Database(copy);
    db.run(
      "UPDATE company_domains SET position=1-position WHERE company_id=?",
      [c.company],
    );
    const changed = await compare();
    expect(changed).toMatchObject({
      code: 1,
      output: expect.stringContaining('"matches": false'),
    });
    expect(JSON.parse(changed.output).owners).toEqual(
      JSON.parse(result.output).owners,
    );
    expect(JSON.parse(changed.output).source.domains.digest).not.toBe(
      JSON.parse(result.output).source.domains.digest,
    );

    await Bun.write(
      inventory,
      JSON.stringify({
        ...manifest,
        objects: {
          ...objects,
          PROFILE_PHOTOS: objects.PROFILE_PHOTOS.filter(
            ({ key }) => key !== c.undoPhoto,
          ),
        },
      }),
    );
    const missingPhoto = await runSoupAudit(args(database));
    expect(missingPhoto.code).toBe(1);
    expect(JSON.parse(missingPhoto.output).photoInventory).toMatchObject({
      required: 3,
      missing: 1,
    });
    expect(missingPhoto.output).not.toContain(c.undoPhoto);
    expect(await Bun.file(database).bytes()).toEqual(before);
    expect(
      (await runSoupAudit(args(join(directory, "missing.sqlite")))).code,
    ).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
