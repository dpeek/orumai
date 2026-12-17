import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  auditContacts,
  contactsAuditHasGaps,
} from "../../../../scripts/audit-contacts.ts";
import { auditSoup } from "../../../../scripts/audit-soup.ts";
import {
  contactsFixture as c,
  seedSoupWorkspaceFixture,
  soupFixture as f,
  upgradeSoupContactsFixture,
  upgradeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import { relatedItems, searchWorkspaceIndex } from "../item-query.ts";
import { contactsFromItems } from "../item-contacts.ts";
import { decodeItemPage, replayItems } from "../item-replica.ts";
import {
  catalogItemsFormat,
  directoryItemsFormat,
  itemPageBytes,
  itemPageRecords,
  workspaceDirectoryItemsFormat,
  type ItemIndex,
} from "../item-sync-contract.ts";
import { setItemRelation } from "./item-relations-store.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import {
  readItemPage,
  probeItemScope,
  readProbeItemPage,
} from "./item-sync.ts";
import { collectDeletedContacts } from "./people.ts";
import {
  deleteContact,
  listPeopleWithVersion,
  readContact,
  restoreContact,
  restoreContactWithVersion,
  writeProfile,
  writeProfileWithVersion,
} from "./people-store.ts";
import { probeItemFeed } from "./replica-release-probe.ts";

const key = new Uint8Array(32).fill(30);
const seedPreflight = async (sqlite: Database) => {
  await seedSoupWorkspaceFixture(sqlite, { contacts: true });
  await upgradeSoupWorkspaceFixture(sqlite, { beforeContacts: true });
};
const workspace = (sqlite: Database, account: string) =>
  sqlite
    .query<{ workspace_id: string }, [string]>(
      "SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?",
    )
    .get(account)!.workspace_id;

