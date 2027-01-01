import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { emptyFilters } from "../../apps/web/src/tasks-filters.ts";
import { taskAttachmentObjectKey } from "../../apps/web/src/task-attachment-contract.ts";
import type { Manifest } from "../backup/snapshot.ts";
import {
  encrypt,
  fileDigest,
  makeObjectDirectories,
  objectFile,
} from "../backup/snapshot.ts";

const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
export const soupFixture = {
  owner: "owner",
  teammate: "regular-account",
  invitee: "pending-account",
  converted: id(1),
  emptyTeam: id(2),
  sharedTask: id(3),
  prerequisite: id(4),
  otherTask: id(5),
  hiddenView: id(6),
  deletedTask: id(7),
  tag: id(8),
  link: id(9),
  project: id(10),
  file: id(11),
  authored: id(12),
  attachment: id(13),
  attachmentObject: id(14),
  draft: id(15),
  draftObject: id(16),
  removedAttachment: id(17),
  projectRequest: id(18),
  projectImage: id(19),
  legacyTag: "old-tag",
  legacyLink: "old-link",
};

const f = soupFixture;
const body = `documents/${f.owner}/${f.authored}/${id(20)}.md`;
const image = `document-images/${f.owner}/${f.authored}/${id(21)}`;
const chatImage = `project-chat/${f.teammate}/${f.project}/${id(22)}`;
const removed = `documents/${f.teammate}/removed-item/${id(23)}.md`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH1sAAAAASUVORK5CYII=",
  "base64",
);
const pngDigest = new Bun.CryptoHasher("sha256").update(png).digest("hex");
const contactPhoto = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AR//Z",
  "base64",
);

export const contactsFixture = {
  person: id(40),
  company: id(41),
  teammatePerson: id(42),
  inviteePerson: id(43),
  profile: id(44),
  deleted: id(45),
  receipt: id(46),
  personPhoto: id(47),
  undoPhoto: id(48),
  profilePhoto: id(49),
  legacy: "00000000-0000-1000-8000-000000000050",
  sharedEmail: "same-contact@example.invalid",
  profileAlias: "profile-alias@example.invalid",
  deletedEmail: "deleted-contact@example.invalid",
  domains: ["z-first.example.com", "a-second.example.com"],
};

const c = contactsFixture;

function seedContacts(db: Database) {
  db.exec(`
    UPDATE accounts SET active=1 WHERE id='${f.invitee}';
    INSERT INTO people (id, directory_owner_id, account_id, name, kind, photo, avatar_style, revision) VALUES
      ('${c.person}', '${f.owner}', NULL, 'Fixture private person', 'person', '${c.personPhoto}', NULL, '${id(51)}'),
      ('${c.company}', '${f.owner}', NULL, 'Fixture private company', 'company', NULL, 'website', '${id(52)}'),
      ('${c.teammatePerson}', '${f.teammate}', NULL, 'Fixture member contact', 'person', NULL, NULL, '${id(53)}'),
      ('${c.inviteePerson}', '${f.invitee}', NULL, '', 'person', NULL, NULL, '${id(54)}'),
      ('${c.legacy}', '${f.teammate}', NULL, 'Fixture legacy contact', 'person', NULL, NULL, '${id(55)}'),
      ('${c.profile}', NULL, '${f.owner}', 'Fixture account profile', 'person', '${c.profilePhoto}', NULL, '${id(56)}');
    INSERT INTO person_addresses (owner_account_id, person_id, email) VALUES
      ('${f.teammate}', '${c.teammatePerson}', '${c.sharedEmail}'),
      ('${f.invitee}', '${c.inviteePerson}', '${c.sharedEmail}'),
      ('${f.owner}', '${c.profile}', '${c.profileAlias}'),
      ('${f.owner}', '${c.profile}', 'second-profile-alias@example.invalid');
    INSERT INTO company_domains (company_id, domain, position) VALUES
      ('${c.company}', '${c.domains[1]}', 1), ('${c.company}', '${c.domains[0]}', 0);
    INSERT INTO contact_deletions
      (id, directory_owner_id, receipt, revision, name, kind, photo, addresses, domains, expires_at)
    VALUES ('${c.deleted}', '${f.owner}', '${c.receipt}', '${id(57)}', 'Fixture pending deletion', 'person',
      '${c.undoPhoto}', '["${c.deletedEmail}"]', '[]', 9999999999999);
  `);
}

type FixtureOptions = {
  contacts?: boolean;
  provisionOwner?: (db: Database) => Promise<unknown>;
};

