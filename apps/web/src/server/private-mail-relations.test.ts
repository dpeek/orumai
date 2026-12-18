import { expect, it, vi } from "@effect/vitest";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { Database } from "bun:sqlite";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  itemRelationApi,
  itemRelationsApi,
  privateMailRelationsApi,
  privateMailChoicesApi,
  privateMailSearchApi,
} from "../item-relations-contract.ts";
import { itemCursor, itemsAccessHeader } from "../item-sync-contract.ts";
import {
  workspaceItemReference,
  type ItemReference,
} from "../item-reference-contract.ts";
import {
  searchApi,
  searchLimit,
  searchResultKey,
  decodeWorkspaceSearchPage,
} from "../search-contract.ts";
import { taskViewDefinition } from "../saved-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { auditSoupWorkspaces } from "../../../../scripts/audit-soup-workspaces.ts";
import {
  itemCursorStatement,
  workspaceItemCursorStatement,
} from "./item-cursor.ts";
import { setItemReferenceRelation } from "./item-relations-store.ts";
import { readItemPage, readWorkspaceItemPage } from "./item-sync.ts";
import { resolveMailMessageReference } from "./mail-conversation-items.ts";
import { indexMail, indexMailStatements } from "./mail-index.ts";
import { emptyMailTrash, restoreMail, trashMail } from "./mail-trash.ts";
import { canAccessMailbox, mailDatabase } from "./mailbox.ts";
import { deleteContact, readContact, restoreContact } from "./people-store.ts";
import {
  listPrivateMailRelations,
  setPrivateMailRelation,
} from "./private-mail-relations.ts";
import { writeSavedView } from "./saved-views-store.ts";
import {
  listItemSources,
  workspaceItemSourceAccess,
} from "./workspace-access.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";