it("backfills live private UUIDs in place and preserves source and feed parity", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  const before = auditContacts(sqlite, key);
  expect(contactsAuditHasGaps(before)).toBe(false);
  expect(auditSoup(sqlite).contacts).toMatchObject({
    directoryRecords: 5,
    eligible: 0,
    incompleteAccounts: 3,
  });
  sqlite.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Unrelated', ?, 1, 1)",
    [f.emptyTeam, c.person, c.person],
  );
  await upgradeSoupContactsFixture(sqlite);
  const after = auditContacts(sqlite, key);
  expect(after).toEqual({
    ...before,
    projection: {
      eligible: 4,
      accountItems: 4,
      workspaceItems: 4,
      tombstones: 0,
      summaryGaps: 0,
      keyGaps: 0,
    },
  });

  const db = testD1Database(sqlite);
  for (const [account, ids] of [
    [f.owner, [c.person, c.company]],
    [f.teammate, [c.teammatePerson]],
    [f.invitee, [c.inviteePerson]],
  ] as const) {
    const scope = (await probeItemScope(db, account))!;
    const items = await readProbeItemPage(db, account, scope, 0);
    expect(typeof items).not.toBe("string");
    if (typeof items === "string") throw new Error(items);
    const contacts = items.changes.flatMap((change) =>
      change.kind === "item" && change.value?.kind === "contact"
        ? [change.value]
        : [],
    );
    expect(contacts.map(({ id }) => id)).toEqual(ids);
    expect(contacts.every((item) => item.updatedAt === 0)).toBe(true);
    expect(items.contactsCount).toBe(
      account === f.teammate ? null : ids.length,
    );
    expect(await probeItemFeed(db, account)).toMatchObject({
      contacts: account !== f.teammate,
    });
    const accountItems = await readItemPage(
      db,
      account,
      0,
      directoryItemsFormat,
    );
    expect(accountItems.changes).toEqual(items.changes);
    const summaryOnly = await readItemPage(db, account, 0, catalogItemsFormat);
    expect(summaryOnly.contactsCount).toBeUndefined();
    expect(summaryOnly.changes).toEqual(
      items.changes.map((change) => {
        if (change.kind !== "item" || change.value?.kind !== "contact")
          return change;
        const { contact: _contact, ...value } = change.value;
        return { ...change, value };
      }),
    );
    const previous = await readItemPage(db, account, 0);
    for (const id of ids) expect(JSON.stringify(previous)).not.toContain(id);
  }

  const scope = (await probeItemScope(db, f.invitee))!;
  const index = {
    version: 0,
    relations: [],
    items: [
      {
        id: c.inviteePerson,
        kind: "contact" as const,
        title: c.sharedEmail,
        updatedAt: 0,
        tagIds: [],
      },
    ],
  };
  expect(
    searchWorkspaceIndex(
      { id: scope.workspaceId, name: "Private", initial: true },
      index,
      { type: "all", query: "same-contact", tagIds: [] },
    ),
  ).toMatchObject([{ id: c.inviteePerson, title: c.sharedEmail }]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it.each(["account", "workspace", "pending"])(
  "stops the populated migration on a conflicting %s key",
  async (target) => {
    using sqlite = new Database(":memory:");
    await seedPreflight(sqlite);
    const initial = workspace(sqlite, f.owner);
    const other = workspace(sqlite, f.invitee);
    sqlite.run(
      "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Unrelated', ?, 1, 1)",
      [other, c.person, c.person],
    );
    if (target === "account") {
      sqlite.run(
        "INSERT INTO items VALUES (?, ?, 'task', 'Conflicting', ?, 1, 1)",
        [f.owner, c.person, c.person],
      );
      sqlite.run("DELETE FROM items WHERE account_id = ? AND id = ?", [
        f.owner,
        c.person,
      ]);
    } else {
      sqlite.run(
        "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Conflicting', ?, 1, 1)",
        [initial, target === "pending" ? c.deleted : c.person, c.person],
      );
    }
    const before = auditContacts(sqlite, key);
    await expect(upgradeSoupContactsFixture(sqlite)).rejects.toThrow(
      "occupied item ID",
    );
    expect(auditContacts(sqlite, key)).toEqual(before);
    expect(
      sqlite.query("SELECT id FROM items WHERE kind='contact'").all(),
    ).toEqual([]);
  },
);

it("publishes directory writes, same-time revisions, type changes, deletes, Undo and expiry", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  await upgradeSoupContactsFixture(sqlite);
  const db = testD1Database(sqlite);
  const id = crypto.randomUUID();
  const scope = (await probeItemScope(db, f.owner))!;
  const read = (after: number) =>
    readItemPage(db, f.owner, after, catalogItemsFormat);
  const addresses = ["zulu@example.invalid", "alpha@example.invalid"];
  const photo = crypto.randomUUID();
  const item = () =>
    sqlite
      .query<
        {
          revision: string;
          created_at: number;
          updated_at: number;
          title: string;
          kind: string;
        },
        [string]
      >(
        "SELECT revision, created_at, updated_at, title, kind FROM items WHERE id = ?",
      )
      .get(id);
  const old = await readItemPage(db, f.owner, 0);
  const before = await read(0);
  let revision = (await writeProfile(
    db,
    f.owner,
    id,
    undefined,
    "",
    addresses,
    photo,
  ))!;
  const createdAt = item()!.created_at;
  expect(createdAt).toBeGreaterThan(0);
  expect(item()).toMatchObject({
    kind: "contact",
    title: addresses[1],
    revision,
  });
  const created = await read(before.version);
  expect(created.changes).toEqual([
    {
      kind: "item",
      id,
      value: expect.objectContaining({
        id,
        kind: "contact",
        title: addresses[1],
      }),
    },
  ]);
  expect(
    await readProbeItemPage(db, f.owner, scope, before.version),
  ).toMatchObject(created);

  revision = (await writeProfile(
    db,
    f.owner,
    id,
    revision,
    "",
    [addresses[0]!],
    photo,
  ))!;
  expect(item()).toMatchObject({
    title: addresses[0],
    created_at: createdAt,
    revision,
  });
  expect(
    await writeProfile(db, f.invitee, id, revision, "Other", addresses, null),
  ).toBeNull();
  expect(await readContact(db, f.invitee, id)).toBeNull();
  revision = (await writeProfile(
    db,
    f.owner,
    id,
    revision,
    "Renamed",
    addresses,
    photo,
  ))!;
  // Advance the stored clock so the next writes preserve exactly the same
  // timestamp. The directory still allocates a fresh revision on every save.
  sqlite.run(
    "UPDATE items SET updated_at = 9999999999999 WHERE account_id = ? AND id = ?",
    [f.owner, id],
  );
  const frozen = await read(0);
  revision = (await writeProfile(
    db,
    f.owner,
    id,
    revision,
    "Renamed",
    ["next@example.invalid"],
    photo,
  ))!;
  const sameTime = await read(frozen.version);
  expect(sameTime.version).toBeGreaterThan(frozen.version);
  expect(sameTime.changes).toEqual([
    {
      kind: "item",
      id,
      value: expect.objectContaining({
        title: "Renamed",
        updatedAt: 9999999999999,
      }),
    },
  ]);
  revision = (await writeProfile(
    db,
    f.owner,
    id,
    revision,
    "Renamed",
    [],
    photo,
    "company",
    c.domains.map((domain) => `new.${domain}`),
  ))!;
  expect(item()).toMatchObject({
    kind: "contact",
    revision,
    created_at: createdAt,
  });
  expect((await read(sameTime.version)).version).toBeGreaterThan(
    sameTime.version,
  );
  expect(await readContact(db, f.owner, id)).toMatchObject({
    kind: "company",
    photo,
  });

  const deletionStart = (await read(0)).version;
  const deleted = await deleteContact(db, f.owner, id, revision);
  if (deleted.status !== "ok") throw new Error(deleted.status);
  const tombstone = await read(deletionStart);
  expect(tombstone.changes).toEqual([{ kind: "item", id, value: null }]);
  expect(await readItemPage(db, f.owner, old.version)).toMatchObject({
    version: old.version,
    changes: [],
  });
  expect(await restoreContact(db, f.invitee, deleted.receipt)).toBeNull();
  expect(await restoreContact(db, f.owner, deleted.receipt)).toBe(id);
  const restored = (await readContact(db, f.owner, id))!;
  expect(restored).toMatchObject({ kind: "company", photo });
  expect(restored.revision).not.toBe(revision);
  expect(item()).toMatchObject({
    created_at: createdAt,
    revision: restored.revision,
  });
  const undo = await read(tombstone.version);
  expect(undo.changes).toEqual([
    { kind: "item", id, value: expect.objectContaining({ kind: "contact" }) },
  ]);

  await deleteContact(db, f.owner, id, restored.revision, 0);
  const remove = await read(undo.version);
  const photos: string[] = [];
  await collectDeletedContacts(
    {
      DB: db,
      PROFILE_PHOTOS: {
        delete: async (photo: string) => void photos.push(photo),
      } as Parameters<typeof collectDeletedContacts>[0]["PROFILE_PHOTOS"],
    },
    60 * 60_000,
  );
  expect(photos).toEqual([photo]);
  expect(await read(remove.version)).toMatchObject({
    version: remove.version,
    changes: [],
  });
  expect((await read(0)).changes).toContainEqual({
    kind: "item",
    id,
    value: null,
  });
  expect(auditContacts(sqlite, key).projection).toMatchObject({
    tombstones: 1,
    keyGaps: 0,
    summaryGaps: 0,
  });
});

