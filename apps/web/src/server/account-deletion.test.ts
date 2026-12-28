import { expect, it, vi } from "@effect/vitest";
import {
  currentExtensionPath,
  digestSecret,
} from "@orumai/core/extension-auth";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { retireDeliveryColumns } from "../../../../scripts/fixtures/retire-delivery-columns.ts";
import {
  deleteAccountPath,
  disablePilotPath,
  redeemInvitationPath,
  usersPath,
} from "../account-invitation-contract.ts";
import {
  chatDirectMessagesApi,
  chatHistoryInvalidated,
  chatMessagesApi,
} from "../chat-contract.ts";
import { workspaceEventsPath } from "../workspace-change-contract.ts";
import { transferWorkspaceApi, workspaceApi } from "../workspaces-contract.ts";
import { withAccountObjectWrite } from "./account-object-writes.ts";
import { deleteContact, writeProfile } from "./people-store.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  setupWorker,
} from "./worker-test-fixture.ts";
import { isActiveSocketSession, socketSession } from "./workspace-events.ts";

it("revokes access atomically, preserves shared data and resumes an interrupted account deletion", async () => {
  using sqlite = new Database(":memory:");
  const fileKeys = new Set<string>();
  const memberProfile = crypto.randomUUID();
  const peerProfile = crypto.randomUUID();
  const memberPhoto = crypto.randomUUID();
  const peerPhoto = crypto.randomUUID();
  const contactPhoto = crypto.randomUUID();
  const memberContact = crypto.randomUUID();
  const removedContact = crypto.randomUUID();
  const deletedContactPhoto = crypto.randomUUID();
  const peerContactPhoto = crypto.randomUUID();
  const photoKeys = new Set([
    memberPhoto,
    peerPhoto,
    contactPhoto,
    deletedContactPhoto,
    peerContactPhoto,
  ]);
  const vaultKeys = new Set([
    "vault-ready",
    "vault-pending",
    "vault-queued",
    "other-vault",
  ]);
  const inboxKeys = new Set([
    "mailboxes/private-mail/message",
    "mailboxes/shared-mail/message",
  ]);
  const sentKeys = new Set(inboxKeys);
  const makeBucket = (keys: Set<string>) => ({
    delete: async (batch: string[]) => {
      for (const key of batch) keys.delete(key);
    },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...keys]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
  });
  const historicalLinks = new Set<string>();
  const historicalFiles = new Set<string>();
  const historicalTasks = new Set<string>();
  const eraseLinks = vi
    .fn(async (name: string) => {
      historicalLinks.delete(name);
    })
    .mockRejectedValueOnce(new Error("Interrupted replica cleanup"));
  const eraseFiles = vi.fn(async (name: string) => {
    historicalFiles.delete(name);
  });
  const eraseTasks = vi.fn(async (name: string) => {
    historicalTasks.delete(name);
  });
  const disconnected = vi.fn();
  const published = vi.fn();
  const connected: NonNullable<ReturnType<typeof socketSession>>[] = [];
  const fixture = await setupWorker(sqlite, {
    FILE_UPLOADS: makeBucket(fileKeys) as unknown as WorkerEnv["FILE_UPLOADS"],
    PROFILE_PHOTOS: makeBucket(
      photoKeys,
    ) as unknown as WorkerEnv["PROFILE_PHOTOS"],
    INBOX_MESSAGES: makeBucket(
      inboxKeys,
    ) as unknown as WorkerEnv["INBOX_MESSAGES"],
    SENT_MESSAGES: makeBucket(
      sentKeys,
    ) as unknown as WorkerEnv["SENT_MESSAGES"],
    INBOX_UPDATES: {
      getByName: (name: string) => ({
        fetch: async (_url: string, init: RequestInit) => {
          connected.push(socketSession(new Headers(init.headers))!);
          return new Response(null, { status: 204 });
        },
        disconnectAccount: async (id: string) => disconnected(name, id),
        publish: (change: string, id: string) => published(name, change, id),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  Object.assign(fixture.env, {
    VAULT_FILES: makeBucket(vaultKeys),
    SAVED_LINKS: {
      getByName: (name: string) => ({ eraseAccount: () => eraseLinks(name) }),
    },
    FILES_INDEX: {
      getByName: (name: string) => ({ eraseAccount: () => eraseFiles(name) }),
    },
    TASKS_REPLICA: {
      getByName: (name: string) => ({ eraseAccount: () => eraseTasks(name) }),
    },
  });
  const { call, signIn, cookies } = fixture;
  const owner = cookies(await signIn(password));
  const activate = async (address: string) => {
    const { accountId, secret } = await invitePilot(
      { ...fixture, session: owner },
      address,
    );
    vi.stubGlobal("fetch", async () => new Response(""));
    try {
      expect(
        (
          await call(redeemInvitationPath, {
            secret,
            newPassword: pilotPassword,
          })
        ).status,
      ).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    return {
      id: accountId,
      cookie: cookies(await signIn(pilotPassword, address)),
    };
  };

  const member = await activate(pilotEmail);
  const peerEmail = "peer@example.net";
  const peer = await activate(peerEmail);
  historicalLinks.add(member.id);
  historicalLinks.add(peer.id);
  for (const replica of [historicalFiles, historicalTasks]) {
    for (const account of [member.id, peer.id]) {
      replica.add(account);
      replica.add(`${account}:1`);
    }
  }
  const shared = crypto.randomUUID();
  const pendingInvitation = crypto.randomUUID();
  const sharedAttachment = `task-attachments/${member.id}/shared-item/attachment`;
  const sharedDraft = `task-attachments/${member.id}/shared-draft/object`;
  const sharedCleanup = `task-attachments/${member.id}/shared-removed/object`;
  const token = `one_ext_${"x".repeat(43)}`;
  const tokenDigest = await digestSecret(token);
  const checkToken = () =>
    fixture.request(currentExtensionPath, {
      headers: { authorization: `Bearer ${token}` },
    });
  const channel = "a".repeat(32);
  const direct = "b".repeat(32);
  const unrelated = "c".repeat(32);
  const privateChannel = "d".repeat(32);
  const seed = (sql: string) =>
    sqlite.query<unknown, Record<string, string>>(sql).run({
      $member: member.id,
      $peer: peer.id,
      $shared: shared,
      $pendingInvitation: pendingInvitation,
      $sharedAttachment: sharedAttachment,
      $sharedDraft: sharedDraft,
      $sharedCleanup: sharedCleanup,
      $channel: channel,
      $direct: direct,
      $unrelated: unrelated,
      $private: privateChannel,
      $memberPhoto: memberPhoto,
      $peerPhoto: peerPhoto,
      $peerContactPhoto: peerContactPhoto,
      $tokenDigest: tokenDigest,
      $memberProfile: memberProfile,
      $peerProfile: peerProfile,
    });
  sqlite.transaction(() => {
    seed(
      "INSERT INTO people (id, account_id, name, photo, revision) VALUES ($memberProfile, $member, 'Member', $memberPhoto, 'v'), ($peerProfile, $peer, 'Peer', $peerPhoto, 'v')",
    );
    seed(
      "INSERT INTO people (id, directory_owner_id, name, photo, revision) VALUES ('peer-contact', $peer, 'Peer contact', $peerContactPhoto, 'v')",
    );
    seed(`INSERT INTO person_addresses (email, owner_account_id, person_id) VALUES
      ('alias@example.net', $member, $memberProfile),
      ('contact@example.net', $peer, 'peer-contact')`);
    seed(
      "INSERT INTO chat_channels VALUES ($channel, $member, 'Shared'), ($private, $member, 'Private')",
    );
    seed("INSERT INTO chat_channel_memberships VALUES ($channel, $peer)");
    seed(`INSERT INTO chat_conversations (id, channel_id, participant_one_id, participant_two_id) VALUES
      ($channel, $channel, NULL, NULL), ($private, $private, NULL, NULL),
      ($direct, NULL, min($member, $peer), max($member, $peer)), ($unrelated, NULL, $peer, 'owner')`);
    seed(`INSERT INTO chat_messages VALUES
      ($channel, 1, $peer, 'r1', 'Keep', 1), ($channel, 2, $member, 'r2', 'Remove', 2),
      ($direct, 1, $peer, 'r3', 'Remove both sides', 1), ($direct, 2, $member, 'r4', 'Remove', 2),
      ($unrelated, 1, 'owner', 'r5', 'Keep unrelated', 1)`);
    seed(
      "INSERT INTO teams (id, name, owner_id) VALUES ($shared, 'Shared', $member), ('private-team', 'Private', $member)",
    );
    seed(
      "INSERT INTO team_memberships VALUES ($shared, $peer, 'accepted', 1), ($shared, 'owner', $pendingInvitation, NULL), ('private-team', $peer, 'pending', NULL)",
    );
    seed(
      "INSERT INTO workspace_items VALUES ($shared, 'shared-item', 'task', 'Keep', 'v', 1, 1)",
    );
    seed(
      "INSERT INTO workspace_tasks (workspace_id, item_id, author, author_account_id) VALUES ($shared, 'shared-item', 'contributor', $member)",
    );
    seed(`INSERT INTO workspace_task_attachments
      (workspace_id, task_id, id, name, media_type, size, created_at, state, object_key)
      VALUES ($shared, 'shared-item', 'shot', 'Keep.png', 'image/png', 1, 1, 'ready', $sharedAttachment)`);
    seed(`INSERT INTO workspace_task_attachment_drafts VALUES
      ($shared, 'shared-draft', 'shot', 'Keep.png', 'image/png', 1, 1, 'staged', 'object', $sharedDraft, 'hash', 'contributor', $member)`);
    seed(`INSERT INTO workspace_deleted_task_attachments VALUES
      ($shared, 'shared-removed', 'shot', $sharedCleanup, 1)`);
    seed(
      "INSERT INTO mailboxes VALUES ('private-mail', $member, 'Private'), ('shared-mail', 'owner', 'Shared')",
    );
    seed(
      "INSERT INTO mailbox_grants VALUES ($member, 'shared-mail', 1, 0, 0), ($peer, 'shared-mail', 1, 0, 0)",
    );
    seed(`INSERT INTO mail_index_messages (mailbox_id, id, thread_id, folder, sender, recipient, subject, timestamp)
      VALUES ('shared-mail', 'message', 'thread', 'inbox', 'from', 'to', 'Keep', 1)`);
    seed(
      "INSERT INTO mail_reader_status VALUES ('shared-mail', 'message', $member, 0, 1), ('shared-mail', 'message', $peer, 1, 1)",
    );
    seed(
      "INSERT INTO links VALUES ('member-link', $member, 'https://example.net/', 1), ('peer-link', $peer, 'https://example.org/', 2)",
    );
    seed("INSERT INTO tags VALUES ($member, 'tag', 'Tag', 'tag')");
    seed(
      "INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at) VALUES ($member, 'task', 'task', 'Task', 'v', 1, 1), ($member, 'file', 'file', 'File', 'v', 1, 1)",
    );
    seed(
      "INSERT INTO task_projects (account_id, id, name, repository_url, base_branch, created_at) VALUES ($member, 'project', 'Project', 'https://example.net/', 'main', 1)",
    );
    seed("INSERT INTO item_relations VALUES ($member, 'file', 'project')");
    seed(
      "INSERT INTO items VALUES ($member, 'prerequisite', 'task', 'Prepare', 'r', 1, 1)",
    );
    seed(
      "INSERT INTO tasks (account_id, item_id, status) VALUES ($member, 'prerequisite', 'not-started')",
    );
    seed(
      "INSERT INTO tasks (account_id, item_id, description, status, priority, author, project_id) VALUES ($member, 'task', '', 'not-started', 'working', 'Member', 'project')",
    );
    seed(
      "INSERT INTO item_edges VALUES ($member, 'dependency', 'task', 'prerequisite')",
    );
    seed(
      "INSERT INTO task_runs (account_id, task_id, id, claim_revision, phase, started_at, updated_at) VALUES ($member, 'task', 'run', 'v', 'running', 1, 1)",
    );
    seed(
      "INSERT INTO task_claim_failures (account_id, task_id, revision, reference, kind, attempts, at, retry_at) VALUES ($member, 'prerequisite', 'r', 'attempt', 'unknown', 1, 1, 2)",
    );
    seed(
      "INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at) VALUES ($member, 'view', 'view', 'View', 'v', 1, 1)",
    );
    seed(
      "INSERT INTO saved_views (account_id, item_id, definition) VALUES ($member, 'view', '{}')",
    );
    seed(
      "INSERT INTO task_attachments (account_id, task_id, id, name, media_type, size, created_at, state) VALUES ($member, 'task', 'shot', 'Shot', 'image/png', 1, 1, 'ready')",
    );
    seed(
      "INSERT INTO task_attachment_drafts (account_id, task_id, id, name, media_type, size, created_at, state, object_id, sha256, author) VALUES ($member, 'draft', 'id', 'Draft', 'image/png', 1, 1, 'staged', 'object', 'hash', 'Member')",
    );
    seed(`INSERT INTO files (account_id, item_id, media_type, size, document_key)
      VALUES ($member, 'file', 'text/markdown', 1, 'documents/' || $member || '/file/body')`);
    seed(
      `INSERT INTO task_changes (account_id, version) VALUES ($member, 3), ($peer, 5)`,
    );
    seed(
      `INSERT INTO file_changes (account_id, version) VALUES ($member, 7), ($peer, 11)`,
    );
    seed(`INSERT INTO file_objects (key, account_id, item_id, kind, state)
      VALUES ('document-images/' || $member || '/file/staged', $member, 'file', 'image', 'staged')`);
    seed(
      "INSERT INTO calendars (account_id, id, name, name_key, color) VALUES ($member, 'calendar', 'Calendar', 'calendar', 'blue')",
    );
    seed(
      "INSERT INTO calendar_events (id, account_id, calendar_id, uid, ics, revision) VALUES ('event', $member, 'calendar', 'uid', 'ics', 'v')",
    );
    seed(
      "INSERT INTO push_subscriptions (id, account_id, session_id, security_revision, endpoint, p256dh, auth, created_at) VALUES ('push', $member, 'session', 'v', 'https://push.example.net', 'key', 'auth', 1)",
    );
    seed(
      "INSERT INTO calendar_push_outbox (event_id, subscription_id, remind_at, expires_at, next_attempt_at) VALUES ('event', 'push', 1, 2, 1)",
    );
    seed(
      "INSERT INTO personal_vaults (id, owner_id, kdf_salt, kdf_iterations, wrapped_key, key_id, wrapped_private_key, public_key, created_at, revision_at) VALUES ('vault', $member, 'salt', 1, 'key', 'id', 'private', 'public', 1, 1)",
    );
    seed(
      "INSERT INTO personal_vault_logins (id, vault_id, name, wrapped_key, details, created_at, revision_at) VALUES ('item', 'vault', 'Encrypted', 'key', '{}', 1, 1)",
    );
    seed(`INSERT INTO personal_vault_attachments (id, item_id, owner_id, name, wrapped_key, size, item_key, revision_at, expires_at, ready_at, create_digest)
      VALUES ('vault-ready', 'item', $member, 'File', 'key', 1, 'key', 1, 10, 1, 'hash'),
             ('vault-pending', 'item', $member, 'File', 'key', 1, 'key', 1, 10, NULL, 'pending')`);
    seed(
      "INSERT INTO personal_vault_attachment_cleanup (id, owner_id, delete_after) VALUES ('vault-queued', $member, 1000)",
    );
    seed(
      "INSERT INTO extension_tokens (id, owner_id, digest, scope, created_at) VALUES ('token', $member, $tokenDigest, 'links', 1)",
    );
  })();
  retireDeliveryColumns(sqlite);
  const db = fixture.env.DB;
  await writeProfile(
    db,
    member.id,
    memberContact,
    undefined,
    "Contact",
    ["contact@example.net"],
    contactPhoto,
  );
  const deletedRevision = (await writeProfile(
    db,
    member.id,
    removedContact,
    undefined,
    "Removed contact",
    ["removed@example.net"],
    deletedContactPhoto,
  ))!;
  expect(
    await deleteContact(db, member.id, removedContact, deletedRevision),
  ).toMatchObject({ status: "ok" });
  expect(
    sqlite.query("SELECT id FROM workspace_items WHERE kind='contact'").all(),
  ).toEqual([{ id: memberContact }]);
  expect(
    sqlite
      .query(
        "SELECT count(*) FROM workspace_item_changes WHERE resource='kind' AND second_id='contact'",
      )
      .values(),
  ).toEqual([[2]]);
  for (const key of [
    `${member.id}/file`,
    `documents/${member.id}/file/body`,
    `document-images/${member.id}/file/staged`,
    `task-attachments/${member.id}/task/shot`,
    `task-attachments/${member.id}/draft/object`,
    `${peer.id}/keep`,
    sharedAttachment,
    sharedDraft,
    sharedCleanup,
  ])
    fileKeys.add(key);

  const connect = (cookie: string) =>
    fixture.request(workspaceEventsPath, {
      headers: { upgrade: "websocket", origin: fixture.origin, cookie },
    });
  expect((await connect(member.cookie)).status).toBe(204);
  expect((await checkToken()).status).toBe(204);
  expect((await connect(peer.cookie)).status).toBe(204);
  expect(
    (await call(deleteAccountPath, { accountId: member.id }, member.cookie))
      .status,
  ).toBe(403);
  expect(
    (await call(deleteAccountPath, { accountId: "owner" }, owner)).status,
  ).toBe(403);

  const removeMember = () =>
    call(deleteAccountPath, { accountId: member.id }, owner);
  const snapshot = (table: string) =>
    sqlite.query(`SELECT * FROM ${table}`).all();
  const expectBlocked = async () => {
    const tables = [
      "accounts",
      "teams",
      "team_memberships",
      "workspace_items",
      "items",
    ];
    const before = tables.map(snapshot);
    const response = await removeMember();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("transfer ownership"),
    });
    expect(tables.map(snapshot)).toEqual(before);
    expect(snapshot("account_deletions")).toEqual([]);
    expect(snapshot("account_deletion_objects")).toEqual([]);
    expect(disconnected).not.toHaveBeenCalled();
    expect(eraseLinks).not.toHaveBeenCalled();
    expect((await checkToken()).status).toBe(204);
  };
  await expectBlocked();
  const sharedAttachments = () =>
    [
      "workspace_task_attachments",
      "workspace_task_attachment_drafts",
      "workspace_deleted_task_attachments",
    ].map((table) =>
      sqlite.query(`SELECT * FROM ${table} WHERE workspace_id = ?`).all(shared),
    );
  const attachmentRows = sharedAttachments();
  expect(
    (
      await call(
        transferWorkspaceApi(shared),
        {
          accountId: peer.id,
          email: peerEmail,
          revision: 0,
          confirmSharedContent: true,
        },
        member.cookie,
      )
    ).status,
  ).toBe(204);
  expect(
    await (await call(workspaceApi(shared), undefined, peer.cookie)).json(),
  ).toMatchObject({
    id: shared,
    role: "owner",
    members: expect.arrayContaining([
      expect.objectContaining({ accountId: member.id, role: "member" }),
    ]),
    invitations: [{ id: pendingInvitation, email: "owner@example.net" }],
  });
  seed(
    `INSERT INTO workspace_items VALUES ('private-team', 'item', 'task', 'Keep', 'v', 1, 1)`,
  );
  await expectBlocked();
  seed("DELETE FROM workspace_items WHERE workspace_id = 'private-team'");
  seed(`INSERT INTO workspace_deleted_task_attachments VALUES
    ('private-team', 'removed', 'shot', 'private-receipt', 1)`);
  await expectBlocked();
  seed(
    "DELETE FROM workspace_deleted_task_attachments WHERE workspace_id = 'private-team'",
  );

  const uploading = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const lateKey = `${member.id}/late`;
  const upload = withAccountObjectWrite(
    fixture.env.DB,
    member.id,
    "file",
    lateKey,
    async () => {
      started.resolve();
      await uploading.promise;
      fileKeys.add(lateKey);
    },
  );
  await started.promise;
  try {
    expect((await removeMember()).status).toBe(503);
    expect(
      (await call(chatDirectMessagesApi, undefined, member.cookie)).status,
    ).toBe(401);
    expect((await checkToken()).status).toBe(401);
    expect(await isActiveSocketSession(fixture.env.DB, connected[0]!)).toBe(
      false,
    );
    expect(disconnected).toHaveBeenCalledWith(
      `workspace:${member.id}`,
      member.id,
    );
    expect(published).toHaveBeenCalledWith(
      `workspace:${peer.id}`,
      chatHistoryInvalidated,
      peer.id,
    );
    expect(
      (await call(chatMessagesApi(direct), undefined, peer.cookie)).status,
    ).toBe(404);
    expect(
      await (
        await call(chatMessagesApi(channel), undefined, peer.cookie)
      ).json(),
    ).toMatchObject({
      messages: [{ body: "Keep", sequence: 1 }],
    });
    expect((await connect(peer.cookie)).status).toBe(204);
  } finally {
    uploading.resolve();
    await upload;
  }

  expect((await removeMember()).status).toBe(503);
  expect(await (await call(usersPath, undefined, owner)).json()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: member.id, active: false, deleting: true }),
    ]),
  );
  expect((await removeMember()).status).toBe(204);
  expect(eraseLinks.mock.calls).toEqual([[member.id], [member.id]]);
  expect([...historicalLinks]).toEqual([peer.id]);
  expect(eraseFiles.mock.calls).toEqual([[member.id], [`${member.id}:1`]]);
  expect(eraseTasks.mock.calls).toEqual([[member.id], [`${member.id}:1`]]);
  expect([...historicalFiles]).toEqual([peer.id, `${peer.id}:1`]);
  expect([...historicalTasks]).toEqual([peer.id, `${peer.id}:1`]);
  expect(
    sqlite.query("SELECT account_id, version FROM task_changes").all(),
  ).toEqual([{ account_id: peer.id, version: 5 }]);
  expect(
    sqlite.query("SELECT account_id, version FROM file_changes").all(),
  ).toEqual([{ account_id: peer.id, version: 11 }]);
  expect([...fileKeys]).toEqual([
    `${peer.id}/keep`,
    sharedAttachment,
    sharedDraft,
    sharedCleanup,
  ]);
  expect([...photoKeys]).toEqual([peerPhoto, peerContactPhoto]);
  expect([...vaultKeys]).toEqual(["other-vault"]);
  expect([...inboxKeys]).toEqual(["mailboxes/shared-mail/message"]);
  expect([...sentKeys]).toEqual(["mailboxes/shared-mail/message"]);

  const post = await call(
    chatMessagesApi(channel),
    { requestId: crypto.randomUUID(), body: "After deletion" },
    peer.cookie,
  );
  expect(post.status).toBe(201);
  expect(
    await (await call(chatMessagesApi(channel), undefined, peer.cookie)).json(),
  ).toMatchObject({
    messages: [
      { sequence: 1, body: "Keep" },
      { sequence: 3, body: "After deletion" },
    ],
  });
  expect(
    (await call(chatMessagesApi(unrelated), undefined, peer.cookie)).status,
  ).toBe(200);
  expect(
    sqlite.query("SELECT owner_id FROM teams WHERE id = ?").values(shared),
  ).toEqual([[peer.id]]);
  expect(snapshot("workspace_items")).toMatchObject([
    { workspace_id: shared, id: "shared-item" },
  ]);
  expect(sharedAttachments()).toEqual(attachmentRows);
  expect(
    sqlite
      .query("SELECT id FROM teams WHERE id = 'private-team' OR owner_id = ?")
      .all(member.id),
  ).toEqual([]);
  expect(
    sqlite
      .query(
        "SELECT account_id FROM account_initial_workspaces WHERE account_id = ?",
      )
      .all(member.id),
  ).toEqual([]);
  expect(
    sqlite.query("SELECT account_id FROM mail_reader_status").values(),
  ).toEqual([[peer.id]]);
  expect(sqlite.query("SELECT id FROM links").values()).toEqual([
    ["peer-link"],
  ]);
  expect(sqlite.query("SELECT id FROM people ORDER BY id").values()).toEqual([
    [peerProfile],
    ["peer-contact"],
  ]);
  expect(
    sqlite.query("SELECT email, person_id FROM person_addresses").all(),
  ).toEqual([{ email: "contact@example.net", person_id: "peer-contact" }]);
  expect(sqlite.query("SELECT id FROM contact_deletions").all()).toEqual([]);
  for (const table of [
    "account_deletions",
    "account_deletion_objects",
    "account_object_writes",
    "items",
    "item_relations",
    "item_edges",
    "item_changes",
    "tags",
    "task_projects",
    "saved_views",
    "task_runs",
    "task_claim_failures",
    "task_attachments",
    "task_attachment_drafts",
    "deleted_task_attachments",
    "files",
    "file_objects",
    "calendar_events",
    "calendar_push_outbox",
    "push_subscriptions",
    "calendars",
    "personal_vaults",
    "personal_vault_logins",
    "personal_vault_attachment_cleanup",
    "personal_vault_attachments",
    "extension_tokens",
  ])
    expect(
      sqlite.query(`SELECT count(*) FROM ${table}`).values(),
      table,
    ).toEqual([[0]]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);

  const fresh = await activate(pilotEmail);
  expect(fresh.id).not.toBe(member.id);
  expect(
    await (await call(chatDirectMessagesApi, undefined, fresh.cookie)).json(),
  ).toEqual([]);
  expect(
    (await call(disablePilotPath, { accountId: fresh.id }, owner)).status,
  ).toBe(204);
  expect(
    (await call(deleteAccountPath, { accountId: fresh.id }, owner)).status,
  ).toBe(204);
});
