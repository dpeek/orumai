import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { instanceOwnerId } from "../auth-contract.ts";
import type { CompanyAvatarStyle } from "../company-avatar-contract.ts";
import { isCompanyDomain, normalizeCompanyDomain } from "../company-domains.ts";
import {
  normalizePersonEmail,
  PersonEmail,
  type ContactKind,
  type Person,
  type PersonMatch,
  type SelfProfile,
} from "../people-contract.ts";
import { retiredMailAddress } from "../mail-settings-contract.ts";

type PeopleDb = D1Database;
const isPersonEmail = Schema.is(PersonEmail);
type PersonRow = {
  id: string;
  accountId: string | null;
  name: string;
  kind: "person" | "company";
  domains: string;
  photo: string | null;
  avatarStyle: CompanyAvatarStyle | null;
  revision: string;
};
export const contactDomains = `(SELECT json_group_array(domain ORDER BY position)
  FROM company_domains WHERE company_id = p.id)`;
export const contactAddresses = `(SELECT json_group_array(email ORDER BY email)
  FROM person_addresses WHERE person_id = p.id
    AND owner_account_id = coalesce(p.directory_owner_id, p.account_id))`;
const fields = `p.id, p.account_id AS accountId, p.name, p.photo, p.avatar_style AS avatarStyle, p.revision, p.kind,
  ${contactDomains} AS domains`;
const fieldsWithAddresses = `${fields}, ${contactAddresses} AS emails`;
type PersonWithEmails = PersonRow & { emails: string };
const inDirectory = (account: string) =>
  `p.directory_owner_id = ${account} AND p.account_id IS NULL`;
const ownerId = instanceOwnerId;

export const managedPersonAddresses = async (db: PeopleDb) => {
  const { results } = await db
    .prepare(
      `SELECT value FROM oneapp_auth_identifiers
      WHERE subject_id = ? AND namespace = 'email' AND active = 1 AND verified_at IS NOT NULL`,
    )
    .bind(ownerId)
    .all<{ value: string }>();
  const identities = await db
    .prepare(
      `SELECT address FROM mail_inbound_routes a JOIN mailboxes b ON b.id = a.mailbox_id WHERE b.owner_account_id = ?1
       UNION
       SELECT address FROM mailbox_addresses a JOIN mailboxes b ON b.id = a.mailbox_id WHERE b.owner_account_id = ?1 AND a.can_send = 1`,
    )
    .bind(ownerId)
    .all<{ address: string }>();
  return [
    ...new Set(
      [
        ...identities.results.map(({ address }) => address),
        ...results.map(({ value }) => value),
      ]
        .map(normalizePersonEmail)
        .filter((email) => email !== retiredMailAddress),
    ),
  ];
};

const findSelf = (db: PeopleDb, accountId: string) =>
  db
    .prepare(`SELECT ${fields} FROM people p WHERE p.account_id = ?`)
    .bind(accountId)
    .first<PersonRow>();

const ensureSelf = async (db: PeopleDb, accountId: string) => {
  const existing = await findSelf(db, accountId);
  if (existing) return existing;
  await db
    .prepare(
      "INSERT INTO people (id, account_id, revision) VALUES (?, ?, ?) ON CONFLICT(account_id) DO NOTHING",
    )
    .bind(crypto.randomUUID(), accountId, crypto.randomUUID())
    .run();
  const created = await findSelf(db, accountId);
  if (!created) throw new Error("Could not create account profile");
  return created;
};

const summary = (row: PersonRow) => {
  const domains = JSON.parse(row.domains) as string[];
  return {
    id: row.id,
    name: row.name,
    ...(row.kind === "company"
      ? {
          kind: row.kind,
          ...(row.avatarStyle ? { avatarStyle: row.avatarStyle } : {}),
          domains,
          iconDomain: domains[0] ?? null,
        }
      : {}),
    photo: row.photo,
    self: row.accountId === ownerId,
  };
};

const withAddresses = (
  row: PersonRow,
  emails: string[],
  managed: string[],
): Person => {
  const managedAddresses = row.accountId === ownerId ? managed : [];
  return {
    ...summary(row),
    revision: row.revision,
    addresses:
      row.kind === "company"
        ? []
        : emails.filter((email) => !managedAddresses.includes(email)),
    managedAddresses,
  };
};

const describe = (row: PersonWithEmails, managed: string[] = []) =>
  withAddresses(row, JSON.parse(row.emails), managed);