it("keeps future relationship keys and their tombstones away from old clients", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  await upgradeSoupContactsFixture(sqlite);
  const db = testD1Database(sqlite);
  const other = f.sharedTask;
  const [first, second] = [c.person, other].sort();
  expect(await setItemRelation(db, f.owner, c.person, other, true)).toBeNull();
  const reused = crypto.randomUUID();
  const insertNeighbour = (createdAt: number) =>
    sqlite.run(
      "INSERT INTO items VALUES (?, ?, 'task', 'Replaceable', ?, ?, ?)",
      [f.owner, reused, crypto.randomUUID(), createdAt, createdAt],
    );
  insertNeighbour(1);
  const previous = await readItemPage(db, f.owner, 0);
  const current = await readItemPage(db, f.owner, 0, catalogItemsFormat);
  // The populated fixture has no app sessions. Exercise publication and Undo
  // with canonical pairs in the account tables.
  sqlite.run("INSERT INTO item_relations VALUES (?, ?, ?)", [
    f.owner,
    first!,
    second!,
  ]);
  const linked = await readItemPage(
    db,
    f.owner,
    current.version,
    catalogItemsFormat,
  );
  expect(linked.changes).toEqual([
    { kind: "related", firstId: first, secondId: second, linked: true },
  ]);
  expect((await readItemPage(db, f.owner, previous.version)).changes).toEqual(
    [],
  );
  sqlite.run("INSERT INTO item_relations VALUES (?, min(?, ?), max(?, ?))", [
    f.owner,
    c.person,
    c.company,
    c.person,
    c.company,
  ]);
  sqlite.run("INSERT INTO item_relations VALUES (?, min(?, ?), max(?, ?))", [
    f.owner,
    c.person,
    reused,
    c.person,
    reused,
  ]);
  const replay = async (confirmed: ItemIndex | null = null) => {
    const feed = replayItems(confirmed, directoryItemsFormat);
    let step = feed.next();
    while (!step.done) {
      const page = await readItemPage(
        db,
        f.owner,
        step.value,
        directoryItemsFormat,
      );
      step = feed.next({ current: true, format: directoryItemsFormat, page });
    }
    return step.value;
  };
  const beforeDelete = await replay();
  expect(relatedItems(beforeDelete, c.person).map(({ id }) => id)).toEqual(
    expect.arrayContaining([other, c.company, reused]),
  );
  const contact = (await readContact(db, f.owner, c.person))!;
  const removed = await deleteContact(
    db,
    f.owner,
    contact.id,
    contact.revision,
  );
  if (removed.status !== "ok")
    throw new Error("Fixture contact was not deleted");
  expect(
    (await readItemPage(db, f.owner, linked.version, catalogItemsFormat))
      .changes,
  ).toContainEqual({
    kind: "related",
    firstId: first,
    secondId: second,
    linked: false,
  });
  expect((await readItemPage(db, f.owner, previous.version)).changes).toEqual(
    [],
  );
  const afterDelete = await replay(beforeDelete);
  const existing = relatedItems(beforeDelete, other).filter(
    ({ id }) => id !== c.person,
  );
  expect(relatedItems(afterDelete, other)).toEqual(existing);
  const company = (await readContact(db, f.owner, c.company))!;
  await deleteContact(db, f.owner, company.id, company.revision);
  sqlite.run("DELETE FROM items WHERE account_id = ? AND id = ?", [
    f.owner,
    reused,
  ]);
  insertNeighbour(2);
  expect(await restoreContact(db, f.owner, removed.receipt)).toBe(c.person);
  expect(await restoreContact(db, f.owner, removed.receipt)).toBeNull();
  const afterUndo = await replay(afterDelete);
  expect(
    relatedItems(afterUndo, other).filter(({ id }) => id === c.person),
  ).toHaveLength(1);
  expect(relatedItems(afterUndo, c.person)).toMatchObject([{ id: other }]);
  const restored = (await readContact(db, f.owner, c.person))!;
  const again = await deleteContact(
    db,
    f.owner,
    restored.id,
    restored.revision,
    10,
  );
  if (again.status !== "ok")
    throw new Error("Restored fixture contact was not deleted");
  await collectDeletedContacts(
    {
      DB: db,
      PROFILE_PHOTOS: { delete: async () => {} } as Parameters<
        typeof collectDeletedContacts
      >[0]["PROFILE_PHOTOS"],
    },
    3_600_010,
  );
  expect(
    await restoreContact(db, f.owner, again.receipt, 3_600_010),
  ).toBeNull();
  const afterCleanup = await replay(afterUndo);
  expect(relatedItems(afterCleanup, other)).toEqual(existing);
  expect(afterCleanup.items).toContainEqual(
    expect.objectContaining({ id: other }),
  );
  expect(() =>
    sqlite.run("INSERT INTO items VALUES (?, ?, 'task', 'Reused', ?, 1, 1)", [
      f.owner,
      c.person,
      c.person,
    ]),
  ).toThrow("reserved");
});

