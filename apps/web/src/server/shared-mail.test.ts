import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import {
  allMailApiPath,
  conversationApi,
  conversationArchiveApi,
  conversationsApiPath,
  inboxApiPath,
  inboxChanged,
  inboxMessageApi,
  inboxOriginalApi,
  inboxReadApi,
  inboxSendPath,
  inboxUnreadPath,
  readableMailboxesPath,
  trashApiPath,
} from "../inbox-contract.ts";
import {
  mailboxAssignmentsApiPath,
  mailboxesApiPath,
  mailboxUrl,
} from "../mail-settings-contract.ts";
import { searchApi } from "../search-contract.ts";
import {
  mailboxAccessChanged,
  workspaceEventsPath,
} from "../workspace-change-contract.ts";
import { notifyInbox } from "./mail-delivery.ts";
import { indexMail } from "./mail-index.ts";
import { mailDatabase } from "./mailbox.ts";
import {
  isActiveSocketSession,
  publishWorkspaceChange,
  socketSession,
  workspaceSocketName,
} from "./workspace-events.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("scopes shared mail, unread state, and existing connections to each reader's current grant", async () => {
  using sqlite = new Database(":memory:");
  const raw = new Map<string, string>();
  const object = (key: string) => {
    const value = raw.get(key);
    return value === undefined
      ? null
      : {
          key,
          size: value.length,
          uploaded: new Date(1),
          body: new Response(value).body,
          arrayBuffer: () => new Response(value).arrayBuffer(),
        };
  };
  const get = vi.fn(async (key: string) => object(key));
  const makeSocket = (
    session: NonNullable<ReturnType<typeof socketSession>>,
  ) => ({
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => session,
    send: vi.fn(),
    close: vi.fn(),
  });
  const sockets = new Map<string, ReturnType<typeof makeSocket>[]>();
  const lastSocket = (name: string) => sockets.get(name)!.at(-1)!;
  const fixture = await setupWorker(sqlite, {
    APP_ORIGIN: "http://localhost:1337",
    INBOX_MESSAGES: {
      list: async () => ({ objects: [], truncated: false }),
      get,
      head: async (key: string) => object(key),
    } as unknown as WorkerEnv["INBOX_MESSAGES"],
    INBOX_UPDATES: {
      getByName: (name: string) => ({
        fetch: async (_url: string, init: RequestInit) => {
          const session = socketSession(new Headers(init.headers));
          if (
            !session ||
            !(await isActiveSocketSession(fixture.env.DB, session))
          )
            return new Response(null, { status: 403 });
          sockets.set(name, [
            ...(sockets.get(name) ?? []),
            makeSocket(session),
          ]);
          return new Response(null, { status: 204 });
        },
        publish: (
          change = inboxChanged as Parameters<typeof publishWorkspaceChange>[2],
          accountId?: string,
          sourceMailbox?: string,
        ) =>
          publishWorkspaceChange(
            fixture.env.DB,
            sockets.get(name) ?? [],
            change,
            accountId,
            sourceMailbox,
          ),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const { call, cookies, request, signIn, env, origin, awaitDeliveries } =
    fixture;
  const owner = cookies(await signIn(password));
  expect(owner).toBeTruthy();
  const reader = async (email: string) => {
    const reply = await call(invitationsPath, { email }, owner);
    expect(reply.status).toBe(201);
    const { accountId, link } = await reply.json();
    const newPassword = "shared mailbox local test passphrase";
    vi.stubGlobal("fetch", async () => new Response(""));
    try {
      expect(
        (
          await call(redeemInvitationPath, {
            secret: new URL(link).hash.slice(1),
            newPassword,
          })
        ).status,
      ).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    const cookie = cookies(await signIn(newPassword, email));
    expect(cookie).toBeTruthy();
    return { accountId: String(accountId), cookie };
  };
  const first = await reader("reader-one@example.test");
  const second = await reader("reader-two@example.test");
  const api = (cookie: string, path: string, method = "GET", body?: object) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const read = async (cookie: string, path: string) => {
    const response = await api(cookie, path);
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const socketFor = (cookie: string, mailboxId: string | null = null) =>
    request(mailboxUrl(workspaceEventsPath, mailboxId), {
      headers: { cookie, origin, upgrade: "websocket" },
    });
  const makeMailbox = async (name: string) => {
    const response = await call(
      mailboxesApiPath,
      { name, domain: "dpeek.com" },
      owner,
    );
    expect(response.status).toBe(201);
    return String((await response.json()).id);
  };
  const shared = await makeMailbox("shared");
  const extra = await makeMailbox("extra");
  const unassigned = await makeMailbox("unassigned");
  const seed = async (mailbox: string, subject: string, timestamp: number) => {
    const id = `0-0000000000001-${crypto.randomUUID()}.eml`;
    const prefix = mailbox === "personal" ? "" : `mailboxes/${mailbox}/`;
    raw.set(
      prefix + id,
      [
        "From: Sender <sender@example.test>",
        "To: inbox@example.test",
        `Subject: ${subject}`,
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="test"',
        "",
        "--test",
        "Content-Type: text/plain",
        "",
        "Shared fixture body",
        "--test",
        'Content-Type: text/plain; name="fixture.txt"',
        'Content-Disposition: attachment; filename="fixture.txt"',
        "",
        "Fixture attachment",
        "--test--",
        "",
      ].join("\r\n"),
    );
    await indexMail(mailDatabase(env.DB, mailbox), {
      id,
      folder: "inbox",
      from: "sender@example.test",
      to: "inbox@example.test",
      subject,
      timestamp,
      messageIds: [],
      unread: true,
    });
    return id;
  };
  const sharedId = await seed(shared, "Fixture Shared", 4);
  const extraId = await seed(extra, "Fixture Extra", 3);
  const unassignedId = await seed(unassigned, "Fixture Unassigned", 2);
  const personalId = await seed("personal", "Fixture Personal", 1);
  const attachment = (id: string) => `${inboxMessageApi(id)}/attachments/0`;
  const entryPaths = (id: string) => [
    conversationApi(id),
    inboxMessageApi(id),
    inboxOriginalApi(id),
    attachment(id),
    `${attachment(id)}/preview`,
  ];
  const subjects = async (cookie: string, path: string) =>
    (await read(cookie, path)).messages.map(
      ({ subject }: { subject: string }) => subject,
    );
  const search = async (cookie: string) =>
    (await read(cookie, `${searchApi}?q=fixture&type=mail`)).results.map(
      ({ title }: { title: string }) => title,
    );
  const count = async (cookie: string, mailbox: string | null = null) =>
    (await read(cookie, mailboxUrl(inboxUnreadPath, mailbox))).unreadCount;
  const changeGrant = (
    reader: typeof first,
    mailboxId: string,
    method: "POST" | "PUT" | "DELETE" = "POST",
    canRead = true,
  ) =>
    api(
      owner,
      mailboxAssignmentsApiPath(reader.accountId),
      method,
      method === "DELETE"
        ? { mailboxId }
        : { mailboxId, canRead, canManage: true, canSendAs: false },
    );

  expect(await read(first.cookie, readableMailboxesPath)).toEqual({
    mailboxes: [],
  });
  expect((await api(first.cookie, conversationsApiPath)).status).toBe(403);
  expect((await socketFor(first.cookie, shared)).status).toBe(403);
  expect((await socketFor(first.cookie)).status).toBe(204);
  expect((await socketFor(second.cookie)).status).toBe(204);
  expect((await socketFor(owner)).status).toBe(204);
  const firstSocket = lastSocket(workspaceSocketName(first.accountId));
  const secondSocket = lastSocket(workspaceSocketName(second.accountId));
  const ownerSocket = lastSocket(workspaceSocketName("owner"));
  expect((await changeGrant(first, shared)).status).toBe(200);
  expect((await changeGrant(second, shared)).status).toBe(200);
  expect((await changeGrant(first, extra)).status).toBe(200);
  await awaitDeliveries();
  expect(firstSocket.send.mock.calls.flat()).toEqual([
    mailboxAccessChanged,
    mailboxAccessChanged,
  ]);
  expect(secondSocket.send).toHaveBeenCalledWith(mailboxAccessChanged);

  // A stray Personal grant must never open the migrated history.
  sqlite
    .query(`INSERT INTO mailbox_grants VALUES (?, 'personal', 1, 0, 0)`)
    .run(first.accountId);
  expect((await socketFor(first.cookie, "personal")).status).toBe(403);
  expect((await socketFor(first.cookie, shared)).status).toBe(204);
  const sharedSocket = lastSocket(shared);
  expect(
    (await read(first.cookie, readableMailboxesPath)).mailboxes
      .map(({ id }: { id: string }) => id)
      .sort(),
  ).toEqual([shared, extra].sort());
  expect(await subjects(first.cookie, conversationsApiPath)).toEqual([
    "Fixture Shared",
    "Fixture Extra",
  ]);
  expect(await subjects(second.cookie, conversationsApiPath)).toEqual([
    "Fixture Shared",
  ]);
  expect(
    await subjects(first.cookie, mailboxUrl(conversationsApiPath, extra)),
  ).toEqual(["Fixture Extra"]);
  expect(await search(first.cookie)).toEqual([
    "Fixture Shared",
    "Fixture Extra",
  ]);
  expect(await search(second.cookie)).toEqual(["Fixture Shared"]);
  expect(await count(first.cookie)).toBe(2);
  expect(await count(first.cookie, extra)).toBe(1);
  expect(await count(second.cookie)).toBe(1);
  for (const [reader, mailbox, id] of [
    [first, "personal", personalId],
    [first, unassigned, unassignedId],
    [second, unassigned, unassignedId],
    [second, extra, extraId],
  ] as const) {
    get.mockClear();
    for (const path of entryPaths(id)) {
      expect((await api(reader.cookie, path)).status).toBe(404);
      expect((await api(reader.cookie, mailboxUrl(path, mailbox))).status).toBe(
        403,
      );
    }
    const key = mailbox === "personal" ? id : `mailboxes/${mailbox}/${id}`;
    expect(get.mock.calls.map(([key]) => key)).not.toContain(key);
  }
  for (const path of entryPaths(sharedId))
    expect(
      (await api(first.cookie, mailboxUrl(path, shared))).status,
      path,
    ).toBe(200);
  expect(
    await (await api(second.cookie, `${attachment(sharedId)}/preview`)).text(),
  ).toContain("Fixture attachment");

  for (const [method, path, body] of [
    ["POST", inboxSendPath, {}],
    ["POST", `${inboxMessageApi(sharedId)}/reply`, {}],
    ["PATCH", conversationArchiveApi(sharedId), { archived: true }],
    ["DELETE", conversationApi(sharedId), undefined],
    ["DELETE", inboxMessageApi(sharedId), undefined],
    ["DELETE", trashApiPath, undefined],
  ] as const) {
    expect((await api(first.cookie, path, method, body)).status).toBe(403);
    expect(
      (await api(first.cookie, mailboxUrl(path, shared), method, body)).status,
    ).toBe(403);
  }
  firstSocket.send.mockClear();
  secondSocket.send.mockClear();
  ownerSocket.send.mockClear();
  expect(
    await (
      await api(first.cookie, inboxReadApi(sharedId), "PATCH", {
        unread: false,
      })
    ).json(),
  ).toMatchObject({ unread: false, unreadCount: 1, changed: true });
  await awaitDeliveries();
  expect(firstSocket.send).toHaveBeenCalledWith(inboxChanged);
  expect(secondSocket.send).not.toHaveBeenCalled();
  expect(ownerSocket.send).not.toHaveBeenCalled();
  expect(
    (await read(first.cookie, conversationApi(sharedId))).messages,
  ).toMatchObject([{ unread: false }]);
  expect(
    (await read(second.cookie, conversationApi(sharedId))).messages,
  ).toMatchObject([{ unread: true }]);
  expect((await read(owner, conversationApi(sharedId))).messages).toMatchObject(
    [{ unread: true }],
  );
  expect(await count(first.cookie)).toBe(1);
  expect(await count(second.cookie)).toBe(1);
  expect(await count(owner)).toBe(4);

  expect((await changeGrant(first, shared, "PUT", false)).status).toBe(200);
  await awaitDeliveries();
  firstSocket.send.mockClear();
  secondSocket.send.mockClear();
  sharedSocket.send.mockClear();
  const publish = (id: string) =>
    notifyInbox({ ...env, DB: mailDatabase(env.DB, id) });
  await publish(shared);
  // Also exercise a broadcast queued before revocation selected its recipients.
  await publishWorkspaceChange(
    env.DB,
    [firstSocket],
    inboxChanged,
    first.accountId,
    shared,
  );
  expect(firstSocket.send).not.toHaveBeenCalled();
  expect(firstSocket.close).not.toHaveBeenCalled();
  expect(sharedSocket.send).not.toHaveBeenCalled();
  expect(sharedSocket.close).toHaveBeenCalledWith(1008, "Session ended");
  expect(secondSocket.send).toHaveBeenCalledWith(inboxChanged);
  await publish(extra);
  expect(firstSocket.send).toHaveBeenCalledWith(inboxChanged);
  expect((await socketFor(first.cookie, shared)).status).toBe(403);
  expect(await subjects(first.cookie, conversationsApiPath)).toEqual([
    "Fixture Extra",
  ]);
  expect(await search(first.cookie)).toEqual(["Fixture Extra"]);
  expect(await count(first.cookie)).toBe(1);
  for (const path of entryPaths(sharedId)) {
    expect((await api(first.cookie, path)).status).toBe(404);
    expect((await api(first.cookie, mailboxUrl(path, shared))).status).toBe(
      403,
    );
  }
  expect((await changeGrant(first, extra, "DELETE")).status).toBe(204);
  expect(await read(first.cookie, readableMailboxesPath)).toEqual({
    mailboxes: [],
  });
  expect((await api(first.cookie, inboxApiPath)).status).toBe(403);
  expect(await subjects(owner, allMailApiPath)).toEqual([
    "Fixture Shared",
    "Fixture Extra",
    "Fixture Unassigned",
    "Fixture Personal",
  ]);
  expect((await api(owner, inboxOriginalApi(personalId))).status).toBe(200);
  expect(
    (
      await api(owner, conversationArchiveApi(sharedId), "PATCH", {
        archived: true,
      })
    ).status,
  ).toBe(204);
  expect((await api(owner, inboxMessageApi(sharedId), "DELETE")).status).toBe(
    204,
  );
  expect(
    (await api(second.cookie, `${attachment(sharedId)}?trash=1`)).status,
  ).toBe(404);
  await awaitDeliveries();
}, 20_000);