const directoryRows = (
  db: PeopleDb,
  accountId: string,
  ids?: readonly string[],
  limit?: number,
) =>
  db
    .prepare(
      `SELECT ${fieldsWithAddresses} FROM people p
     WHERE ${inDirectory("?")} ${ids ? "AND p.id IN (SELECT value FROM json_each(?))" : ""}
     ${limit === undefined ? "" : "LIMIT ?"}`,
    )
    .bind(
      accountId,
      ...(ids ? [JSON.stringify(ids)] : []),
      ...(limit === undefined ? [] : [limit]),
    );

export const listPeople = async (
  db: PeopleDb,
  accountId: string,
  ids?: readonly string[],
  limit?: number,
) => {
  const { results } = await directoryRows(
    db,
    accountId,
    ids,
    limit,
  ).all<PersonWithEmails>();
  return results.map((row) => describe(row));
};

// The account feed mirrors these change keys into the owner's initial workspace.
const contactVersionQuery = (id: "?2" | "p.id") =>
  `SELECT c.version FROM item_changes c
     JOIN item_changes k USING (account_id, id)
     WHERE c.account_id = ?1 AND c.id = ${id} AND c.resource = 'item' AND c.second_id = ''
       AND k.resource = 'kind' AND k.second_id = 'contact'`;
const contactVersion = (db: PeopleDb, accountId: string, id: string) =>
  db.prepare(contactVersionQuery("?2")).bind(accountId, id);

export const listPeopleWithVersion = async (
  db: PeopleDb,
  accountId: string,
) => {
  const [rows, clock] = await db.batch<PersonWithEmails | { version: number }>([
    directoryRows(db, accountId),
    db
      .prepare(
        "SELECT coalesce(max(version), 0) AS version FROM item_changes WHERE account_id = ?",
      )
      .bind(accountId),
  ]);
  return {
    people: (rows!.results as PersonWithEmails[]).map((row) => describe(row)),
    version: (clock!.results[0] as { version: number }).version,
  };
};

export const readContact = async (
  db: PeopleDb,
  accountId: string,
  id: string,
  scope?: ContactWriteScope,
) => {
  const row = await db
    .prepare(
      `SELECT ${fieldsWithAddresses} FROM people p
       WHERE ${inDirectory("?")} AND p.id = ?
         ${contactWriteGuard(scope, "p.id")}`,
    )
    .bind(accountId, id, ...(scope?.bindings ?? []))
    .first<PersonWithEmails>();
  return row ? describe(row) : null;
};

export const scopedContactStatement = (
  db: PeopleDb,
  withScope: string,
  accountId: string,
  bindings: readonly unknown[],
) =>
  db
    .prepare(
      `${withScope} SELECT ${fieldsWithAddresses}
     FROM selected w JOIN workspace_contact_sources c ON c.workspace_id = w.id
     JOIN source s ON s.id = c.id AND s.kind = 'contact'
     JOIN people p ON p.id = c.id AND p.revision = c.revision
     WHERE c.account_id = ? AND p.directory_owner_id = c.account_id
       AND p.account_id IS NULL`,
    )
    .bind(...bindings, accountId);

export const scopedContactFrom = (row: unknown) =>
  row ? describe(row as PersonWithEmails) : undefined;

// This query runs inside the domain write transaction, including after photo
// preparation, so a revoked grant cannot race the revision-checked write.
export type ContactWriteScope = {
  sql: string;
  bindings: readonly unknown[];
};
const contactWriteGuard = (
  scope: ContactWriteScope | undefined,
  id?: string,
) =>
  scope
    ? `AND EXISTS (
       SELECT 1 FROM (${scope.sql}) grant
       ${id ? `JOIN workspace_contact_sources c ON c.workspace_id = grant.id AND c.id = ${id}` : ""}
     )`
    : "";

export const readMailProfile = async (
  db: PeopleDb,
  managed: string[],
  { create = false } = {},
) => {
  if (create) await ensureSelf(db, ownerId);
  const row = await db
    .prepare(
      `SELECT ${fieldsWithAddresses} FROM people p WHERE p.account_id = ?`,
    )
    .bind(ownerId)
    .first<PersonWithEmails>();
  return row ? describe(row, managed) : null;
};

export const readSelfProfile = async (
  db: PeopleDb,
  accountId: string,
): Promise<SelfProfile> => {
  const { id, name, photo, revision } = await ensureSelf(db, accountId);
  return { id, name, photo, revision };
};

export const writeSelfProfile = (
  db: PeopleDb,
  accountId: string,
  currentRevision: string,
  name: string,
  photo: string | null,
) =>
  db
    .prepare(
      `UPDATE people SET name = ?, photo = ?, revision = ?
       WHERE account_id = ? AND revision = ?
       RETURNING id, name, photo, revision`,
    )
    .bind(name, photo, crypto.randomUUID(), accountId, currentRevision)
    .first<SelfProfile>();