it("keeps the directory writable without private workspace proof and repairs the feed once restored", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  const initial = workspace(sqlite, f.invitee);
  sqlite.run("DELETE FROM workspace_item_readers WHERE workspace_id = ?", [
    initial,
  ]);
  await upgradeSoupContactsFixture(sqlite);
  const db = testD1Database(sqlite);
  const read = (after = 0) =>
    readItemPage(db, f.invitee, after, catalogItemsFormat);
  expect(await probeItemScope(db, f.invitee)).toBeNull();
  expect(await readContact(db, f.invitee, c.inviteePerson)).toMatchObject({
    name: "",
  });
  expect(JSON.stringify(await read())).not.toContain(c.inviteePerson);
  const upsert = (account: string) =>
    sqlite.run(
      "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, ?)",
      [initial, account],
    );
  upsert(f.invitee);
  expect(JSON.stringify(await read())).toContain(c.inviteePerson);
  const previousScope = (await probeItemScope(db, f.invitee, initial))!;

  // Even if a foreign grant is introduced, it confers no access to the
  // original account's directory or feed. Its presence suspends projection.
  upsert(f.teammate);
  const hidden = await read();
  expect(JSON.stringify(hidden)).not.toContain(c.inviteePerson);
  expect(await readProbeItemPage(db, f.invitee, previousScope, 0)).toBe(
    "cursor-stale",
  );
  expect(await probeItemScope(db, f.teammate, initial)).toBeNull();
  expect(await readContact(db, f.teammate, c.inviteePerson)).toBeNull();
  expect(() =>
    sqlite.run("UPDATE teams SET owner_id = ? WHERE id = ?", [
      f.teammate,
      initial,
    ]),
  ).toThrow("ownership is immutable");
  expect(() =>
    sqlite.run("INSERT INTO team_memberships VALUES (?, ?, 'invite', 1)", [
      initial,
      f.teammate,
    ]),
  ).toThrow("membership is unavailable");

  const contact = (await readContact(db, f.invitee, c.inviteePerson))!;
  const oldWriterRevision = crypto.randomUUID();
  sqlite.transaction(() => {
    sqlite.run(
      "UPDATE people SET revision = ? WHERE id = ? AND directory_owner_id = ?",
      [oldWriterRevision, contact.id, f.invitee],
    );
    sqlite.run(
      "DELETE FROM person_addresses WHERE person_id = ? AND owner_account_id = ?",
      [contact.id, f.invitee],
    );
    sqlite.run(
      "INSERT INTO person_addresses VALUES ('fresh@example.invalid', ?, ?)",
      [f.invitee, contact.id],
    );
  })();
  expect(await readContact(db, f.invitee, contact.id)).toMatchObject({
    revision: oldWriterRevision,
    addresses: ["fresh@example.invalid"],
  });
  expect(JSON.stringify(await read())).not.toContain(contact.id);
  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id = ?",
    [initial, f.teammate],
  );
  expect((await read(hidden.version)).changes).toContainEqual({
    kind: "item",
    id: contact.id,
    value: expect.objectContaining({ title: "fresh@example.invalid" }),
  });
  expect(contactsAuditHasGaps(auditContacts(sqlite, key))).toBe(false);
});

