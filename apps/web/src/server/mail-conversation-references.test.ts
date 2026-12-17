import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  conversationApi,
  mailRouteFor,
  type MailFolder,
} from "../inbox-contract.ts";
import { workspaceItemReference } from "../item-reference-contract.ts";
import { mailboxParameter, mailboxUrl } from "../mail-settings-contract.ts";
import { searchApi, type SearchResponse } from "../search-contract.ts";
import {
  resolveMailConversationReferences,
  resolveMailMessageReference,
} from "./mail-conversation-items.ts";
import { indexMail, mailIndexCoverage } from "./mail-index.ts";
import { trashMail } from "./mail-trash.ts";
import { mailDatabase } from "./mailbox.ts";
import { resolveItemReference } from "./workspace-item.ts";
import {
  email,
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";

const messageId = (folder: MailFolder = "inbox") =>
  `0-0000000000001-${crypto.randomUUID()}${folder === "inbox" ? ".eml" : ""}`;

it("resolves one live conversation across folders, matches and replies", async () => {
  using sqlite = new Database(":memory:");
  const { db, env, cookies, signIn } = await setupWorker(sqlite);
  cookies(await signIn(password));
  const actor = workspaceActorFixture(sqlite, "owner");
  const thread = ["<shared-thread@example.test>"];
  const seed = async (
    subject: string,
    timestamp: number,
    folder: MailFolder,
  ) => {
    const id = messageId(folder);
    await indexMail(db, {
      id,
      folder,
      from: "sender@example.test",
      to: "recipient@example.test",
      subject,
      bodyText: "Private message body",
      timestamp,
      messageIds: thread,
      unread: true,
    });
    return id;
  };
  const original = await seed("Original subject", 1, "inbox");
  const sent = await seed("Visible subject", 2, "sent");
  const select = (id: string) =>
    resolveMailMessageReference(env.DB, actor, { mailboxId: "personal", id });
  const stored = sqlite
    .query<{ conversationItemId: string }, []>(
      "SELECT item_id AS conversationItemId FROM mail_conversations",
    )
    .get()!;
  const reference = {
    source: "mail",
    mailboxId: "personal",
    ...stored,
  } as const;
  const read = () =>
    resolveMailConversationReferences(env.DB, actor, [reference]);

  expect(await select(original)).toEqual(reference);
  expect(await select(sent)).toEqual(reference);
  expect(await read()).toEqual([
    {
      reference,
      title: "Original subject",
      href: `/app/mail/all/${sent}?mailbox=personal`,
    },
  ]);

  const reply = await seed("Re: Visible subject", 3, "inbox");
  await trashMail(db, original);
  expect(await select(original)).toBeNull();
  expect(await select(reply)).toEqual(reference);
  const prepare = vi.spyOn(env.DB, "prepare");
  const changes = sqlite.query("SELECT total_changes()").values();
  const resolved = await resolveMailConversationReferences(env.DB, actor, [
    ...Array.from({ length: 120 }, () => ({
      ...reference,
      conversationItemId: crypto.randomUUID(),
    })),
    reference,
    { ...reference, messageId: original },
    { ...reference, messageId: messageId() },
    { ...reference, mailboxId: "bad/path" },
    { ...reference, mailboxId: "other" },
  ]);
  expect(resolved).toEqual([
    {
      reference,
      title: "Visible subject",
      href: `/app/mail/all/received/${reply.slice(0, -4)}?mailbox=personal`,
    },
  ]);
  expect(prepare).toHaveBeenCalledTimes(1);
  prepare.mockRestore();
  const target = new URL(resolved[0]!.href, "https://example.test");
  expect(target.searchParams.get(mailboxParameter)).toBe("personal");
  expect(mailRouteFor(target.pathname)).toEqual({ folder: "all", id: reply });
  expect(sqlite.query("SELECT total_changes()").values()).toEqual(changes);
  expect(
    sqlite
      .query("SELECT unread FROM mail_index_messages WHERE id = ?")
      .values(reply),
  ).toEqual([[1]]);
  expect(sqlite.query("SELECT * FROM mail_reader_status").all()).toEqual([]);

  await trashMail(db, sent);
  await trashMail(db, reply);
  expect(await read()).toEqual([]);
  expect(await select(reply)).toBeNull();
  expect(
    sqlite.query("SELECT item_id FROM mail_conversations").values(),
  ).toEqual([[reference.conversationItemId]]);
  for (const table of [
    "item_changes",
    "workspace_items",
    "workspace_item_changes",
  ]) {
    expect(
      sqlite
        .query(`SELECT 1 FROM ${table} WHERE id = ?`)
        .get(reference.conversationItemId),
    ).toBeNull();
  }
});

it("requires both mailbox ownership and live read access under the current session", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite, {
    receivingAddresses: [
      "personal@example.test",
      email,
      "assigned@example.test",
    ],
  });
  const { call, env, cookies, signIn } = fixture;
  const ownerCookie = cookies(await signIn(password));
  const owner = workspaceActorFixture(sqlite, "owner");
  const { accountId, secret } = await invitePilot({
    ...fixture,
    session: ownerCookie,
  });
  screenPilotPasswords();
  try {
    expect(
      (await call(redeemInvitationPath, { secret, newPassword: pilotPassword }))
        .status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const readerCookie = cookies(await signIn(pilotPassword, pilotEmail));
  const reader = workspaceActorFixture(sqlite, accountId);
  const signInMailbox = "test-receiving-1";
  const grantedMailbox = "test-receiving-2";
  sqlite.run("DELETE FROM mailbox_grants WHERE mailbox_id = ?", [
    signInMailbox,
  ]);
  sqlite.run("INSERT INTO mailbox_grants VALUES (?, ?, 1, 0, 0)", [
    accountId,
    grantedMailbox,
  ]);
  // Reuse the exact message/thread ID across mailboxes.
  const id = messageId();
  const boxes = ["personal", signInMailbox, grantedMailbox];
  for (const mailboxId of boxes) {
    await indexMail(mailDatabase(env.DB, mailboxId), {
      id,
      folder: "inbox",
      from: "sender@example.test",
      to: "recipient@example.test",
      subject: `Planning ${mailboxId}`,
      timestamp: 1,
      messageIds: [],
    });
  }
  const select = (mailboxId: string, actor = owner) =>
    resolveMailMessageReference(env.DB, actor, { mailboxId, id });
  const personal = (await select("personal"))!;
  const signInReference = (await select(signInMailbox))!;
  const granted = (await select(grantedMailbox))!;
  const references = [personal, signInReference, granted];
  // Genuine Search results still work for delegated Mail.
  const search = async (cookie: string) => {
    const response = await call(
      `${searchApi}?q=Planning&type=mail`,
      undefined,
      cookie,
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as typeof SearchResponse.Type).results;
  };
  expect(await search(readerCookie)).toMatchObject([
    { id, mailboxId: grantedMailbox },
  ]);
  const delegated = await call(
    mailboxUrl(conversationApi(id), grantedMailbox),
    undefined,
    readerCookie,
  );
  expect(delegated.status).toBe(200);
  expect(await delegated.json()).toMatchObject({
    messages: [
      { id, mailboxId: grantedMailbox, subject: `Planning ${grantedMailbox}` },
    ],
  });
  const ownerResults = await search(ownerCookie);
  expect(ownerResults).toHaveLength(boxes.length);
  for (const result of ownerResults) {
    const ref = await resolveMailMessageReference(env.DB, owner, result);
    expect(ref).toEqual(
      references.find(
        ({ mailboxId }) =>
          "mailboxId" in result && mailboxId === result.mailboxId,
      ),
    );
  }
  expect(
    new Set(references.map(({ conversationItemId }) => conversationItemId))
      .size,
  ).toBe(boxes.length);
  expect(await select(grantedMailbox, reader)).toBeNull();
  expect(await select("personal", reader)).toBeNull();
  expect(await select(signInMailbox, reader)).toBeNull();
  expect(
    await resolveMailConversationReferences(env.DB, reader, references),
  ).toEqual([]);
  expect(
    await resolveMailConversationReferences(env.DB, owner, [
      { ...personal, mailboxId: grantedMailbox },
      { ...granted, mailboxId: "personal" },
    ]),
  ).toEqual([]);

  const initial = sqlite
    .query<{ id: string }, []>(
      "SELECT workspace_id AS id FROM account_initial_workspaces WHERE account_id = 'owner'",
    )
    .get()!;
  const itemId = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Private task', 'rev', 1, 1)",
    [initial.id, itemId],
  );
  const workspace = workspaceItemReference({
    workspaceId: initial.id,
    id: itemId,
  });
  expect(await resolveItemReference(env.DB, owner, workspace)).not.toBeNull();
  expect(await resolveItemReference(env.DB, reader, workspace)).toBeNull();

  sqlite.run(
    "UPDATE mailbox_grants SET can_read = 0 WHERE account_id = 'owner' AND mailbox_id = ?",
    [grantedMailbox],
  );
  expect(await select(grantedMailbox)).toBeNull();
  expect(await resolveItemReference(env.DB, owner, workspace)).not.toBeNull();
  const read = (actor = owner) =>
    resolveMailConversationReferences(env.DB, actor, references);
  expect(new Set((await read()).map(({ reference }) => reference))).toEqual(
    new Set([personal, signInReference]),
  );
  expect(await search(readerCookie)).toMatchObject([
    { id, mailboxId: grantedMailbox },
  ]);

  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
    [initial.id],
  );
  expect(await resolveItemReference(env.DB, owner, workspace)).toBeNull();
  expect(await read()).toHaveLength(2);

  // A partial index can resolve known rows but cannot guess a missing anchor.
  expect(await mailIndexCoverage(mailDatabase(env.DB, signInMailbox))).toBe(
    "incomplete",
  );
  sqlite.run("DELETE FROM mail_index_messages WHERE mailbox_id = ?", [
    signInMailbox,
  ]);
  expect(await select(signInMailbox)).toBeNull();
  expect(await read()).toMatchObject([{ reference: personal }]);
  sqlite.run("DELETE FROM oneapp_auth_sessions WHERE session_id = ?", [
    owner.sessionId,
  ]);
  expect(await select("personal")).toBeNull();
  expect(await read()).toEqual([]);
});