export const readSelfPhotoKey = (db: PeopleDb, accountId: string) =>
  db
    .prepare("SELECT photo FROM people WHERE account_id = ?")
    .bind(accountId)
    .first<string>("photo");

// Walk whole DNS labels from the most specific hostname to its parents.
const domainCandidates = (hostname: string) => {
  const labels = normalizeCompanyDomain(hostname).split(".");
  return labels.slice(0, -1).map((_, offset) => labels.slice(offset).join("."));
};

const companiesByDomain = async (
  db: PeopleDb,
  accountId: string,
  domains: string[],
) => {
  const { results } = await db
    .prepare(
      `SELECT d.domain, ${fields}
       FROM company_domains d JOIN people p ON p.id = d.company_id
       WHERE ${inDirectory("?")} AND p.kind = 'company'
         AND d.domain IN (SELECT value FROM json_each(?))`,
    )
    .bind(accountId, JSON.stringify(domains))
    .all<PersonRow & { domain: string }>();
  return new Map(results.map((row) => [row.domain, summary(row)]));
};

const matchAddresses = async (
  db: PeopleDb,
  accountId: string,
  emails: string[],
  mailProfile?: { managed: string[] },
): Promise<PersonMatch[]> => {
  if (!emails.length) return [];
  const { results } = await db
    .prepare(
      `SELECT a.email, ${fields}
     FROM person_addresses a JOIN people p ON p.id = a.person_id
     WHERE a.owner_account_id = ?1 AND p.kind = 'person'
       AND (${inDirectory("?1")}${mailProfile ? " OR p.account_id = ?1" : ""})
       AND a.email IN (SELECT value FROM json_each(?2))`,
    )
    .bind(accountId, JSON.stringify(emails))
    .all<PersonRow & { email: string }>();
  const matches = new Map(results.map((row) => [row.email, summary(row)]));
  const selfEmails = emails.filter((email) =>
    mailProfile?.managed.includes(email),
  );
  if (selfEmails.length) {
    const row = await ensureSelf(db, ownerId);
    for (const email of selfEmails) matches.set(email, summary(row));
  }

  const domainsByEmail = new Map<string, string[]>();
  for (const email of emails) {
    if (matches.has(email) || !isPersonEmail(email)) continue;
    domainsByEmail.set(
      email,
      domainCandidates(email.slice(email.lastIndexOf("@") + 1)),
    );
  }
  if (domainsByEmail.size && accountId === ownerId && !mailProfile) {
    for (const email of await managedPersonAddresses(db))
      domainsByEmail.delete(email);
  }
  if (domainsByEmail.size) {
    const domains = [...new Set([...domainsByEmail.values()].flat())];
    const byDomain = await companiesByDomain(db, accountId, domains);
    for (const [email, candidates] of domainsByEmail) {
      const company = candidates
        .map((domain) => byDomain.get(domain))
        .find(Boolean);
      if (company) matches.set(email, company);
    }
  }
  return [...matches].map(([email, person]) => ({ email, person }));
};

export const matchMailPeople = (
  db: PeopleDb,
  addresses: string[],
  managed: string[],
) =>
  matchAddresses(
    db,
    ownerId,
    [...new Set(addresses.map(normalizePersonEmail).filter(Boolean))],
    { managed },
  );

export const lookupContact = async (
  db: PeopleDb,
  accountId: string,
  email: string,
) => {
  const [match] = await matchAddresses(db, accountId, [
    normalizePersonEmail(email),
  ]);
  return match ? readContact(db, accountId, match.person.id) : null;
};

export const searchPeople = async (
  db: PeopleDb,
  accountId: string,
  {
    query,
    kind,
    limit,
    offset,
  }: {
    query: string;
    kind?: ContactKind;
    limit: number;
    offset: number;
  },
) => {
  let matchedId: string | null = null;
  const email = normalizePersonEmail(query);
  if (isPersonEmail(email)) {
    const [match] = await matchAddresses(db, accountId, [email]);
    matchedId = match?.person.id ?? null;
  } else if (isCompanyDomain(query)) {
    const candidates = domainCandidates(query);
    const companies = await companiesByDomain(db, accountId, candidates);
    matchedId =
      candidates.map((domain) => companies.get(domain)).find(Boolean)?.id ??
      null;
  }
  const { results } = await db
    .prepare(
      `SELECT ${fieldsWithAddresses} FROM people p
       WHERE ${inDirectory("?6")} AND (?1 IS NULL OR p.kind = ?1)
         AND (?2 = '' OR instr(lower(p.name), lower(?2)) > 0 OR p.id = ?3)
       ORDER BY (p.id IS ?3) DESC, p.name COLLATE NOCASE, p.id
       LIMIT ?4 OFFSET ?5`,
    )
    .bind(kind ?? null, query, matchedId, limit, offset, accountId)
    .all<PersonWithEmails>();
  return results.map((row) => describe(row));
};