export async function seedSoupWorkspaceFixture(
  db: Database,
  { contacts = false, provisionOwner }: FixtureOptions = {},
) {
  const root = new URL("../../apps/web/drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const workspace = migrations.findIndex((path) =>
    path.endsWith("_workspaces/migration.sql"),
  );
  if (workspace < 0) throw new Error("Missing workspaces migration.");
  const migrate = async (files: string[]) => {
    for (const file of files) db.exec(await Bun.file(root + file).text());
  };
  await migrate(migrations.slice(0, workspace));

  db.exec("PRAGMA foreign_keys=ON");
  await provisionOwner?.(db);
  db.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('${f.owner}', 1, 'fixture-r')
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO accounts (id, active, security_revision) VALUES
      ('${f.teammate}', 1, 'fixture-r'), ('${f.invitee}', 0, 'fixture-r');
    INSERT INTO teams (id, name, owner_id) VALUES
      ('${f.converted}', 'Fixture delivery', '${f.teammate}'),
      ('${f.emptyTeam}', 'Fixture empty team', '${f.teammate}');
    INSERT INTO team_memberships VALUES
      ('${f.converted}', '${f.owner}', '${id(24)}', 10), ('${f.converted}', '${f.invitee}', '${id(25)}', NULL);
    INSERT INTO account_invitations (account_id, email, digest, expires_at)
    VALUES ('unredeemed', 'private-fixture@example.invalid', 'fixture-invite-secret', 9999999999999);
    INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('fixture-mailbox', '${f.owner}', 'Fixture mail');

    INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at, description)
    VALUES ('${f.project}', '${f.teammate}', 'Fixture project', 'https://example.invalid/private/repo', 'main', 1, 'Fixture notes');
    INSERT INTO items (account_id,id,kind,title,revision,created_at,updated_at) VALUES
      ('${f.owner}', '${f.sharedTask}', 'task', 'Fixture owner task', '${id(30)}', 1, 1),
      ('${f.teammate}', '${f.sharedTask}', 'task', 'Fixture teammate task', '${id(30)}', 1, 1),
      ('${f.owner}', '${f.prerequisite}', 'task', 'Fixture prerequisite', '${id(31)}', 1, 1),
      ('${f.teammate}', '${f.otherTask}', 'task', 'Fixture teammate only', '${id(32)}', 1, 1),
      ('${f.owner}', '${f.deletedTask}', 'task', 'Fixture deleted task', '${id(33)}', 1, 1),
      ('${f.teammate}', 'old-task', 'task', 'Fixture legacy task', '${id(34)}', 1, 1),
      ('${f.owner}', '${f.file}', 'file', 'Fixture file', '${id(35)}', 1, 1),
      ('${f.owner}', '${f.authored}', 'file', 'Fixture document', '${id(20)}', 1, 1),
      ('${f.owner}', '${id(39)}', 'mail-conversation', 'Fixture mail item', '${id(39)}', 1, 1);
    INSERT INTO mail_conversations VALUES ('fixture-mailbox', 'fixture-thread', '${f.owner}', '${id(39)}');
    INSERT INTO tasks (account_id, item_id, project_id)
      SELECT account_id, id, CASE WHEN account_id='${f.teammate}' THEN '${f.project}' END
      FROM items WHERE kind='task';
    INSERT INTO task_runs (account_id, task_id, id, claim_revision, phase, started_at, updated_at, expires_at)
      VALUES ('${f.teammate}', '${f.sharedTask}', '${id(36)}', 'fixture-claim-secret', 'implementation', 1, 2, 9999999999999);
    INSERT INTO tags VALUES
      ('${f.owner}', '${f.tag}', 'Fixture tag', 'fixture tag'),
      ('${f.teammate}', '${f.legacyTag}', 'Fixture old tag', 'fixture old tag');
    INSERT INTO item_tags VALUES ('${f.owner}', '${f.sharedTask}', '${f.tag}'),
      ('${f.teammate}', 'old-task', '${f.legacyTag}');
    INSERT INTO links VALUES
      ('${f.link}', '${f.owner}', 'https://example.invalid/private/link', 1),
      ('${f.legacyLink}', '${f.teammate}', 'https://example.invalid/private/legacy', 1);
    INSERT INTO task_views VALUES ('${f.owner}', '${f.hiddenView}', 'Fixture undoable view', 1,
      '${JSON.stringify(emptyFilters)}', 'priority', '${id(37)}');
    INSERT INTO item_relations VALUES ('${f.owner}', '${f.sharedTask}', '${f.hiddenView}'),
      ('${f.owner}', '${f.sharedTask}', '${f.link}');
    INSERT INTO item_edges VALUES ('${f.owner}', 'dependency', '${f.sharedTask}', '${f.prerequisite}');

    INSERT INTO files VALUES ('${f.owner}', '${f.file}', 'application/octet-stream', 7, NULL, NULL),
      ('${f.owner}', '${f.authored}', 'text/markdown', 7, NULL, '${body}');
    INSERT INTO file_objects (key, account_id, item_id, kind, state, expires_at) VALUES
      ('${body}', '${f.owner}', '${f.authored}', 'body', 'live', NULL),
      ('${image}', '${f.owner}', '${f.authored}', 'image', 'live', NULL),
      ('${chatImage}', '${f.teammate}', '${f.project}', 'project-chat-image', 'live', NULL),
      ('${removed}', '${f.teammate}', 'removed-item', 'body', 'removed', 1);
    INSERT INTO project_chat_sessions VALUES ('${f.project}', 'fixture-session', 'https://example.invalid/private/repo', 'main');
    INSERT INTO project_chat_turns (project_id, sequence, request_id, session_id, body, status, sent_at)
    VALUES ('${f.project}', 1, '${f.projectRequest}', 'fixture-session', 'Fixture question', 'completed', 1);
    INSERT INTO project_chat_images VALUES
      ('${f.project}', '${f.projectRequest}', '${f.projectImage}', 'fixture.png', 'image/png', ${png.length}, '${chatImage}', 0);

    INSERT INTO task_attachments
      (account_id, task_id, id, name, media_type, size, created_at, state, object_id, sha256)
    VALUES ('${f.owner}', '${f.sharedTask}', '${f.attachment}', 'fixture.png', 'image/png', ${png.length}, 1, 'ready', '${f.attachmentObject}', '${pngDigest}'),
      ('${f.owner}', '${f.deletedTask}', '${f.removedAttachment}', 'deleted.png', 'image/png', ${png.length}, 2, 'ready', NULL, NULL);
    INSERT INTO task_attachment_drafts VALUES ('${f.teammate}', '${id(38)}', '${f.draft}',
      'draft.png', 'image/png', ${png.length}, 2, 'staged', '${f.draftObject}', '${pngDigest}', 'owner');
    DELETE FROM items WHERE account_id='${f.owner}' AND id='${f.deletedTask}';
    INSERT INTO task_changes (account_id, version, projected_version)
      VALUES ('${f.owner}', 3, 1), ('${f.teammate}', 7, 2);
    INSERT INTO file_changes (account_id, version, projected_version)
      VALUES ('${f.owner}', 5, 2);
    INSERT INTO account_deletions (account_id,email,chat_recipients,mailboxes,mailbox_sockets)
    VALUES ('already-deleted','deleted-fixture@example.invalid','[]','[]','[]');
    INSERT INTO account_deletion_objects VALUES ('already-deleted','file','already-deleted/old-file');
    INSERT INTO account_object_writes VALUES ('old-lease','already-deleted','file','already-deleted/old-file',1);
  `);
  if (contacts) seedContacts(db);

  const soup = migrations.findIndex((path) =>
    path.endsWith("_workspace_soup/migration.sql"),
  );
  if (soup <= workspace) throw new Error("Expected Soup after workspaces.");
  await migrate(migrations.slice(workspace, soup));
}

export async function upgradeSoupWorkspaceFixture(
  db: Database,
  {
    beforeContacts = false,
    beforeMirrorRetirement = false,
    beforeDeliveryRetirement = false,
  } = {},
) {
  const root = new URL("../../apps/web/drizzle/", import.meta.url).pathname;
  const migrations = [...new Bun.Glob("*/migration.sql").scanSync(root)].sort();
  const start = migrations.findIndex((path) =>
    path.endsWith("_workspace_soup/migration.sql"),
  );
  if (start < 0) throw new Error("Missing workspace Soup migration.");
  for (const path of migrations.slice(start)) {
    if (beforeContacts && path.endsWith("_soup_contacts/migration.sql")) break;
    if (
      beforeMirrorRetirement &&
      path.endsWith("_retire_task_view_mirror/migration.sql")
    )
      break;
    if (
      beforeDeliveryRetirement &&
      path.endsWith("_retire_task_file_delivery_columns/migration.sql")
    )
      break;
    const sql = await Bun.file(root + path).text();
    db.transaction(() => db.exec(sql))();
  }
}

export async function upgradeSoupContactsFixture(db: Database) {
  const root = new URL("../../apps/web/drizzle/", import.meta.url).pathname;
  const migrations = [...new Bun.Glob("*/migration.sql").scanSync(root)].sort();
  const start = migrations.findIndex((path) =>
    path.endsWith("_soup_contacts/migration.sql"),
  );
  if (start < 0) throw new Error("Missing Contacts Soup migration.");
  for (const path of migrations.slice(start)) {
    const sql = await Bun.file(root + path).text();
    db.transaction(() => db.exec(sql))();
  }
}

const objectBodies = new Map<string, BlobPart>([
  [`${f.owner}/${f.file}`, "fixture"],
  [body, "# Soup\n"],
  [image, png],
  [chatImage, png],
  [removed, "# Removed\n"],
  [taskAttachmentObjectKey(f.owner, f.sharedTask, f.attachmentObject), png],
  [taskAttachmentObjectKey(f.owner, f.deletedTask, f.removedAttachment), png],
  [taskAttachmentObjectKey(f.teammate, id(38), f.draftObject), png],
  ["already-deleted/old-file", "deleted account fixture"],
]);

const writeFixtureObjects = async (
  directory: string,
  bucket: "FILE_UPLOADS" | "PROFILE_PHOTOS",
  bodies: ReadonlyMap<string, BlobPart>,
) => {
  const objects: Manifest["objects"][typeof bucket][number][] = [];
  for (const [key, value] of bodies) {
    const blob = new Blob([value]);
    const digest = await fileDigest(blob.stream());
    await Bun.write(objectFile(directory, bucket, objects.length), blob);
    objects.push({
      key,
      ...digest,
      etag: digest.sha256,
      last_modified: new Date(0).toISOString(),
    });
  }
  return objects;
};

export async function writeSoupWorkspaceFixture(
  directory: string,
  options: FixtureOptions = {},
) {
  await mkdir(directory, { mode: 0o700 });
  const database = join(directory, "database.sqlite");
  using db = new Database(database, { create: true });
  await chmod(database, 0o600);
  await seedSoupWorkspaceFixture(db, options);
  const { contacts = false } = options;
  if (contacts) await upgradeSoupWorkspaceFixture(db, { beforeContacts: true });
  const keyPath = join(directory, "audit.key");
  await Bun.write(keyPath, randomBytes(32));
  await chmod(keyPath, 0o600);

  await makeObjectDirectories(directory);
  return {
    INBOX_MESSAGES: [],
    SENT_MESSAGES: [],
    VAULT_FILES: [],
    FILE_UPLOADS: await writeFixtureObjects(
      directory,
      "FILE_UPLOADS",
      objectBodies,
    ),
    PROFILE_PHOTOS: contacts
      ? await writeFixtureObjects(
          directory,
          "PROFILE_PHOTOS",
          new Map([
            [c.personPhoto, contactPhoto],
            [c.undoPhoto, contactPhoto],
            [c.profilePhoto, contactPhoto],
          ]),
        )
      : [],
  } satisfies Manifest["objects"];
}

export async function archiveSoupWorkspaceFixture(
  directory: string,
  objects: Manifest["objects"],
  recipient: string,
) {
  const archive = join(directory, "archive");
  await makeObjectDirectories(archive);
  const dump = Bun.spawn(
    [
      "sqlite3",
      "-readonly",
      "-bail",
      "-init",
      "/dev/null",
      join(directory, "database.sqlite"),
      ".dump",
    ],
    {
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const [status, sql] = await Promise.all([
    dump.exited,
    new Response(dump.stdout).blob(),
  ]);
  if (status !== 0) throw new Error("Could not export the fixture database.");
  const database = await encrypt(
    recipient,
    join(archive, "database.sql.age"),
    sql.stream(),
  );
  for (const binding of ["FILE_UPLOADS", "PROFILE_PHOTOS"] as const) {
    for (const [i] of objects[binding].entries()) {
      await encrypt(
        recipient,
        objectFile(archive, binding, i) + ".age",
        Bun.file(objectFile(directory, binding, i)).stream(),
      );
    }
  }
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
        FILE_UPLOADS: bucket,
      },
    },
    database: { ...database, bookmark: "fixture" },
    objects,
  };
  await encrypt(
    recipient,
    join(archive, "manifest.json.age"),
    new Blob([JSON.stringify(manifest)]).stream(),
  );
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const contacts = args[0] === "--contacts";
  const [directory, recipient, ...extra] = contacts ? args.slice(1) : args;
  if (
    !directory ||
    directory.startsWith("--") ||
    extra.length ||
    (recipient && !/^age1[a-z0-9]{58}$/.test(recipient))
  )
    throw new Error(
      "Pass [--contacts] <new-local-fixture-directory> [age-public-recipient].",
    );
  const objects = await writeSoupWorkspaceFixture(directory, { contacts });
  if (recipient)
    await archiveSoupWorkspaceFixture(directory, objects, recipient);
  console.log("Created local Soup rehearsal fixture.");
}