const itemId = (edge: "low" | "high", n: number) =>
  `${edge === "low" ? "00000000" : "ffffffff"}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const message = (n: number, ...threads: number[]) => ({
  id: `0-${String(n).padStart(13, "0")}-${crypto.randomUUID()}.eml`,
  folder: "inbox" as const,
  from: "sender@example.test",
  to: "recipient@example.test",
  subject: `Private thread ${n}`,
  timestamp: n,
  messageIds: threads.map((thread) => `<${thread}@example.test>`),
  unread: true,
});

const fixture = async (sqlite: Database, populated = false) => {
  const worker = await setupWorker(
    sqlite,
    {
      receivingAddresses: ["personal@example.test", "owned-box@example.test"],
      INBOX_MESSAGES: { delete: async () => {} } as never,
    },
    populated ? "private_mail_relations" : undefined,
  );
  const { env, cookies, signIn } = worker;
  const cookie = cookies(await signIn(password));
  const actor = workspaceActorFixture(sqlite, "owner");
  const d1 = env.DB;
  const source = (await listItemSources(d1, actor))![0]!;
  const { workspaceId, accessRevision } = source;
  const box = mailDatabase(d1, "test-receiving-1");
  const key = new Uint8Array(32).fill(1);
  const ref = async (id: string) =>
    (await resolveMailMessageReference(d1, actor, {
      mailboxId: "test-receiving-1",
      id,
    }))!;
  const task = (id: string) => {
    sqlite.run("INSERT INTO items VALUES ('owner', ?, 'task', ?, 'r', 1, 1)", [
      id,
      `Task ${id}`,
    ]);
    return workspaceItemReference({ workspaceId, id });
  };
  const read = (input: unknown, revision = accessRevision) =>
    listPrivateMailRelations(d1, actor, input, revision);
  const write = (
    source: unknown,
    target: unknown,
    linked = true,
    revision = accessRevision,
  ) => setPrivateMailRelation(d1, actor, { source, target }, linked, revision);
  const pairs = () =>
    sqlite
      .query("SELECT first_id, second_id FROM item_relations ORDER BY 1, 2")
      .values();
  const receipt = async () => ({
    account: await itemCursorStatement(d1, "owner").first(),
    workspace: await workspaceItemCursorStatement(d1, workspaceId, {
      sql:
        "EXISTS (" +
        workspaceItemSourceAccess(actor, workspaceId, "write", accessRevision)
          .sql +
        ")",
      bindings: workspaceItemSourceAccess(
        actor,
        workspaceId,
        "write",
        accessRevision,
      ).bindings,
    }).first(),
  });
  const pages = async (version = 0) => ({
    account: await readItemPage(d1, "owner", version),
    legacy: await readItemPage(d1, "owner", version, "1"),
    workspace: await readWorkspaceItemPage(d1, actor, {
      workspaceId,
      accessRevision,
      version,
    }),
  });
  const audit = () => auditSoupWorkspaces(sqlite, key).issues;
  const privateRequest = (
    path: string,
    value: unknown,
    method = "POST",
    session = cookie,
    cursor = itemCursor(source, 0),
  ) =>
    worker.request(path, {
      method,
      headers: {
        cookie: session,
        origin: worker.origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [itemsAccessHeader]: cursor,
      },
      body: JSON.stringify(value),
    });
  const search = async (
    reference: ItemReference,
    options: {
      offset?: number;
      query?: string;
      includePrevious?: boolean;
    } = {},
  ) => {
    const { offset = 0, query = "", includePrevious } = options;
    const response = await privateRequest(privateMailSearchApi, {
      reference,
      offset,
      includePrevious,
      filters: {
        query,
        type: reference.source === "mail" ? "all" : "mail",
        tagIds: [],
        workspaceIds: [],
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return decodeWorkspaceSearchPage(await response.json());
  };
  return {
    ...worker,
    privateRequest,
    search,
    cookie,
    actor,
    source,
    workspaceId,
    accessRevision,
    d1,
    box,
    ref,
    task,
    read,
    write,
    pairs,
    receipt,
    pages,
    audit,
  };
};

it("links and unlinks through either authorized detail without exposing private pairs through ordinary item reads", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const mail = message(1, 1);
  await indexMail(f.box, mail);
  const task = f.task(itemId("low", 1));
  const secondTask = f.task(itemId("high", 2));
  const firstSession = f.cookie;
  const secondSession = f.cookies(await f.signIn(password));
  expect(secondSession).not.toBe(firstSession);
  const send = (
    method: string,
    value: unknown,
    cookie = firstSession,
    cursor = itemCursor(f.source, 0),
  ) =>
    f.request(privateMailRelationsApi, {
      method,
      headers: {
        cookie,
        origin: f.origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [itemsAccessHeader]: cursor,
      },
      body: JSON.stringify(value),
    });
  const selection = { source: "mail", mailboxId: f.box.mailboxId, id: mail.id };
  const options = await send("POST", { origin: task, query: "thread" });
  expect(options.status).toBe(200);
  expect(options.headers.get("cache-control")).toBe("no-store");
  const {
    items: [conversation],
  } = (await options.json()) as { items: { reference: unknown }[] };
  expect(conversation).toMatchObject({
    title: mail.subject,
    kind: "mail-conversation",
  });
  const endpoints = { source: task, target: conversation!.reference };
  const before = await f.receipt();
  expect((await send("PUT", endpoints)).status).toBe(204);
  expect((await send("PUT", endpoints, secondSession)).status).toBe(204);
  expect(f.pairs()).toHaveLength(1);
  expect(
    await (await send("POST", { origin: task }, secondSession)).json(),
  ).toMatchObject({
    items: [conversation],
  });
  const reverse = await send("POST", { origin: selection }, secondSession);
  expect(reverse.status).toBe(200);
  const mailDetail = (await reverse.json()) as { origin: unknown };
  expect(mailDetail).toMatchObject({
    items: [{ title: `Task ${task.id}`, reference: task }],
  });
  expect(
    await (
      await f.call(itemRelationsApi(task.id), undefined, secondSession)
    ).json(),
  ).toEqual([]);
  expect(await f.receipt()).toEqual(before);

  // A linked high-ranked task must not occupy one of the picker slots.
  for (let index = 2; index <= 50; index++) f.task(itemId("low", index));
  const choices = await send(
    "POST",
    { origin: selection, query: "Task" },
    secondSession,
  );
  expect(choices.status).toBe(200);
  const result = (await choices.json()) as { items: { reference: unknown }[] };
  expect(result.items).toHaveLength(50);
  expect(result.items.map(({ reference }) => reference)).toContainEqual(
    secondTask,
  );
  expect(result.items.map(({ reference }) => reference)).not.toContainEqual(
    task,
  );
  const reverseEndpoints = { source: mailDetail.origin, target: secondTask };
  expect((await send("PUT", reverseEndpoints, secondSession)).status).toBe(204);

  const { accountId, secret } = await invitePilot({
    ...f,
    session: firstSession,
  });
  screenPilotPasswords();
  try {
    expect(
      (
        await f.call(redeemInvitationPath, {
          secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const delegate = f.cookies(await f.signIn(pilotPassword, pilotEmail));
  const [delegateSource] = (await listItemSources(
    f.d1,
    workspaceActorFixture(sqlite, accountId),
  ))!;
  sqlite.run("INSERT INTO mailbox_grants VALUES (?, ?, 1, 0, 1)", [
    accountId,
    f.box.mailboxId!,
  ]);
  expect(
    await canAccessMailbox(mailDatabase(f.d1, f.box.mailboxId!, accountId)),
  ).toBe(true);
  const delegateResponse = await send(
    "POST",
    { origin: selection },
    delegate,
    itemCursor(delegateSource!, 0),
  );
  expect(delegateResponse.status).toBe(404);
  expect(await delegateResponse.json()).toEqual({
    error: "Related items unavailable.",
  });
  expect((await send("DELETE", endpoints, delegate)).status).toBe(404);
  expect(
    (
      await send("PUT", {
        source: task,
        target: { ...(await f.ref(mail.id)), mailboxId: "forged" },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await send(
        "PUT",
        endpoints,
        firstSession,
        itemCursor({ ...f.source, accessRevision: "0".repeat(32) }, 0),
      )
    ).status,
  ).toBe(404);
  const file = itemId("low", 51);
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'file', 'Private file', 'r', 1, 1)",
    [file],
  );
  expect(
    (
      await send("PUT", {
        source: { ...task, id: file },
        target: conversation!.reference,
      })
    ).status,
  ).toBe(404);

  // The picker was opened before the owner lost management. Existing links
  // stay readable while mutations in either direction are denied.
  sqlite.run(
    "UPDATE mailbox_grants SET can_manage = 0 WHERE account_id = 'owner' AND mailbox_id = ?",
    [f.box.mailboxId!],
  );
  expect((await send("DELETE", reverseEndpoints, secondSession)).status).toBe(
    404,
  );
  expect(
    await (await send("POST", { origin: selection }, secondSession)).json(),
  ).toMatchObject({
    canWrite: false,
    items: [{ reference: task }, { reference: secondTask }].sort((a, b) =>
      a.reference.id.localeCompare(b.reference.id),
    ),
  });
  sqlite.run(
    "UPDATE mailbox_grants SET can_manage = 1 WHERE account_id = 'owner' AND mailbox_id = ?",
    [f.box.mailboxId!],
  );
  expect((await send("DELETE", reverseEndpoints, secondSession)).status).toBe(
    204,
  );
  expect(
    (
      await send(
        "DELETE",
        { source: mailDetail.origin, target: task },
        secondSession,
      )
    ).status,
  ).toBe(204);
  expect((await send("DELETE", endpoints)).status).toBe(204);
  expect(f.pairs()).toEqual([]);
});

it("moves both orders of private links atomically through a multi-thread merge and keeps Trash private", async () => {
  using sqlite = new Database(":memory:");
  const { d1, box, env, ref, task, read, write, pairs, pages, receipt, audit } =
    await fixture(sqlite);
  const first = message(1, 1);
  const second = message(2, 2);
  const third = message(3, 3);
  const bridge = message(4, 1, 2, 3);
  await indexMail(box, first);
  await indexMail(box, second);
  await indexMail(box, third);
  const [survivor, loser, otherLoser] = await Promise.all([
    ref(first.id),
    ref(second.id),
    ref(third.id),
  ]);
  const low = task(itemId("low", 1));
  const high = task(itemId("high", 2));
  const collision = task(itemId("high", 3));
  const tag = itemId("low", 4);
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'Planning', 'planning')", [
    tag,
  ]);
  sqlite.run("INSERT INTO item_tags VALUES ('owner', ?, ?)", [
    loser.conversationItemId,
    tag,
  ]);
  sqlite.run("INSERT INTO item_tags VALUES ('owner', ?, ?)", [
    survivor.conversationItemId,
    tag,
  ]);
  sqlite.run("INSERT INTO item_relations VALUES ('owner', ?, ?)", [
    low.id,
    high.id,
  ]);
  sqlite.run(
    "INSERT INTO mail_reader_status (account_id, mailbox_id, message_id, unread, revision) VALUES ('owner', ?, ?, 0, 1)",
    [box.mailboxId!, second.id],
  );

  const cold = await pages();
  const clock = await receipt();
  const resumed = await pages(cold.account.version);
  expect(await write(low, loser)).toBe(true);
  expect(await write(loser, high)).toBe(true);
  expect(await write(loser, high)).toBe(false);
  expect(await write(survivor, collision)).toBe(true);
  expect(await write(loser, collision)).toBe(true);
  expect(await write(otherLoser, low)).toBe(true);
  expect(await read(loser)).toHaveLength(3);
  expect(await read(low)).toHaveLength(2);
  expect(await pages()).toEqual(cold);
  expect(await receipt()).toEqual(clock);
  expect(audit()).toMatchObject({
    unsupportedMailboxEdges: 0,
    invalidChangeKeys: 0,
    invalidWorkspaceMailKeys: 0,
  });

  const beforeMerge = pairs();
  const merge = await indexMailStatements(box, bridge);
  await expect(
    box.batch([...merge, box.prepare("SELECT * FROM missing_table")]),
  ).rejects.toThrow();
  expect(pairs()).toEqual(beforeMerge);
  expect(await read(otherLoser)).toHaveLength(1);
  await Promise.all([box.batch(merge), indexMail(box, bridge)]);
  expect(await ref(second.id)).toEqual(survivor);
  expect(await ref(third.id)).toEqual(survivor);
  expect(await read(loser)).toEqual([]);
  expect(await write(loser, low)).toBeNull();
  expect(await read(survivor)).toHaveLength(3);
  expect(await read(low)).toMatchObject([{ mail: { reference: survivor } }]);
  expect(pairs()).toEqual([
    [low.id, survivor.conversationItemId],
    [low.id, high.id],
    [survivor.conversationItemId, high.id],
    [survivor.conversationItemId, collision.id],
  ]);
  expect(
    sqlite.query("SELECT item_id, tag_id FROM item_tags").values(),
  ).toEqual([[survivor.conversationItemId, tag]]);
  expect(
    sqlite.query("SELECT unread FROM mail_reader_status").values(),
  ).toEqual([[0]]);
  expect(
    sqlite
      .query("SELECT unread FROM mail_index_messages WHERE id = ?")
      .values(second.id),
  ).toEqual([[1]]);
  expect(await pages()).toEqual(cold);
  expect(await pages(cold.account.version)).toEqual(resumed);
  expect(await receipt()).toEqual(clock);

  await trashMail(box, first.id);
  expect(await read(survivor)).toHaveLength(3);
  await emptyMailTrash({ ...env, DB: box });
  expect(await read(high)).toMatchObject([{ mail: { title: second.subject } }]);
  for (const { id } of [second, third, bridge]) await trashMail(box, id);
  expect(await read(survivor)).toEqual([]);
  expect(await read(high)).toEqual([]);
  expect(await write(survivor, high, false)).toBeNull();
  expect(pairs()).toHaveLength(4);
  expect(await restoreMail(box, bridge.id)).toBe(true);
  expect(await read(high)).toMatchObject([{ mail: { title: bridge.subject } }]);
  await emptyMailTrash({ ...env, DB: box });
  expect(await read(survivor)).toHaveLength(3);
  await trashMail(box, bridge.id);
  await emptyMailTrash({ ...env, DB: box });
  expect(pairs()).toEqual([[low.id, high.id]]);
  expect(await pages()).toEqual(cold);
  expect(await pages(cold.account.version)).toEqual(resumed);
  expect(await receipt()).toEqual(clock);
  expect(sqlite.query("SELECT * FROM mail_conversations").all()).toEqual([]);
  expect(
    sqlite.query("SELECT * FROM workspace_item_relations").all(),
  ).toHaveLength(1);
  expect(
    await setItemReferenceRelation(
      d1,
      workspaceActorFixture(sqlite, "owner"),
      { source: low, target: survivor },
      "related",
      true,
      "unused",
    ),
  ).toBeNull();
});

it("links all eligible item kinds through both details and finds only explicit neighbours", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const mail = message(1, 1);
  await indexMail(f.box, mail);
  await indexMail(f.box, { ...message(2, 2), subject: mail.subject });
  const conversation = await f.ref(mail.id);
  const { workspaceId } = f;
  const id = (n: number) => itemId("low", n);
  const task = f.task(id(1));
  sqlite.run("INSERT INTO tasks (account_id,item_id) VALUES ('owner',?)", [
    task.id,
  ]);
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'file', 'Notes', 'r', 1, 1)",
    [id(2)],
  );
  sqlite.run(
    "INSERT INTO files VALUES ('owner', ?, 'text/plain', 5, NULL, NULL)",
    [id(2)],
  );
  sqlite.run(
    "INSERT INTO task_projects VALUES (?, 'owner', 'Project', 'https://example.test/repo', 'main', 1, '')",
    [id(3)],
  );
  sqlite.run(
    "INSERT INTO links VALUES (?, 'owner', 'https://example.test/docs', 1)",
    [id(4)],
  );
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'Planning', 'planning')", [
    id(5),
  ]);
  await writeSavedView(
    f.d1,
    "owner",
    {
      _tag: "Create",
      id: id(6),
      name: "Saved view",
      definition: taskViewDefinition({
        filters: emptyFilters,
        sort: "updated",
      }),
    },
    1,
  );
  sqlite.run(
    "INSERT INTO people (id, directory_owner_id, name, kind, revision) VALUES (?, 'owner', 'Contact', 'person', 'r')",
    [id(7)],
  );
  const ordinary = f.task(id(8));
  expect(
    await setItemReferenceRelation(
      f.d1,
      f.actor,
      { source: task, target: ordinary },
      "related",
      true,
      f.accessRevision,
    ),
  ).toBe(true);

  const endpoints = [
    "task",
    "file",
    "project",
    "link",
    "tag",
    "view",
    "contact",
  ].map((kind, n) => ({
    kind,
    reference: workspaceItemReference({ workspaceId, id: id(n + 1) }),
  }));
  const mailOrigin = {
    source: "mail",
    mailboxId: conversation.mailboxId,
    id: mail.id,
  };
  const choices = await f.privateRequest(privateMailRelationsApi, {
    origin: mailOrigin,
    query: "",
  });
  expect(choices.status).toBe(200);
  expect(await choices.json()).toMatchObject({
    items: expect.arrayContaining(
      endpoints.map((item) => expect.objectContaining(item)),
    ),
  });
  const pick = await f.privateRequest(privateMailChoicesApi, {
    source: "workspace",
    query: "",
  });
  expect(pick.status).toBe(200);
  expect(await pick.json()).toEqual(
    expect.arrayContaining(
      endpoints.map((item) => expect.objectContaining(item)),
    ),
  );
  const before = await f.receipt();
  for (const { reference } of endpoints) {
    const fromItem = { source: reference, target: conversation };
    const fromMail = { source: conversation, target: reference };
    expect(
      (await f.privateRequest(privateMailRelationsApi, fromItem, "PUT")).status,
    ).toBe(204);
    const reverse = await f.privateRequest(privateMailRelationsApi, {
      origin: reference,
    });
    expect(reverse.status).toBe(200);
    expect(await reverse.json()).toMatchObject({
      items: [{ reference: conversation }],
    });
    const mailPage = await f.search(reference);
    expect(mailPage.results).toMatchObject([{ kind: "mail", id: mail.id }]);
    expect(mailPage.total).toBe(1);
    expect(
      (await f.privateRequest(privateMailRelationsApi, fromItem, "DELETE"))
        .status,
    ).toBe(204);
    expect(
      (await f.privateRequest(privateMailRelationsApi, fromMail, "PUT")).status,
    ).toBe(204);
  }

  const fromMail = await f.privateRequest(privateMailRelationsApi, {
    origin: mailOrigin,
  });
  expect(await fromMail.json()).toMatchObject({
    items: expect.arrayContaining(
      endpoints.map((item) => expect.objectContaining(item)),
    ),
  });
  const page = await f.search(conversation);
  expect(page.total).toBe(endpoints.length);
  expect(page.groups).toEqual([{ workspaceId, count: endpoints.length }]);
  expect(page.results.map(({ id }) => id).sort()).toEqual(
    endpoints.map(({ reference }) => reference.id),
  );
  expect((await f.search(ordinary)).results).toEqual([]);
  expect(await f.receipt()).toEqual(before);

  const personalView = workspaceItemReference({ workspaceId, id: id(9) });
  sqlite.run(
    "INSERT INTO personal_views VALUES ('owner', ?, 'Aggregate', ?, 'r', 1, 1)",
    [
      personalView.id,
      JSON.stringify({
        source: "search",
        query: { type: "all", query: "", tagIds: [], workspaceIds: [] },
        layout: "list",
        grouped: false,
        sort: "default",
        columns: ["title"],
      }),
    ],
  );
  expect(
    (
      await f.privateRequest(
        privateMailRelationsApi,
        {
          source: personalView,
          target: conversation,
        },
        "PUT",
      )
    ).status,
  ).toBe(404);

  const shared = workspaceItemReference({ workspaceId: id(10), id: id(11) });
  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', 'Shared source')",
    [shared.workspaceId],
  );
  sqlite.run(
    "INSERT OR IGNORE INTO workspace_item_readers (workspace_id, account_id) VALUES (?, 'owner')",
    [shared.workspaceId],
  );
  sqlite.run(
    "INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at) VALUES (?, ?, 'task', 'Shared task', 'r', 1, 1)",
    [shared.workspaceId, shared.id],
  );
  const sharedSource = (await listItemSources(f.d1, f.actor))!.find(
    ({ workspaceId }) => workspaceId === shared.workspaceId,
  )!;
  expect(
    (
      await f.privateRequest(
        privateMailRelationsApi,
        {
          source: conversation,
          target: shared,
        },
        "PUT",
        f.cookie,
        itemCursor(sharedSource, 0),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await f.privateRequest(
        privateMailRelationsApi,
        {
          origin: shared,
        },
        "POST",
        f.cookie,
        itemCursor(sharedSource, 0),
      )
    ).status,
  ).toBe(404);

  const foreign = workspaceItemReference({ workspaceId: id(20), id: task.id });
  expect(
    (
      await f.privateRequest(
        privateMailRelationsApi,
        { source: conversation, target: foreign },
        "PUT",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await f.privateRequest(privateMailSearchApi, {
        reference: foreign,
        filters: { type: "mail", query: "", tagIds: [] },
        offset: 0,
      })
    ).status,
  ).toBe(404);
});

it("filters and counts private pairs before paging and fails closed when access changes", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const mail = message(1, 1);
  await indexMail(f.box, mail);
  const conversation = await f.ref(mail.id);
  const source = f.task(itemId("low", 1));
  const total = 2 * searchLimit + 4;
  for (let n = 0; n < total; n++) {
    const task = f.task(itemId("high", n + 1));
    expect(await f.write(conversation, task)).toBe(true);
    const entry = message(n + 2, n + 2);
    await indexMail(f.box, entry);
    expect(await f.write(source, await f.ref(entry.id))).toBe(true);
  }
  for (const reference of [conversation, source]) {
    const first = await f.search(reference);
    const middle = await f.search(reference, { offset: searchLimit });
    const last = await f.search(reference, { offset: 2 * searchLimit });
    const full = await f.search(reference, {
      offset: 2 * searchLimit,
      includePrevious: true,
    });
    expect(first).toMatchObject({ total, nextOffset: searchLimit });
    expect(middle).toMatchObject({ total, nextOffset: 2 * searchLimit });
    expect(last).toMatchObject({ total, nextOffset: null });
    expect(first.results).toHaveLength(searchLimit);
    expect(last.results).toHaveLength(4);
    expect(full.results).toEqual([
      ...first.results,
      ...middle.results,
      ...last.results,
    ]);
    expect(new Set(full.results.map(({ id }) => id)).size).toBe(total);
    expect((await f.search(reference, { query: "unmatched" })).total).toBe(0);
  }
  sqlite.run(
    "UPDATE mailbox_grants SET can_read = 0, can_manage = 0 WHERE account_id = 'owner' AND mailbox_id = ?",
    [conversation.mailboxId],
  );
  for (const reference of [conversation, source])
    expect(
      await f.search(reference, { offset: searchLimit, includePrevious: true }),
    ).toMatchObject({
      results: [],
      groups: [],
      total: 0,
      nextOffset: null,
    });

  sqlite.run(
    "UPDATE workspace_item_readers SET revision = ? WHERE account_id = 'owner'",
    [crypto.randomUUID().replaceAll("-", "")],
  );
  const stale = await f.privateRequest(privateMailSearchApi, {
    reference: conversation,
    filters: { type: "all", query: "", tagIds: [] },
    offset: 0,
  });
  expect(stale.status).toBe(404);
  expect(await stale.text()).not.toContain(conversation.conversationItemId);
});

it("applies revocations at execution, checks current management and workspace grants, and isolates a delegated account", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const mail = message(1, 1);
  await indexMail(f.box, mail);
  const ref = await f.ref(mail.id);
  const task = f.task(itemId("low", 1));
  const unlinked = f.task(itemId("high", 2));
  expect(await f.write(ref, task)).toBe(true);

  const { accountId, secret } = await invitePilot({ ...f, session: f.cookie });
  screenPilotPasswords();
  try {
    expect(
      (
        await f.call(redeemInvitationPath, {
          secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const delegateCookie = f.cookies(await f.signIn(pilotPassword, pilotEmail));
  const delegate = workspaceActorFixture(sqlite, accountId);
  sqlite.run("INSERT INTO mailbox_grants VALUES (?, ?, 1, 0, 1)", [
    accountId,
    f.box.mailboxId!,
  ]);
  expect(
    await canAccessMailbox(mailDatabase(f.d1, f.box.mailboxId!, accountId)),
  ).toBe(true);
  const normalMail = await f.call(
    `${searchApi}?q=Private+thread&type=mail&workspace=all`,
    undefined,
    delegateCookie,
  );
  expect(decodeWorkspaceSearchPage(await normalMail.json())).toMatchObject({
    total: 1,
    results: [{ kind: "mail", id: mail.id, mailboxId: ref.mailboxId }],
  });
  const delegateSource = (await listItemSources(f.d1, delegate))!.find(
    ({ initial }) => initial,
  )!;
  const delegateCursor = itemCursor(delegateSource, 0);
  const detail = await f.privateRequest(
    privateMailRelationsApi,
    { origin: { source: "mail", mailboxId: ref.mailboxId, id: mail.id } },
    "POST",
    delegateCookie,
    delegateCursor,
  );
  expect(detail.status).toBe(404);
  expect(await detail.text()).not.toContain(task.id);
  const filtered = await f.privateRequest(
    privateMailSearchApi,
    {
      reference: ref,
      filters: { query: "", type: "all", tagIds: [] },
      offset: 0,
    },
    "POST",
    delegateCookie,
    delegateCursor,
  );
  expect(await filtered.json()).toMatchObject({
    total: 0,
    results: [],
    groups: [],
  });
  expect(
    await listPrivateMailRelations(f.d1, delegate, ref, f.accessRevision),
  ).toEqual([]);
  expect(
    await setPrivateMailRelation(
      f.d1,
      delegate,
      { source: ref, target: task },
      false,
      f.accessRevision,
    ),
  ).toBeNull();

  const editGrant = (read: number, manage: number) =>
    sqlite.run(
      "UPDATE mailbox_grants SET can_read = ?, can_manage = ? WHERE account_id = 'owner' AND mailbox_id = ?",
      [read, manage, f.box.mailboxId!],
    );
  const prepare = f.d1.prepare.bind(f.d1);
  const duringRead = vi
    .spyOn(f.d1, "prepare")
    .mockImplementationOnce((sql: string) => {
      editGrant(0, 0);
      return prepare(sql);
    });
  expect(await f.read(task)).toEqual([]);
  duringRead.mockRestore();
  const batch = f.d1.batch.bind(f.d1);
  editGrant(1, 1);
  const duringWrite = vi
    .spyOn(f.d1, "batch")
    .mockImplementationOnce((statements: D1PreparedStatement[]) => {
      editGrant(1, 0);
      return batch(statements);
    });
  expect(await f.write(ref, unlinked)).toBeNull();
  duringWrite.mockRestore();
  expect(await f.read(task)).toHaveLength(1);
  expect(await f.write(ref, task, false)).toBeNull();

  editGrant(1, 1);
  const otherRevision = crypto.randomUUID().replaceAll("-", "");
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = ? WHERE account_id = 'owner' AND workspace_id = ?",
    [otherRevision, task.workspaceId],
  );
  expect(await f.read(ref)).toEqual([]);
  expect(await f.write(ref, task, false)).toBeNull();
  expect(await f.read(ref, otherRevision)).toHaveLength(1);
  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE account_id = 'owner' AND workspace_id = ?",
    [task.workspaceId],
  );
  expect(await f.read(ref, otherRevision)).toEqual([]);
  expect(await f.write(ref, task, false, otherRevision)).toBeNull();
  sqlite.run(
    "INSERT INTO workspace_item_readers (account_id, workspace_id, revision) VALUES ('owner', ?, ?)",
    [task.workspaceId, otherRevision],
  );
  expect(await f.read(ref, otherRevision)).toHaveLength(1);
  sqlite.run("DELETE FROM oneapp_auth_sessions WHERE session_id = ?", [
    f.actor.sessionId,
  ]);
  expect(await f.read(ref, otherRevision)).toEqual([]);
  expect(await f.write(ref, task, false, otherRevision)).toBeNull();
  expect(f.pairs()).toHaveLength(1);
});

it("opens the newest matching message in mixed and private Search with a stable conversation relationship", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const oldest = { ...message(1, 1), subject: "Task launch plan" };
  const match = { ...message(2, 1), subject: "Re: Task launch plan" };
  const latest = { ...message(3, 1), subject: "Unrelated reply" };
  await indexMail(f.box, oldest);
  const conversation = await f.ref(oldest.id);
  const linked = f.task(itemId("low", 1));
  expect(await f.write(linked, conversation)).toBe(true);
  await indexMail(f.box, match);
  await indexMail(f.box, latest);
  expect(await f.ref(match.id)).toEqual(conversation);
  expect(await f.ref(latest.id)).toEqual(conversation);

  for (let i = 0; i < searchLimit; i++) f.task(itemId("high", i + 1));
  const fetchPage = async (offset: number) => {
    const response = await f.call(
      `${searchApi}?q=Task&workspace=all&offset=${offset}`,
      undefined,
      f.cookie,
    );
    expect(response.status).toBe(200);
    return decodeWorkspaceSearchPage(await response.json());
  };
  const first = await fetchPage(0);
  const second = await fetchPage(searchLimit);
  expect(first).toMatchObject({
    total: searchLimit + 2,
    nextOffset: searchLimit,
  });
  expect(second).toMatchObject({ total: searchLimit + 2, nextOffset: null });
  const results = [...first.results, ...second.results];
  expect(new Set(results.map(({ id }) => id)).size).toBe(searchLimit + 2);
  const mixedMail = results.filter(({ kind }) => kind === "mail");
  expect(mixedMail).toMatchObject([
    {
      kind: "mail",
      mailboxId: conversation.mailboxId,
      id: match.id,
      title: match.subject,
      timestamp: match.timestamp,
      threadId: expect.any(String),
    },
  ]);
  expect((await f.search(linked, { query: "Task" })).results).toEqual(
    mixedMail,
  );
  const latestMail = (await f.search(linked, { query: "Unrelated" })).results;
  expect(latestMail).toMatchObject([{ kind: "mail", id: latest.id }]);
  expect(latestMail.map(searchResultKey)).toEqual(
    mixedMail.map(searchResultKey),
  );
  const openSelected = () =>
    f.privateRequest(privateMailRelationsApi, {
      origin: {
        source: "mail",
        mailboxId: conversation.mailboxId,
        id: match.id,
      },
    });
  expect(await (await openSelected()).json()).toMatchObject({
    origin: conversation,
    items: [{ reference: linked, canUnlink: true }],
  });
  sqlite.run(
    "UPDATE mailbox_grants SET can_read = 0, can_manage = 0 WHERE account_id = 'owner' AND mailbox_id = ?",
    [conversation.mailboxId],
  );
  expect((await openSelected()).status).toBe(404);
  expect(await f.search(linked, { query: "Task" })).toMatchObject({
    results: [],
    total: 0,
    groups: [],
  });
});

it("preserves links through contact and saved view Undo, and drops them on permanent endpoint deletion", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite);
  const first = message(1, 1);
  const second = message(2, 2);
  await indexMail(f.box, first);
  await indexMail(f.box, second);
  const survivor = await f.ref(first.id);
  const loser = await f.ref(second.id);
  const contact = workspaceItemReference({
    workspaceId: f.workspaceId,
    id: itemId("low", 1),
  });
  const otherContact = workspaceItemReference({
    workspaceId: f.workspaceId,
    id: itemId("high", 2),
  });
  for (const { id } of [contact, otherContact]) {
    sqlite.run(
      "INSERT INTO people (id, directory_owner_id, name, kind, revision) VALUES (?, 'owner', 'Contact', 'person', 'r')",
      [id],
    );
  }
  const view = workspaceItemReference({
    workspaceId: f.workspaceId,
    id: itemId("low", 3),
  });
  const definition = taskViewDefinition({
    filters: emptyFilters,
    sort: "updated",
  });
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'view', 'Saved view', 'v', 1, 1)",
    [view.id],
  );
  sqlite.run("INSERT INTO saved_views VALUES ('owner', ?, ?, NULL)", [
    view.id,
    JSON.stringify(definition),
  ]);
  expect(await f.write(loser, view)).toBe(true);
  expect(await f.write(loser, contact)).toBe(true);
  expect(await f.write(survivor, contact)).toBe(true);
  expect(await f.write(loser, otherContact)).toBe(true);

  const now = Date.now();
  const viewReceipt = crypto.randomUUID();
  await writeSavedView(
    f.d1,
    "owner",
    { _tag: "Hide", id: view.id, receipt: viewReceipt },
    now,
  );
  expect(await f.read(view)).toEqual([]);
  expect((await f.search(view)).total).toBe(0);
  const removed = await deleteContact(f.d1, "owner", contact.id, "r", now);
  expect(removed.status).toBe("ok");
  if (removed.status !== "ok") throw new Error("Contact delete failed");
  expect(await f.read(contact)).toEqual([]);
  expect((await f.search(contact)).total).toBe(0);
  expect((await f.search(loser)).results).toMatchObject([
    { id: otherContact.id },
  ]);
  expect(await f.read(loser)).toMatchObject([
    { item: { reference: otherContact } },
  ]);
  expect(
    sqlite
      .query("SELECT item_relations FROM contact_deletions")
      .values()[0]![0],
  ).not.toContain(loser.conversationItemId);
  await indexMail(f.box, message(3, 1, 2));
  expect(
    sqlite
      .query("SELECT conversation_item_id FROM deleted_contact_mail_relations")
      .values(),
  ).toEqual([[survivor.conversationItemId]]);
  expect(await restoreContact(f.d1, "owner", removed.receipt, now)).toBe(
    contact.id,
  );
  expect(await f.read(contact)).toMatchObject([
    { mail: { reference: survivor } },
  ]);
  expect(
    sqlite.query("SELECT * FROM deleted_contact_mail_relations").all(),
  ).toEqual([]);

  await writeSavedView(
    f.d1,
    "owner",
    { _tag: "Restore", id: view.id, receipt: viewReceipt },
    now + 1,
  );
  expect(await f.read(view)).toMatchObject([{ mail: { reference: survivor } }]);
  expect((await f.search(contact)).total).toBe(1);
  expect((await f.search(view)).total).toBe(1);
  const revision = sqlite
    .query<{ revision: string }, [string]>(
      "SELECT revision FROM items WHERE id = ?",
    )
    .get(view.id)!.revision;
  expect(
    await writeSavedView(
      f.d1,
      "owner",
      { _tag: "Delete", id: view.id, revision },
      now + 2,
    ),
  ).toBe("deleted");
  expect(await f.read(view)).toEqual([]);

  const restored = (await readContact(f.d1, "owner", contact.id))!;
  const pending = await deleteContact(
    f.d1,
    "owner",
    contact.id,
    restored.revision,
    now,
  );
  expect(pending.status).toBe("ok");
  if (pending.status !== "ok") throw new Error("Contact delete failed");
  const removedOther = await deleteContact(
    f.d1,
    "owner",
    otherContact.id,
    "r",
    now,
  );
  expect(removedOther.status).toBe("ok");
  sqlite.run("DELETE FROM contact_deletions WHERE id = ?", [otherContact.id]);
  expect(
    sqlite
      .query("SELECT contact_id FROM deleted_contact_mail_relations")
      .values(),
  ).toEqual([[contact.id]]);
  const { results } = await f.box
    .prepare("SELECT id FROM mail_index_messages WHERE deleted = 0")
    .all<{ id: string }>();
  for (const { id } of results) await trashMail(f.box, id);
  await emptyMailTrash({ ...f.env, DB: f.box });
  expect(
    sqlite.query("SELECT * FROM deleted_contact_mail_relations").all(),
  ).toEqual([]);
  expect(await restoreContact(f.d1, "owner", pending.receipt, now)).toBe(
    contact.id,
  );
  expect(await f.read(contact)).toEqual([]);
  expect(f.pairs()).toEqual([]);
});

it("upgrades populated storage and detects leaked pair keys even after Mail items disappear", async () => {
  using sqlite = new Database(":memory:");
  const f = await fixture(sqlite, true);
  const first = message(1, 1);
  const second = message(2, 2);
  const gone = message(3, 3);
  for (const mail of [first, second, gone]) await indexMail(f.box, mail);
  const survivor = await f.ref(first.id);
  const loser = await f.ref(second.id);
  const purged = await f.ref(gone.id);
  const low = f.task(itemId("low", 1));
  const high = f.task(itemId("high", 2));
  const insertPair = (a: string, b: string) =>
    sqlite.run(
      "INSERT INTO item_relations VALUES ('owner', min(?, ?), max(?, ?))",
      [a, b, a, b],
    );
  const injectKey = (mailId: string, version: number) =>
    sqlite.run(
      "INSERT INTO item_changes VALUES ('owner', 'related', ?, ?, ?)",
      [low.id, mailId, version],
    );
  insertPair(low.id, high.id);
  insertPair(loser.conversationItemId, low.id);
  insertPair(loser.conversationItemId, purged.conversationItemId);
  expect(f.audit().unsupportedMailboxEdges).toBe(1);
  sqlite.run(
    "DELETE FROM item_relations WHERE first_id = min(?, ?) AND second_id = max(?, ?)",
    [
      loser.conversationItemId,
      purged.conversationItemId,
      loser.conversationItemId,
      purged.conversationItemId,
    ],
  );

  const contact = workspaceItemReference({
    workspaceId: f.workspaceId,
    id: itemId("low", 3),
  });
  sqlite.run(
    "INSERT INTO people (id, directory_owner_id, name, kind, revision) VALUES (?, 'owner', 'Contact', 'person', 'r')",
    [contact.id],
  );
  insertPair(loser.conversationItemId, contact.id);
  const pending = await deleteContact(f.d1, "owner", contact.id, "r");
  if (pending.status !== "ok") throw new Error("Contact delete failed");
  expect(
    sqlite
      .query("SELECT item_relations FROM contact_deletions")
      .values()[0]![0],
  ).toContain(loser.conversationItemId);
  const clean = await f.pages();
  const clock = await f.receipt();
  injectKey(loser.conversationItemId, 100);
  injectKey(purged.conversationItemId, 101);
  await trashMail(f.box, gone.id);
  await emptyMailTrash({ ...f.env, DB: f.box });
  expect(f.audit()).toMatchObject({
    invalidChangeKeys: 2,
    invalidWorkspaceMailKeys: 2,
  });
  expect(await f.pages()).toEqual(clean);
  expect(await f.receipt()).toEqual(clock);

  await f.applyRemainingMigrations();
  expect(
    sqlite
      .query("SELECT item_relations FROM contact_deletions")
      .values()[0]![0],
  ).not.toContain(loser.conversationItemId);
  expect(
    sqlite
      .query("SELECT conversation_item_id FROM deleted_contact_mail_relations")
      .values(),
  ).toEqual([[loser.conversationItemId]]);
  expect(f.audit()).toMatchObject({
    unsupportedMailboxEdges: 0,
    invalidChangeKeys: 0,
    invalidWorkspaceMailKeys: 0,
  });
  expect(await f.read(loser)).toHaveLength(1);
  expect(await f.pages()).toEqual(clean);

  injectKey(loser.conversationItemId, 102);
  // This indexing batch still uses the previous Worker's membership move,
  // tag copy and deletion statements. Link preservation lives in the schema.
  await f.box.batch(await indexMailStatements(f.box, message(4, 1, 2)));
  expect(await f.ref(second.id)).toEqual(survivor);
  expect(await f.read(low)).toMatchObject([{ mail: { reference: survivor } }]);
  expect(await f.pages()).toEqual(clean);
  expect(await f.pages(clean.account.version)).toMatchObject({
    account: { changes: [] },
    legacy: { changes: [] },
    workspace: { changes: [] },
  });
  expect(await f.receipt()).toEqual(clock);
  expect(f.audit()).toMatchObject({
    unsupportedMailboxEdges: 0,
    invalidChangeKeys: 0,
    invalidWorkspaceMailKeys: 0,
  });
  expect(
    await (await f.call(itemRelationsApi(low.id), undefined, f.cookie)).json(),
  ).toEqual([{ id: high.id, kind: "task", title: `Task ${high.id}` }]);
  expect(
    (
      await f.request(itemRelationApi(low.id, survivor.conversationItemId), {
        method: "PUT",
        headers: {
          origin: f.origin,
          cookie: f.cookie,
          "x-effect-auth-csrf": "1",
        },
      })
    ).status,
  ).toBe(404);
  expect(await f.read(low)).toHaveLength(1);
  expect(await restoreContact(f.d1, "owner", pending.receipt)).toBe(contact.id);
  expect(await f.read(contact)).toMatchObject([
    { mail: { reference: survivor } },
  ]);
});