export const writeProfileWithVersion = async (
  db: PeopleDb,
  accountId: string,
  id: string,
  currentRevision: string | undefined,
  name: string,
  addresses: string[],
  photo: string | null,
  kind: "person" | "company" = "person",
  domains: string[] = [],
  noise?: { mailboxId: string; on: string[]; off: string[] },
  avatarStyle: CompanyAvatarStyle | null = null,
  mailProfile = false,
  contactScope?: ContactWriteScope,
) => {
  const revision = crypto.randomUUID();
  const scope = (account: string) =>
    mailProfile ? `p.account_id = ${account}` : inDirectory(account);
  const matchesRevision = `EXISTS (SELECT 1 FROM people p WHERE p.id = ?1 AND p.revision = ?2 AND ${scope("?3")})`;
  const results = await db.batch<{ id: string; version: number }>([
    currentRevision
      ? db
          .prepare(
            `UPDATE people AS p SET name = ?, photo = ?, revision = ?, kind = ?, avatar_style = ?
             WHERE id = ? AND revision = ? AND ${scope("?")}
             ${contactWriteGuard(contactScope, "p.id")} RETURNING id`,
          )
          .bind(
            name,
            photo,
            revision,
            kind,
            avatarStyle,
            id,
            currentRevision,
            accountId,
            ...(contactScope?.bindings ?? []),
          )
      : db
          .prepare(
            "INSERT INTO people (id, name, photo, revision, kind, avatar_style, directory_owner_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
          )
          .bind(id, name, photo, revision, kind, avatarStyle, accountId),
    db
      .prepare(
        `DELETE FROM person_addresses WHERE person_id = ?1 AND owner_account_id = ?3 AND ${matchesRevision}`,
      )
      .bind(id, revision, accountId),
    db
      .prepare(
        `INSERT INTO person_addresses (email, person_id, owner_account_id)
       SELECT value, ?1, ?3 FROM json_each(?4) WHERE ${matchesRevision}`,
      )
      .bind(
        id,
        revision,
        accountId,
        JSON.stringify(kind === "person" ? addresses : []),
      ),
    db
      .prepare(
        `DELETE FROM company_domains WHERE company_id = ?1 AND ${matchesRevision}`,
      )
      .bind(id, revision, accountId),
    db
      .prepare(
        `INSERT INTO company_domains (domain, company_id, position) SELECT value, ?1, key FROM json_each(?4) WHERE ${matchesRevision}`,
      )
      .bind(id, revision, accountId, JSON.stringify(domains)),
    ...(noise
      ? [
          db
            .prepare(
              `DELETE FROM mail_sender_rules WHERE mailbox_id = ?5 AND priority = 'noise'
               AND address IN (SELECT value FROM json_each(?4)) AND ${matchesRevision}`,
            )
            .bind(
              id,
              revision,
              accountId,
              JSON.stringify(noise.off),
              noise.mailboxId,
            ),
          db
            .prepare(
              `INSERT INTO mail_sender_rules (mailbox_id, address, priority)
               SELECT ?5, value, 'noise' FROM json_each(?4) WHERE ${matchesRevision}
               ON CONFLICT(mailbox_id, address) DO UPDATE SET priority = excluded.priority`,
            )
            .bind(
              id,
              revision,
              accountId,
              JSON.stringify(noise.on),
              noise.mailboxId,
            ),
        ]
      : []),
    ...(!mailProfile ? [contactVersion(db, accountId, id)] : []),
  ]);
  return results[0]?.results.length
    ? {
        revision,
        version: mailProfile
          ? null
          : (results.at(-1)?.results[0]?.version ?? null),
      }
    : null;
};

export const writeProfile = async (
  ...args: Parameters<typeof writeProfileWithVersion>
) => (await writeProfileWithVersion(...args))?.revision ?? null;

const contactUndoLifetime = 60 * 60_000;