it("replays bounded private pages and applies address, domain, photo, deletion and restore changes", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  await upgradeSoupContactsFixture(sqlite);
  const db = testD1Database(sqlite);
  const scope = (await probeItemScope(db, f.owner))!;
  const person = (await readContact(db, f.owner, c.person))!;
  const company = (await readContact(db, f.owner, c.company))!;
  for (let n = 0; n < 42; n++) {
    const addresses = Array.from(
      { length: 20 },
      (_, i) => `${n}-${i}-${"a".repeat(225)}@example.com`,
    );
    await writeProfile(
      db,
      f.owner,
      crypto.randomUUID(),
      undefined,
      "Contact",
      addresses,
      null,
    );
  }
  const tag = sqlite.query("INSERT INTO tags VALUES (?, ?, ?, ?)");
  for (let n = 0; n < itemPageRecords; n++)
    tag.run(f.owner, crypto.randomUUID(), "Tag " + n, "tag " + n);
  const format = workspaceDirectoryItemsFormat;
  const sync = async (previous: ItemIndex | null) => {
    const replay = replayItems(previous, format);
    let step = replay.next();
    while (!step.done) {
      const page = await readProbeItemPage(db, f.owner, scope, step.value);
      if (typeof page === "string") throw new Error(page);
      const wire = JSON.stringify(page);
      expect(page.changes.length).toBeLessThanOrEqual(itemPageRecords);
      expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(
        itemPageBytes,
      );
      expect(wire).not.toContain(c.profileAlias);
      expect(wire).not.toContain(c.personPhoto);
      expect(wire).not.toContain(c.receipt);
      step = replay.next({
        current: true,
        format,
        page: decodeItemPage(JSON.parse(wire)),
      });
    }
    return step.value;
  };
  const first = await readProbeItemPage(db, f.owner, scope, 0);
  expect(first).toMatchObject({ more: true });
  if (typeof first === "string") throw new Error(first);
  expect(first.changes.length).toBeLessThan(itemPageRecords);
  let confirmed = await sync(null);
  expect(contactsFromItems(confirmed)).toHaveLength(44);
  expect(contactsFromItems(confirmed)).toContainEqual({
    ...person,
    photo: person.revision,
  });
  expect(contactsFromItems(confirmed)).toContainEqual(company);
  const replicated = (id: string) =>
    contactsFromItems(confirmed)?.find((person) => person.id === id);
  const addresses = ["z-last@example.com", "a-first@example.com"];
  const updated = (await writeProfileWithVersion(
    db,
    f.owner,
    person.id,
    person.revision,
    person.name,
    addresses,
    person.photo,
  ))!;
  const { revision } = updated;
  confirmed = await sync(confirmed);
  expect(updated.version).toBe(confirmed.version);
  expect(await listPeopleWithVersion(db, f.owner)).toMatchObject({
    version: confirmed.version,
    people: expect.arrayContaining([
      expect.objectContaining({ id: person.id, revision }),
    ]),
  });
  expect(replicated(person.id)).toMatchObject({
    name: person.name,
    revision,
    addresses: addresses.toSorted(),
    photo: revision,
  });
  const domains = [...c.domains].reverse();
  await writeProfile(
    db,
    f.owner,
    company.id,
    company.revision,
    company.name,
    [],
    company.photo,
    "company",
    domains,
    undefined,
    company.avatarStyle,
  );
  confirmed = await sync(confirmed);
  expect(replicated(company.id)).toMatchObject({
    name: company.name,
    domains,
    iconDomain: domains[0],
  });

  const photoKey = crypto.randomUUID();
  const photoRevision = (await writeProfile(
    db,
    f.owner,
    person.id,
    revision,
    person.name,
    addresses,
    photoKey,
  ))!;
  confirmed = await sync(confirmed);
  expect(replicated(person.id)).toMatchObject({
    name: person.name,
    revision: photoRevision,
    photo: photoRevision,
  });
  expect(JSON.stringify(confirmed)).not.toContain(photoKey);

  const removed = await deleteContact(db, f.owner, person.id, photoRevision);
  if (removed.status !== "ok") throw new Error(removed.status);
  confirmed = await sync(confirmed);
  expect(removed.version).toBe(confirmed.version);
  expect(replicated(person.id)).toBeUndefined();
  expect(contactsFromItems(confirmed)).toHaveLength(43);
  const restored = await restoreContactWithVersion(
    db,
    f.owner,
    removed.receipt,
  );
  confirmed = await sync(confirmed);
  expect(restored?.version).toBe(confirmed.version);
  expect(restored?.person.revision).toBe(replicated(person.id)?.revision);
  expect(contactsFromItems(confirmed)).toHaveLength(44);
  expect(replicated(person.id)?.addresses).toEqual(addresses.toSorted());
  expect(replicated(person.id)?.revision).not.toBe(photoRevision);
});