export const deleteContact = async (
  db: PeopleDb,
  accountId: string,
  id: string,
  revision: string,
  now = Date.now(),
  scope?: ContactWriteScope,
) => {
  // Store the snapshot before the cascading delete releases addresses and domains.
  const [, , deleted, clock] = await db.batch<{
    receipt: string;
    version: number;
  }>([
    db
      .prepare(
        `INSERT INTO contact_deletions
           (id, receipt, revision, name, kind, photo, avatar_style, addresses, domains, expires_at, directory_owner_id)
         SELECT p.id, ?3, p.revision, p.name, p.kind, p.photo, p.avatar_style,
           CASE WHEN p.kind = 'person' THEN
             (SELECT json_group_array(email ORDER BY email) FROM person_addresses WHERE person_id = p.id AND owner_account_id = ?5)
           ELSE '[]' END,
           (SELECT json_group_array(domain ORDER BY position) FROM company_domains WHERE company_id = p.id),
           ?4, ?5
         FROM people p WHERE p.id = ?1 AND p.revision = ?2 AND ${inDirectory("?5")}
         ${contactWriteGuard(scope, "p.id")}
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        id,
        revision,
        crypto.randomUUID(),
        now + contactUndoLifetime,
        accountId,
        ...(scope?.bindings ?? []),
      ),
    db
      .prepare(
        `DELETE FROM people AS p WHERE id = ?1 AND revision = ?2 AND ${inDirectory("?3")}
           ${contactWriteGuard(scope)}
           AND EXISTS (SELECT 1 FROM contact_deletions WHERE id = ?1 AND revision = ?2 AND directory_owner_id = ?3)`,
      )
      .bind(id, revision, accountId, ...(scope?.bindings ?? [])),
    db
      .prepare(
        `SELECT receipt FROM contact_deletions WHERE id = ? AND revision = ? AND directory_owner_id = ? AND expires_at > ?
         ${contactWriteGuard(scope)}`,
      )
      .bind(id, revision, accountId, now, ...(scope?.bindings ?? [])),
    contactVersion(db, accountId, id),
  ]);
  const receipt = deleted?.results[0]?.receipt;
  if (receipt)
    return {
      status: "ok",
      receipt,
      version: clock?.results[0]?.version ?? null,
    } as const;
  const current = await readContact(db, accountId, id, scope);
  return { status: current ? "stale" : "missing" } as const;
};

export const restoreContactWithVersion = async (
  db: PeopleDb,
  accountId: string,
  receipt: string,
  now = Date.now(),
  scope?: ContactWriteScope,
) => {
  const revision = crypto.randomUUID();
  const restored = `d.receipt = ?1 AND d.directory_owner_id = ?3 AND EXISTS (
      SELECT 1 FROM people p WHERE p.id = d.id AND p.revision = ?2 AND ${inDirectory("?3")})`;
  const [, , , , rows] = await db.batch<
    PersonWithEmails & { version: number | null }
  >([
    db
      .prepare(
        `INSERT INTO people (id, name, kind, photo, avatar_style, revision, directory_owner_id)
         SELECT id, name, kind, photo, avatar_style, ?2, directory_owner_id FROM contact_deletions
         WHERE receipt = ?1 AND directory_owner_id = ?3 AND expires_at > ?4
         ${contactWriteGuard(scope)}`,
      )
      .bind(receipt, revision, accountId, now, ...(scope?.bindings ?? [])),
    db
      .prepare(
        `INSERT INTO person_addresses (email, person_id, owner_account_id)
         SELECT DISTINCT lower(trim(entry.value)), d.id, ?3 FROM contact_deletions d, json_each(d.addresses) entry
         WHERE d.kind = 'person' AND ${restored}`,
      )
      .bind(receipt, revision, accountId),
    db
      .prepare(
        `INSERT INTO company_domains (domain, company_id, position)
         SELECT entry.value, d.id, entry.key FROM contact_deletions d, json_each(d.domains) entry
         WHERE ${restored}`,
      )
      .bind(receipt, revision, accountId),
    db
      .prepare(`DELETE FROM contact_deletions AS d WHERE ${restored}`)
      .bind(receipt, revision, accountId),
    db
      .prepare(
        `SELECT ${fieldsWithAddresses}, (${contactVersionQuery("p.id")}) AS version
       FROM people p WHERE p.revision = ?2 AND ${inDirectory("?1")}`,
      )
      .bind(accountId, revision),
  ]);
  const row = rows?.results[0];
  return row ? { person: describe(row), version: row.version } : null;
};

export const restoreContact = async (
  ...args: Parameters<typeof restoreContactWithVersion>
) => (await restoreContactWithVersion(...args))?.person.id ?? null;