it("invalidates directory coverage at an idle cursor while retaining other Soup items", async () => {
  using sqlite = new Database(":memory:");
  await seedPreflight(sqlite);
  await upgradeSoupContactsFixture(sqlite);
  const db = testD1Database(sqlite);
  const format = directoryItemsFormat;
  const read = (after = 0) => readItemPage(db, f.owner, after, format);
  const before = await read();
  expect(before.contactsCount).toBe(2);
  expect(auditSoup(sqlite).contacts.incompleteAccounts).toBe(1); // The teammate has a legacy ID.
  const initial = workspace(sqlite, f.owner);
  for (const [sql, bindings] of [
    [
      "DELETE FROM workspace_item_changes WHERE workspace_id = ? AND id = ? AND resource = 'item'",
      [initial, c.person],
    ],
    [
      "UPDATE workspace_item_changes SET version = ? WHERE workspace_id = ? AND id = ? AND resource = 'item'",
      [Number.MAX_SAFE_INTEGER + 1, initial, c.person],
    ],
    [
      "UPDATE workspace_items SET title = 'Conflicting' WHERE workspace_id = ? AND id = ?",
      [initial, c.person],
    ],
    [
      "UPDATE people SET name = ? WHERE id = ?",
      ["x".repeat(itemPageBytes), c.person],
    ],
    ["UPDATE people SET avatar_style = 'fit' WHERE id = ?", [c.person]],
    [
      "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, ?)",
      [initial, f.teammate],
    ],
  ] as const) {
    sqlite.exec("SAVEPOINT gap");
    sqlite.run(sql, [...bindings]);
    expect((await read(before.version)).contactsCount).toBeNull();
    const cold = await read();
    expect(cold.contactsCount).toBeNull();
    expect(cold.changes).toContainEqual(
      expect.objectContaining({
        kind: "item",
        value: expect.objectContaining({ kind: "task" }),
      }),
    );
    expect(await probeItemFeed(db, f.owner)).toMatchObject({
      items: true,
      contacts: false,
    });
    expect(auditSoup(sqlite).contacts.incompleteAccounts).toBe(2);
    sqlite.exec("ROLLBACK TO gap; RELEASE gap");
  }
});
