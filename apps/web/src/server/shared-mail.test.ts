import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type {
  EmailMessage,
  EmailMessageBuilder,
  R2ObjectBody,
  SendEmail,
} from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import {
  allMailApiPath,
  archiveApiPath,
  conversationApi,
  conversationArchiveApi,
  conversationsApiPath,
  inboxApiPath,
  inboxInvitationApi,
  inboxChanged,
  inboxMessageApi,
  inboxOriginalApi,
  inboxReadApi,
  inboxReplyApi,
  inboxSendPath,
  inboxSendersPath,
  inboxUnreadPath,
  mailMessageLink,
  noiseApiPath,
  readableMailboxesPath,
  replyCompletionHeader,
  sentApiPath,
  sentMailboxHeader,
  sentMessageHeader,
  senderRuleApiPath,
  trashApiPath,
} from "../inbox-contract.ts";
import { emailChangePath } from "../account-contract.ts";
import { defaultCalendarId } from "../calendar-contract.ts";
import {
  mailboxAssignmentsApiPath,
  mailboxSendingApiPath,
  mailboxesApiPath,
  mailSettingsApiPath,
  mailboxUrl,
} from "../mail-settings-contract.ts";
import {
  contactsReadScope,
  mailReadScope,
  mailSendScope,
  mailTriageScope,
} from "../mcp-access-contract.ts";
import { searchApi } from "../search-contract.ts";
import {
  mailPeopleApiPath,
  mailProfileApiPath,
  peopleApiPath,
  type Person,
} from "../people-contract.ts";
import {
  mailboxAccessChanged,
  workspaceEventsPath,
} from "../workspace-change-contract.ts";
import { notifyInbox } from "./mail-delivery.ts";
import {
  indexMail,
  readThread,
  setInboxUnread,
  setInboxUnreadStatus,
  setSenderRule,
} from "./mail-index.ts";
import { mailDatabase } from "./mailbox.ts";
import { setupMcp } from "./mcp-test-fixture.ts";
import {
  isActiveSocketSession,
  publishWorkspaceChange,
  socketSession,
  workspaceSocketName,
} from "./workspace-events.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const signInReader = async (
  fixture: Awaited<ReturnType<typeof setupWorker>>,
  owner: string,
  email: string,
) => {
  const { call, signIn, cookies } = fixture;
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

it("keeps the owner's managed addresses and Mail aliases selectable as a profile", async () => {
  using sqlite = new Database(":memory:");
  const address = "mail@example.test";
  const alias = "personal-alias@example.test";
  const { call, request, cookies, signIn, db, origin } = await setupWorker(
    sqlite,
    {
      receivingAddresses: [address],
    },
  );
  const owner = cookies(await signIn(password));
  const { people } = await (
    await call(mailPeopleApiPath, undefined, owner)
  ).json();
  const profile = people[0] as Person;
  expect(profile).toMatchObject({ self: true, managedAddresses: [address] });
  const edited = await request(mailProfileApiPath(profile.id), {
    method: "PUT",
    headers: {
      cookie: owner,
      origin,
      "x-effect-auth-csrf": "1",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      revision: profile.revision,
      name: "Mail owner",
      addresses: [alias],
    }),
  });
  expect(edited.status).toBe(200);
  for (const [timestamp, to, subject] of [
    [3, address.toUpperCase(), "Managed"],
    [2, alias, "Alias"],
    [1, `other-${alias}`, "Prefix only"],
  ] as const) {
    await indexMail(db, {
      id: `0-0000000000001-${crypto.randomUUID()}.eml`,
      folder: "inbox",
      from: "sender@example.test",
      to,
      subject,
      timestamp,
      messageIds: [],
    });
  }
  const params = new URLSearchParams({
    filters: JSON.stringify({
      status: "all",
      people: [profile.id],
      companies: [],
    }),
  });
  const response = await call(`${allMailApiPath}?${params}`, undefined, owner);
  expect(response.status).toBe(200);
  const { messages } = await response.json();
  expect(messages.map(({ subject }: { subject: string }) => subject)).toEqual([
    "Managed",
    "Alias",
  ]);
  for (const row of messages)
    expect(row.profiles).toContainEqual(
      expect.objectContaining({
        person: expect.objectContaining({ id: profile.id, name: "Mail owner" }),
      }),
    );
  expect(await (await call(peopleApiPath, undefined, owner)).json()).toEqual({
    people: [],
  });
});

it("reads only currently assigned mail through MCP with each reader's Inbox and unread state", async () => {
  using sqlite = new Database(":memory:");
  const originals = new Map<string, string>();
  const get = vi.fn(async (key: string) => {
    const raw = originals.get(key);
    return raw === undefined
      ? null
      : {
          size: raw.length,
          body: new Response(raw).body,
          arrayBuffer: () => new Response(raw).arrayBuffer(),
        };
  });
  const fixture = await setupMcp(sqlite, {
    APP_ORIGIN: "http://localhost:1337",
    INBOX_MESSAGES: { get } as unknown as WorkerEnv["INBOX_MESSAGES"],
  });
  const { call, connect, env, names, origin, request, session, useTool } =
    fixture;
  const first = await signInReader(fixture, session, "mcp-first@example.test");
  const second = await signInReader(
    fixture,
    session,
    "mcp-second@example.test",
  );
  const makeMailbox = async (name: string) => {
    const response = await call(
      mailboxesApiPath,
      { name, domain: "dpeek.com" },
      session,
    );
    expect(response.status).toBe(201);
    return String((await response.json()).id);
  };
  const shared = await makeMailbox("mcp-shared");
  const extra = await makeMailbox("mcp-extra");
  const unassigned = await makeMailbox("mcp-unassigned");
  const api = (cookie: string, path: string, method: string, body: object) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const changeGrant = async (
    reader: typeof first,
    mailboxId: string,
    method = "POST",
  ) => {
    const response = await api(
      session,
      mailboxAssignmentsApiPath(reader.accountId),
      method,
      {
        mailboxId,
        ...(method === "POST"
          ? { canRead: true, canManage: false, canSendAs: false }
          : {}),
      },
    );
    expect(response.status).toBe(method === "POST" ? 200 : 204);
  };
  const seed = async (
    mailbox: string,
    name: string,
    timestamp: number,
    messageIds: string[] = [],
    folder: "inbox" | "sent" = "inbox",
    initialArchived = false,
  ) => {
    const id = `0-0000000000001-${crypto.randomUUID()}${folder === "inbox" ? ".eml" : ""}`;
    const subject = `MCP fixture ${name}`;
    const bodyText = `The harbour proposal for ${name}.`;
    const from = "sender@example.test";
    const to = "inbox@example.test";
    const prefix = mailbox === "personal" ? "" : `mailboxes/${mailbox}/`;
    originals.set(
      prefix + id,
      `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\n${bodyText}`,
    );
    await indexMail(mailDatabase(env.DB, mailbox), {
      id,
      folder,
      from,
      to,
      subject,
      bodyText,
      timestamp,
      messageIds,
      initialArchived,
      unread: false,
    });
    return id;
  };
  const references = ["<shared-mcp-thread@example.test>"];
  const incoming = await seed(shared, "shared", 10, references);
  const reply = await seed(shared, "reply", 20, references, "sent");
  const extraId = await seed(extra, "extra", 30);
  const archived = await seed(extra, "archived", 40, [], "inbox", true);
  const hidden = await seed(unassigned, "unassigned", 50, references);
  const personal = await seed("personal", "personal", 60, references);
  const missing = `0-0000000000001-${crypto.randomUUID()}.eml`;
  sqlite
    .query("INSERT INTO mailbox_grants VALUES (?, 'personal', 1, 0, 0)")
    .run(first.accountId);
  await changeGrant(second, shared);
  const ownerToken = (await connect([mailReadScope])).access_token;
  const secondToken = (await connect([mailReadScope], second.cookie))
    .access_token;
  const firstToken = (
    await connect(
      [mailReadScope, contactsReadScope, mailSendScope, mailTriageScope],
      first.cookie,
    )
  ).access_token;
  const withoutMail = (await connect(undefined, first.cookie)).access_token;
  const mailTools = ["get_mail_message", "get_mail_thread", "search_mail"];
  for (const token of [ownerToken, firstToken, secondToken])
    expect(await names(token)).toEqual(mailTools);
  for (const name of mailTools)
    expect(await names(withoutMail)).not.toContain(name);
  expect((await useTool(withoutMail, "search_mail")).error).toBeDefined();

  const tool = async (token: string, name: string, args: object) => {
    const { result, error } = await useTool(token, name, args);
    expect(error).toBeUndefined();
    expect(result?.isError, JSON.stringify(result?.content)).toBeFalsy();
    return result?.structuredContent;
  };
  const search = (token: string, filters: object = {}) =>
    tool(token, "search_mail", filters) as Promise<{
      conversations: { matchingMessageId: string; unreadCount: number }[];
      nextCursor: string | null;
      indexCoverage: string;
    }>;
  const matches = async (token: string, filters?: object) =>
    (await search(token, filters)).conversations.map(
      ({ matchingMessageId }) => matchingMessageId,
    );
  const thread = (token: string, messageId: string, page: object = {}) =>
    tool(token, "get_mail_thread", { messageId, ...page }) as Promise<{
      messages: { id: string; unread: boolean }[];
      nextCursor: string | null;
    }>;
  const failure = async (
    name: string,
    args: object,
    message = "Mail message not found.",
  ) => {
    const { result, error } = await useTool(firstToken, name, args);
    expect(error).toBeUndefined();
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: message }],
    });
  };
  const emptySearch = {
    conversations: [],
    nextCursor: null,
    indexCoverage: "complete",
  };
  expect(await search(firstToken)).toEqual(emptySearch);

  for (const name of ["get_mail_message", "get_mail_thread"])
    await failure(name, { messageId: incoming });

  await changeGrant(first, shared);
  await changeGrant(first, extra);
  expect(await matches(firstToken, { subject: "extra MCP" })).toEqual([
    extraId,
  ]);
  const filter = { subject: "fixture MCP", body: "HARBOUR proposal", limit: 1 };
  const firstPage = await search(firstToken, filter);
  expect(firstPage).toMatchObject({
    conversations: [
      {
        matchingMessageId: archived,
        excerpt: expect.stringContaining("harbour proposal"),
      },
    ],
    nextCursor: expect.any(String),
    indexCoverage: "incomplete",
  });
  const secondPage = await search(firstToken, {
    ...filter,
    cursor: firstPage.nextCursor,
  });
  expect(secondPage.conversations).toMatchObject([
    { matchingMessageId: extraId },
  ]);
  expect(
    await search(firstToken, { ...filter, cursor: secondPage.nextCursor }),
  ).toMatchObject({
    conversations: [{ matchingMessageId: reply, unreadCount: 1 }],
    nextCursor: null,
  });
  expect(await matches(secondToken, filter)).toEqual([reply]);
  expect(await matches(firstToken, { view: "inbox" })).toEqual([
    extraId,
    reply,
  ]);
  expect(await matches(firstToken, { view: "archive" })).toEqual([archived]);
  expect(await matches(firstToken, { view: "sent" })).toEqual([reply]);
  expect(await matches(ownerToken, { view: "inbox" })).toEqual([]);
  expect(await matches(ownerToken, { view: "noise" })).not.toContain(hidden);
  await failure(
    "search_mail",
    { view: "noise" },
    "The Noise view is owner-only.",
  );
  for (const field of ["personIds", "companyIds"])
    await failure(
      "search_mail",
      { [field]: [crypto.randomUUID()] },
      "Filtering by contact ID is owner-only.",
    );
  for (const name of ["get_mail_message", "get_mail_thread"])
    for (const messageId of [hidden, personal, missing])
      await failure(name, { messageId });
  expect(get).not.toHaveBeenCalled();
  expect(
    await tool(firstToken, "get_mail_message", { messageId: incoming }),
  ).toMatchObject({
    message: {
      id: incoming,
      unread: true,
      text: "The harbour proposal for shared.\n",
      url: new URL(mailMessageLink(incoming), origin).href,
    },
  });
  const threadPage = await thread(firstToken, reply, { limit: 1 });
  expect(threadPage).toMatchObject({
    messages: [{ id: incoming, unread: true }],
    latestIncomingId: incoming,
    nextCursor: expect.any(String),
  });
  expect(
    await thread(firstToken, reply, { cursor: threadPage.nextCursor }),
  ).toMatchObject({
    messages: [{ id: reply, unread: false }],
    nextCursor: null,
  });
  expect(sqlite.query("SELECT * FROM mail_reader_status").all()).toEqual([]);
  expect(
    (
      await api(first.cookie, inboxReadApi(incoming), "PATCH", {
        unread: false,
      })
    ).status,
  ).toBe(200);
  expect(
    await search(firstToken, { view: "inbox", status: "read" }),
  ).toMatchObject({
    conversations: [{ matchingMessageId: reply, unreadCount: 0 }],
  });
  expect(
    await matches(firstToken, { view: "inbox", status: "unread" }),
  ).toEqual([extraId]);
  expect(
    await search(secondToken, { view: "inbox", status: "unread" }),
  ).toMatchObject({
    conversations: [{ matchingMessageId: reply, unreadCount: 1 }],
  });
  expect((await thread(firstToken, incoming)).messages[0]?.unread).toBe(false);
  expect((await thread(secondToken, incoming)).messages[0]?.unread).toBe(true);
  expect(
    await tool(firstToken, "get_mail_message", { messageId: incoming }),
  ).toMatchObject({
    message: { unread: false },
  });
  expect(
    await tool(ownerToken, "get_mail_message", { messageId: personal }),
  ).toMatchObject({
    message: { id: personal, unread: false },
  });

  get.mockClear();
  await changeGrant(first, shared, "DELETE");
  expect(await matches(firstToken)).toEqual([archived, extraId]);
  expect(await matches(secondToken)).toEqual([reply]);
  for (const name of ["get_mail_message", "get_mail_thread"])
    await failure(name, { messageId: incoming });
  expect(get).not.toHaveBeenCalled();
  await changeGrant(first, extra, "DELETE");
  expect(await search(firstToken)).toEqual(emptySearch);

  // A reader can mark the received messages through the anchor read in
  // their own mailbox state. Leave a newer reply and other views unread.
  await changeGrant(first, shared);
  const anchor = await seed(shared, "read through", 70, references);
  const newer = await seed(shared, "new reply", 80, references);
  const store = mailDatabase(env.DB, shared);
  for (const id of [incoming, anchor, newer])
    await setInboxUnread(store, id, true);
  expect(
    (
      await api(
        first.cookie,
        mailboxUrl(inboxReadApi(incoming), shared),
        "PATCH",
        {
          unread: true,
        },
      )
    ).status,
  ).toBe(200);
  const markRead = (cookie: string) =>
    api(cookie, mailboxUrl(inboxReadApi(anchor), shared), "PATCH", {
      unread: false,
      conversation: true,
    });
  expect(await (await markRead(first.cookie)).json()).toMatchObject({
    latestIncomingId: newer,
    unreadIncomingIds: [newer],
    changed: true,
  });
  expect((await thread(firstToken, anchor)).messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: incoming, unread: false }),
      expect.objectContaining({ id: anchor, unread: false }),
      expect.objectContaining({ id: newer, unread: true }),
    ]),
  );
  expect((await thread(secondToken, anchor)).messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: incoming, unread: true }),
      expect.objectContaining({ id: anchor, unread: true }),
    ]),
  );
  expect((await readThread(store, anchor)).messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: incoming, unread: true }),
    ]),
  );
  expect(
    await setInboxUnreadStatus(store, anchor, false, undefined, true),
  ).toMatchObject({
    latestIncomingId: newer,
    unreadIncomingIds: [newer],
    changed: true,
  });
}, 20_000);

it("scopes shared mail, archive, unread state, and existing connections to each reader's current grant", async () => {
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
  const send = vi.fn();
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
  const fixture = await setupMcp(sqlite, {
    APP_ORIGIN: "http://localhost:1337",
    INBOX_SEND: { send } as unknown as SendEmail,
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
  const {
    call,
    connect,
    request,
    session: owner,
    env,
    origin,
    awaitDeliveries,
    names,
    useTool,
  } = fixture;
  expect(owner).toBeTruthy();
  const first = await signInReader(fixture, owner, "reader-one@example.test");
  const second = await signInReader(fixture, owner, "reader-two@example.test");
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
  for (const mailbox of [shared, extra, unassigned])
    sqlite
      .query("INSERT INTO mailbox_grants VALUES ('owner', ?, 1, 0, 1)")
      .run(mailbox);

  const meeting = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:reader-meeting",
    "ORGANIZER:mailto:sender@example.test",
    "DTSTAMP:20310101T000000Z",
    "DTSTART;VALUE=DATE:20310110",
    "SUMMARY:Team offsite",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const icsPart = (name: string, lines: string[]) => [
    "--test",
    `Content-Type: application/octet-stream; name="${name}.ics"`,
    `Content-Disposition: attachment; filename="${name}.ics"`,
    "",
    ...lines,
  ];
  const seed = async (
    mailbox: string,
    subject: string,
    timestamp: number,
    kind:
      "request" | "update" | "inline-cancel" | "attached-cancel" = "request",
    calendarPart?: string[],
  ) => {
    const id = `0-0000000000001-${crypto.randomUUID()}.eml`;
    const prefix = mailbox === "personal" ? "" : `mailboxes/${mailbox}/`;
    const cancellation = meeting.flatMap((line) => {
      if (/^(DTSTART|DTEND|SUMMARY)[;:]/u.test(line)) return [];
      if (line === "END:VEVENT")
        return ["SEQUENCE:2", "STATUS:CANCELLED", line];
      return [line.replace("METHOD:REQUEST", "METHOD:CANCEL")];
    });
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
        ...(calendarPart ??
          (kind === "update"
            ? [
                "--test",
                "Content-Type: text/calendar; method=REQUEST",
                "",
                ...meeting.map((line) =>
                  line === "DTSTAMP:20310101T000000Z"
                    ? "SEQUENCE:1\r\nDTSTAMP:20310102T000000Z"
                    : line.replace("20310110", "20310111"),
                ),
              ]
            : kind === "inline-cancel"
              ? [
                  "--test",
                  "Content-Type: text/calendar; method=CANCEL",
                  "",
                  ...cancellation,
                ]
              : kind === "attached-cancel"
                ? icsPart("cancellation", cancellation)
                : [
                    "--test",
                    'Content-Type: text/plain; name="fixture.txt"',
                    'Content-Disposition: attachment; filename="fixture.txt"',
                    "",
                    "Fixture attachment",
                  ])),
        ...(mailbox === shared && kind === "request" && !calendarPart
          ? [
              ...icsPart("invite", meeting),
              ...icsPart(
                "detached",
                meeting.map((line) =>
                  line === "END:VEVENT"
                    ? "RECURRENCE-ID;VALUE=DATE:20310110\r\nEND:VEVENT"
                    : line,
                ),
              ),
              ...icsPart("bad", ["BEGIN:VCALENDAR", "METHOD:REQUEST"]),
              ...icsPart("large", [...meeting, " ".repeat(65_536)]),
              ...icsPart(
                "attendee-removal",
                cancellation.map((line) =>
                  line === "STATUS:CANCELLED"
                    ? "ATTENDEE:mailto:reader-one@example.test"
                    : line,
                ),
              ),
            ]
          : []),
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
      messageIds: [`<${id}@example.test>`],
      unread: kind === "request",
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
  const unread = (cookie: string, mailbox: string | null = null) =>
    read(cookie, mailboxUrl(inboxUnreadPath, mailbox));
  const count = async (cookie: string, mailbox: string | null = null) =>
    (await unread(cookie, mailbox)).unreadCount;
  const changeGrant = (
    reader: typeof first,
    mailboxId: string,
    method: "POST" | "PUT" | "DELETE" = "POST",
    canRead = true,
    canManage = true,
  ) =>
    api(
      owner,
      mailboxAssignmentsApiPath(reader.accountId),
      method,
      method === "DELETE"
        ? { mailboxId }
        : { mailboxId, canRead, canManage, canSendAs: false },
    );
  const archive = (
    cookie: string,
    id: string,
    archived: boolean,
    mailboxId: string | null = null,
  ) =>
    api(cookie, mailboxUrl(conversationArchiveApi(id), mailboxId), "PATCH", {
      archived,
    });
  const createContact = async (
    cookie: string,
    name: string,
    address: string,
  ) => {
    const response = await call(
      peopleApiPath,
      { name, addresses: [address] },
      cookie,
    );
    expect(response.status).toBe(201);
    return (await response.json()) as Person;
  };
  const firstContact = await createContact(
    first.cookie,
    "First sender",
    "SENDER@example.test",
  );
  const secondContact = await createContact(
    second.cookie,
    "Second sender",
    "sender@example.test",
  );
  const filtered = (
    ids: string[],
    status = "all",
    path = conversationsApiPath,
  ) =>
    `${path}?` +
    new URLSearchParams({
      filters: JSON.stringify({ people: ids, companies: [], status }),
    });

  expect(await read(first.cookie, readableMailboxesPath)).toEqual({
    mailboxes: [],
    senders: [],
    senderIdentities: [],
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
  expect((await changeGrant(second, shared, "POST", true, false)).status).toBe(
    200,
  );
  expect((await changeGrant(first, extra, "POST", true, false)).status).toBe(
    200,
  );
  await awaitDeliveries();
  expect(firstSocket.send.mock.calls.flat()).toEqual([
    mailboxAccessChanged,
    mailboxAccessChanged,
  ]);
  expect(secondSocket.send).toHaveBeenCalledWith(mailboxAccessChanged);

  // A stray Personal grant must never open the migrated history.
  sqlite
    .query(`INSERT INTO mailbox_grants VALUES (?, 'personal', 1, 0, 1)`)
    .run(first.accountId);
  expect((await socketFor(first.cookie, "personal")).status).toBe(403);
  expect((await socketFor(first.cookie, shared)).status).toBe(204);
  const sharedSocket = lastSocket(shared);
  expect(
    (await read(first.cookie, readableMailboxesPath)).mailboxes
      .map(({ id }: { id: string }) => id)
      .sort(),
  ).toEqual([shared, extra].sort());
  expect(await read(first.cookie, readableMailboxesPath)).toMatchObject({
    manageableMailboxIds: [shared],
  });
  expect(await read(second.cookie, readableMailboxesPath)).not.toHaveProperty(
    "manageableMailboxIds",
  );
  expect(await subjects(first.cookie, conversationsApiPath)).toEqual([
    "Fixture Shared",
    "Fixture Extra",
  ]);
  expect(await subjects(second.cookie, conversationsApiPath)).toEqual([
    "Fixture Shared",
  ]);
  expect(await read(first.cookie, mailPeopleApiPath)).toEqual({
    people: [firstContact],
  });
  expect(await subjects(first.cookie, filtered([firstContact.id]))).toEqual([
    "Fixture Shared",
    "Fixture Extra",
  ]);
  expect(await subjects(second.cookie, filtered([secondContact.id]))).toEqual([
    "Fixture Shared",
  ]);
  expect(await subjects(second.cookie, filtered([firstContact.id]))).toEqual(
    [],
  );
  expect(
    await subjects(first.cookie, filtered([firstContact.id, secondContact.id])),
  ).toEqual([]);
  expect(
    await subjects(owner, filtered([firstContact.id], "all", allMailApiPath)),
  ).toEqual([]);
  expect(
    await subjects(first.cookie, mailboxUrl(conversationsApiPath, extra)),
  ).toEqual(["Fixture Extra"]);
  expect(await search(first.cookie)).toEqual([
    "Fixture Shared",
    "Fixture Extra",
  ]);
  expect(await search(second.cookie)).toEqual(["Fixture Shared"]);
  expect(await unread(first.cookie)).toMatchObject({ unreadCount: 2 });
  expect(await unread(first.cookie)).not.toHaveProperty("unreadByPriority");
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

  const invitePath = inboxInvitationApi(sharedId, 1);
  const add = (
    cookie: string,
    path = invitePath,
    calendarId = defaultCalendarId,
  ) => api(cookie, mailboxUrl(path, shared), "POST", { calendarId });
  for (const reader of [first, second]) {
    expect(await read(reader.cookie, inboxMessageApi(sharedId))).toMatchObject({
      invitations: [
        { part: 1, title: "Team offsite", status: { state: "available" } },
      ],
      invitationCalendars: [{ id: defaultCalendarId, name: "Personal" }],
    });
  }
  expect(sqlite.query("SELECT id FROM calendars").all()).toEqual([]);
  expect(sqlite.query("SELECT id FROM calendar_events").all()).toEqual([]);
  expect(
    sqlite.query("SELECT event_id FROM calendar_invitations").all(),
  ).toEqual([]);
  for (const part of [0, 2, 3, 4, 5]) {
    expect(
      (await add(first.cookie, inboxInvitationApi(sharedId, part))).status,
    ).toBe(404);
    expect(
      (
        await api(
          first.cookie,
          `${inboxMessageApi(sharedId)}/attachments/${part}`,
        )
      ).status,
    ).toBe(200);
  }
  const ownerCalendar = crypto.randomUUID();
  expect(
    (
      await call(
        `/api/calendar/calendars/${ownerCalendar}`,
        { name: "Owner only" },
        owner,
      )
    ).status,
  ).toBe(200);
  expect((await add(first.cookie, invitePath, ownerCalendar)).status).toBe(404);
  const saved = [];
  for (const reader of [first, second]) {
    const response = await add(reader.cookie);
    expect(response.status).toBe(200);
    const status = await response.json();
    expect(status).toMatchObject({ state: "saved" });
    expect(await read(reader.cookie, inboxMessageApi(sharedId))).toMatchObject({
      invitations: [{ status }],
    });
    expect(
      sqlite
        .query(
          "SELECT account_id, calendar_id FROM calendar_events WHERE id = ?",
        )
        .get(status.eventId),
    ).toEqual({ account_id: reader.accountId, calendar_id: defaultCalendarId });
    saved.push(status.eventId);
  }
  expect(new Set(saved).size).toBe(2);
  expect(send).not.toHaveBeenCalled();

  for (const [method, path, body] of [
    ["POST", `${inboxMessageApi(sharedId)}/reply`, {}],
    [
      "PATCH",
      senderRuleApiPath,
      { address: "sender@example.test", priority: "signal" },
    ],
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
  expect(
    await subjects(first.cookie, filtered([firstContact.id], "read")),
  ).toEqual(["Fixture Shared"]);
  expect(
    await subjects(second.cookie, filtered([secondContact.id], "read")),
  ).toEqual([]);
  await setSenderRule(mailDatabase(env.DB, shared), {
    address: "sender@example.test",
    priority: "signal",
  });
  expect(await unread(owner)).toMatchObject({
    unreadCount: 4,
    unreadByPriority: { signal: 1, noise: 3 },
  });
  expect(await unread(owner, shared)).toMatchObject({
    unreadCount: 1,
    unreadByPriority: { signal: 1, noise: 0 },
  });
  expect(await unread(owner, extra)).toMatchObject({
    unreadCount: 1,
    unreadByPriority: { signal: 0, noise: 1 },
  });
  expect(await count(first.cookie, shared)).toBe(0);
  expect(await count(second.cookie, shared)).toBe(1);
  await setSenderRule(mailDatabase(env.DB, shared), {
    address: "sender@example.test",
    priority: "automatic",
  });

  expect((await archive(second.cookie, sharedId, true)).status).toBe(403);
  expect((await archive(first.cookie, extraId, true)).status).toBe(403);
  expect((await archive(first.cookie, extraId, true, shared)).status).toBe(404);
  expect((await archive(first.cookie, personalId, true)).status).toBe(404);
  expect(
    (await archive(first.cookie, personalId, true, "personal")).status,
  ).toBe(403);
  expect(
    (
      await api(first.cookie, conversationArchiveApi(extraId), "PATCH", {
        archived: true,
        mailboxId: shared,
      })
    ).status,
  ).toBe(400);
  expect((await archive(owner, personalId, true)).status).toBe(204);
  expect((await archive(owner, personalId, false)).status).toBe(204);
  await awaitDeliveries();

  const mailScopes = [mailReadScope, mailTriageScope];
  const manager = (await connect([...mailScopes, mailSendScope], first.cookie))
    .access_token;
  const reader = (await connect(mailScopes, second.cookie)).access_token;
  const readGrant = (await connect([mailReadScope], first.cookie)).access_token;
  const ownerGrant = (await connect(mailScopes)).access_token;
  const readTools = ["get_mail_message", "get_mail_thread", "search_mail"];
  const archiveTool = "set_mail_archived";
  expect(await names(manager)).toEqual([...readTools, archiveTool]);
  expect(await names(reader)).toEqual(readTools);
  expect(await names(readGrant)).toEqual(readTools);
  expect(await names(ownerGrant)).toEqual([
    ...readTools,
    archiveTool,
    "set_mail_read",
  ]);
  const mcpArchive = (
    token: string,
    latestIncomingId: string,
    archived: boolean,
  ) => useTool(token, archiveTool, { latestIncomingId, archived });
  for (const token of [reader, readGrant])
    expect((await mcpArchive(token, sharedId, true)).error).toBeDefined();
  const archiveFailure = async (id: string, message: string) => {
    const response = await mcpArchive(manager, id, true);
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: message }],
    });
  };
  const forbidden = "Mail archive access is not allowed.";
  const notFound = "Mail message not found.";
  await archiveFailure(extraId, forbidden);
  for (const id of [
    unassignedId,
    personalId,
    `0-0000000000001-${crypto.randomUUID()}.eml`,
  ])
    await archiveFailure(id, notFound);

  const sharedDb = mailDatabase(env.DB, shared);
  const latest = (
    await useTool(manager, "get_mail_thread", { messageId: sharedId })
  ).result?.structuredContent as { latestIncomingId: string };
  expect(latest.latestIncomingId).toBe(sharedId);
  const readers = [
    { cookie: first.cookie, socket: firstSocket, unread: false },
    { cookie: second.cookie, socket: secondSocket, unread: true },
    { cookie: owner, socket: ownerSocket, unread: true },
  ];
  for (const setArchived of [
    async (archived: boolean) => {
      expect(
        (
          await archive(
            first.cookie,
            sharedId,
            archived,
            archived ? null : shared,
          )
        ).status,
      ).toBe(204);
      expect((await archive(first.cookie, sharedId, archived)).status).toBe(
        204,
      );
    },
    async (archived: boolean) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await mcpArchive(
          manager,
          latest.latestIncomingId,
          archived,
        );
        expect(response.error).toBeUndefined();
        expect(response.result?.structuredContent).toEqual({
          latestIncomingId: sharedId,
          archived,
          url: new URL(mailMessageLink(sharedId), origin).href,
        });
      }
    },
  ]) {
    for (const archived of [true, false]) {
      for (const { socket } of readers) socket.send.mockClear();
      await setArchived(archived);
      await awaitDeliveries();
      for (const { cookie, socket, unread } of readers) {
        expect(socket.send.mock.calls).toEqual([[inboxChanged]]);
        expect(await read(cookie, conversationApi(sharedId))).toMatchObject({
          archived,
          messages: [{ id: sharedId, mailboxId: shared, unread }],
        });
        expect(
          await subjects(cookie, mailboxUrl(archiveApiPath, shared)),
        ).toEqual(archived ? ["Fixture Shared"] : []);
        expect(
          await subjects(
            cookie,
            mailboxUrl(
              cookie === owner ? noiseApiPath : conversationsApiPath,
              shared,
            ),
          ),
        ).toEqual(archived ? [] : ["Fixture Shared"]);
      }
      expect(
        await subjects(first.cookie, mailboxUrl(conversationsApiPath, extra)),
      ).toEqual(["Fixture Extra"]);
    }
  }

  for (const { socket } of readers) socket.send.mockClear();
  await indexMail(mailDatabase(env.DB, extra), {
    id: sharedId,
    folder: "inbox",
    from: "sender@example.test",
    to: "inbox@example.test",
    timestamp: 7,
    subject: "Duplicate ID",
    messageIds: [],
  });
  try {
    await archiveFailure(
      sharedId,
      "Ambiguous mail message ID. It matches more than one readable mailbox.",
    );
    expect(
      (await read(owner, mailboxUrl(conversationApi(sharedId), shared)))
        .archived,
    ).toBe(false);
    expect(
      (await read(owner, mailboxUrl(conversationApi(sharedId), extra)))
        .archived,
    ).toBe(false);
  } finally {
    sqlite
      .query("DELETE FROM mail_index_messages WHERE mailbox_id = ? AND id = ?")
      .run(extra, sharedId);
  }

  const runBatch = env.DB.batch.bind(env.DB);
  const setManager = sqlite.query(
    "UPDATE mailbox_grants SET can_manage = ? WHERE account_id = ? AND mailbox_id = ?",
  );
  const revokeDuringArchive = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(
      async (statements: Parameters<typeof runBatch>[0]) => {
        setManager.run(0, first.accountId, shared);
        return runBatch(statements);
      },
    );
  try {
    expect((await archive(first.cookie, sharedId, true)).status).toBe(403);
    expect(revokeDuringArchive).toHaveBeenCalledOnce();
    expect((await archive(first.cookie, sharedId, false)).status).toBe(403);
  } finally {
    revokeDuringArchive.mockRestore();
    setManager.run(1, first.accountId, shared);
  }

  for (const permission of ["can_read", "can_manage"]) {
    const setPermission = sqlite.query(
      `UPDATE mailbox_grants SET ${permission} = ? WHERE account_id = ? AND mailbox_id = ?`,
    );
    const revokeDuringMcpArchive = vi
      .spyOn(env.DB, "batch")
      .mockImplementationOnce(
        async (statements: Parameters<typeof runBatch>[0]) => {
          setPermission.run(0, first.accountId, shared);
          return runBatch(statements);
        },
      );
    try {
      await archiveFailure(sharedId, forbidden);
      expect(revokeDuringMcpArchive).toHaveBeenCalledOnce();
      expect(await names(manager)).toEqual(readTools);
      expect((await mcpArchive(manager, sharedId, true)).error).toBeDefined();
      expect(await read(owner, conversationApi(sharedId))).toMatchObject({
        archived: false,
      });
    } finally {
      revokeDuringMcpArchive.mockRestore();
      setPermission.run(1, first.accountId, shared);
    }
  }

  const replyId = `0-0000000000002-${crypto.randomUUID()}.eml`;
  const replyDuringArchive = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(
      async (statements: Parameters<typeof runBatch>[0]) => {
        await indexMail(
          sharedDb,
          {
            id: replyId,
            folder: "inbox",
            from: "sender@example.test",
            to: "inbox@example.test",
            subject: "Re: Fixture Shared",
            timestamp: 5,
            messageIds: [`<${sharedId}@example.test>`],
          },
          { reopensArchive: true },
        );
        return runBatch(statements);
      },
    );
  try {
    expect((await archive(first.cookie, sharedId, true)).status).toBe(409);
    expect(await read(first.cookie, conversationApi(sharedId))).toMatchObject({
      archived: false,
      messages: [{ id: sharedId }, { id: replyId }],
    });
    await archiveFailure(
      sharedId,
      "Mail triage conflict. Review the newest incoming message before retrying.",
    );
    await awaitDeliveries();
    for (const { socket } of readers)
      expect(socket.send).not.toHaveBeenCalled();
  } finally {
    replyDuringArchive.mockRestore();
    sqlite
      .query("DELETE FROM mail_index_messages WHERE mailbox_id = ? AND id = ?")
      .run(shared, replyId);
  }

  const updateId = await seed(shared, "Fixture Reschedule", 5, "update");
  const updateMessage = mailboxUrl(inboxMessageApi(updateId), shared);
  const updatePath = mailboxUrl(inboxInvitationApi(updateId, 0), shared);
  const compare = async (cookie: string) => {
    const { invitations } = await read(cookie, updateMessage);
    expect(invitations).toMatchObject([{ part: 0, start: "2031-01-11" }]);
    return invitations[0].status;
  };
  const firstReview = await compare(first.cookie);
  const secondReview = await compare(second.cookie);
  for (const [review, eventId] of [
    [firstReview, saved[0]],
    [secondReview, saved[1]],
  ])
    expect(review).toMatchObject({
      state: "update",
      eventId,
      orderingUnknown: false,
      current: { start: "2031-01-10" },
    });
  expect(
    sqlite.query("SELECT sequence FROM calendar_invitations").all(),
  ).toEqual([{ sequence: 0 }, { sequence: 0 }]);
  const apply = (cookie: string, revision: string) =>
    api(cookie, updatePath, "POST", { revision });
  const updated = await apply(second.cookie, secondReview.revision);
  expect(updated.status).toBe(200);
  expect(await updated.json()).toEqual({ state: "saved", eventId: saved[1] });
  expect(await compare(first.cookie)).toEqual(firstReview);
  expect(send).not.toHaveBeenCalled();

  const inlineCancelId = await seed(
    shared,
    "Inline cancellation",
    6,
    "inline-cancel",
  );
  const attachedCancelId = await seed(
    shared,
    "Attached cancellation",
    7,
    "attached-cancel",
  );
  const cancelMessage = (id: string) => mailboxUrl(inboxMessageApi(id), shared);
  const cancelPost = (cookie: string, id: string, body: object) =>
    api(cookie, mailboxUrl(inboxInvitationApi(id, 0), shared), "POST", body);
  for (const id of [inlineCancelId, attachedCancelId]) {
    expect(await read(owner, cancelMessage(id))).toMatchObject({
      invitations: [
        { part: 0, kind: "cancellation", status: { state: "available" } },
      ],
    });
    for (const [reader, eventId, day] of [
      [first, saved[0], "2031-01-10"],
      [second, saved[1], "2031-01-11"],
    ] as const) {
      expect(await read(reader.cookie, cancelMessage(id))).toMatchObject({
        invitations: [
          {
            part: 0,
            kind: "cancellation",
            status: {
              state: "cancellation",
              eventId,
              calendar: "Personal",
              current: { title: "Team offsite", start: day, allDay: true },
              eligibility: "remove",
            },
          },
        ],
      });
    }
  }
  const firstRemoval = { removeRevision: firstReview.revision };
  const secondCancellation = (
    await read(second.cookie, cancelMessage(attachedCancelId))
  ).invitations[0].status;
  const secondRemoval = { removeRevision: secondCancellation.revision };
  expect(
    (
      await cancelPost(second.cookie, attachedCancelId, {
        calendarId: defaultCalendarId,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await cancelPost(second.cookie, attachedCancelId, {
        revision: secondCancellation.revision,
      })
    ).status,
  ).toBe(400);
  expect(
    (await cancelPost(second.cookie, sharedId, secondRemoval)).status,
  ).toBe(404);
  expect(
    sqlite.query("SELECT id FROM calendar_events WHERE deleted = 0").all(),
  ).toHaveLength(2);
  // A review does not authorize removal if the part read on submit differs.
  const originalKey = `mailboxes/${shared}/${attachedCancelId}`;
  const original = raw.get(originalKey)!;
  raw.set(
    originalKey,
    original.replace("STATUS:CANCELLED", "STATUS:CONFIRMED"),
  );
  try {
    expect(
      (await cancelPost(second.cookie, attachedCancelId, secondRemoval)).status,
    ).toBe(404);
  } finally {
    raw.set(originalKey, original);
  }
  const removed = await cancelPost(
    second.cookie,
    attachedCancelId,
    secondRemoval,
  );
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ state: "removed" });
  const duplicate = await cancelPost(
    second.cookie,
    inlineCancelId,
    secondRemoval,
  );
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toEqual({ state: "removed" });
  expect(await (await add(second.cookie)).json()).toEqual({ state: "removed" });
  expect(
    await read(first.cookie, cancelMessage(attachedCancelId)),
  ).toMatchObject({
    invitations: [{ status: { state: "cancellation", eligibility: "remove" } }],
  });
  expect(send).not.toHaveBeenCalled();

  const batch = env.DB.batch.bind(env.DB);
  const racedCommit = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(async (statements: Parameters<typeof batch>[0]) => {
      sqlite
        .query(
          "UPDATE mailbox_grants SET can_read = 0 WHERE account_id = ? AND mailbox_id = ?",
        )
        .run(first.accountId, shared);
      return batch(statements);
    });
  try {
    expect(
      (await cancelPost(first.cookie, inlineCancelId, firstRemoval)).status,
    ).toBe(404);
    expect(racedCommit).toHaveBeenCalledOnce();
  } finally {
    racedCommit.mockRestore();
    sqlite
      .query(
        "UPDATE mailbox_grants SET can_read = 1 WHERE account_id = ? AND mailbox_id = ?",
      )
      .run(first.accountId, shared);
  }
  expect((await changeGrant(first, shared, "PUT", false)).status).toBe(200);
  expect(await subjects(first.cookie, filtered([firstContact.id]))).toEqual([
    "Fixture Extra",
  ]);
  expect(
    (await api(first.cookie, mailboxUrl(filtered([firstContact.id]), shared)))
      .status,
  ).toBe(403);
  expect((await archive(first.cookie, sharedId, true, shared)).status).toBe(
    403,
  );
  expect((await archive(first.cookie, sharedId, true)).status).toBe(403);
  expect((await add(first.cookie)).status).toBe(403);
  expect((await apply(first.cookie, firstReview.revision)).status).toBe(403);
  expect(
    (await cancelPost(first.cookie, inlineCancelId, firstRemoval)).status,
  ).toBe(403);
  expect((await api(first.cookie, cancelMessage(inlineCancelId))).status).toBe(
    403,
  );
  expect(
    sqlite
      .query("SELECT first_day FROM calendar_events WHERE id = ?")
      .get(saved[0]),
  ).toEqual({ first_day: "2031-01-10" });
  for (const path of [
    updateMessage,
    cancelMessage(inlineCancelId),
    cancelMessage(attachedCancelId),
  ])
    expect((await api(owner, path, "DELETE")).status).toBe(204);
  expect(sqlite.query("SELECT id FROM calendar_events").all()).toHaveLength(2);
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
  expect((await archive(first.cookie, extraId, true)).status).toBe(403);
  expect(await read(first.cookie, readableMailboxesPath)).toEqual({
    mailboxes: [],
    senders: [],
    senderIdentities: [],
  });
  expect((await api(first.cookie, inboxApiPath)).status).toBe(403);
  const ownerAccount = { accountId: "owner", cookie: owner };
  expect((await socketFor(owner, shared)).status).toBe(204);
  const ownerSharedSocket = lastSocket(shared);
  expect(
    (await changeGrant(ownerAccount, shared, "PUT", true, false)).status,
  ).toBe(200);
  expect((await archive(owner, sharedId, true)).status).toBe(403);
  expect((await mcpArchive(ownerGrant, sharedId, true)).result).toMatchObject({
    isError: true,
  });
  const unreadBefore = await count(owner);
  expect((await changeGrant(ownerAccount, shared, "DELETE")).status).toBe(204);
  await awaitDeliveries();
  expect(ownerSocket.send).toHaveBeenCalledWith(mailboxAccessChanged);
  ownerSocket.send.mockClear();
  secondSocket.send.mockClear();
  await publish(shared);
  await publishWorkspaceChange(
    env.DB,
    [ownerSocket],
    inboxChanged,
    "owner",
    shared,
  );
  expect(ownerSocket.send).not.toHaveBeenCalled();
  expect(ownerSharedSocket.close).toHaveBeenCalledWith(1008, "Session ended");
  expect(secondSocket.send).toHaveBeenCalledWith(inboxChanged);
  expect((await socketFor(owner, shared)).status).toBe(403);
  expect(await count(owner)).toBeLessThan(unreadBefore);
  expect(await search(owner)).not.toContain("Fixture Shared");
  expect(await subjects(owner, conversationsApiPath)).not.toContain(
    "Fixture Shared",
  );
  expect(await subjects(owner, allMailApiPath)).not.toContain("Fixture Shared");
  for (const path of entryPaths(sharedId))
    expect((await api(owner, path)).status).toBe(404);
  expect((await add(owner)).status).toBe(403);
  expect(
    (await useTool(ownerGrant, "get_mail_thread", { messageId: sharedId }))
      .result,
  ).toMatchObject({ isError: true });
  expect(
    (
      await useTool(ownerGrant, "set_mail_read", {
        messageId: sharedId,
        read: true,
      })
    ).result,
  ).toMatchObject({ isError: true });
  expect((await api(second.cookie, inboxOriginalApi(sharedId))).status).toBe(
    200,
  );
  expect(await search(second.cookie)).toContain("Fixture Shared");
  expect((await changeGrant(ownerAccount, shared)).status).toBe(200);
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

  expect((await changeGrant(first, shared, "PUT", true, false)).status).toBe(
    200,
  );
  const series = meeting.flatMap((line) => {
    if (line === "UID:reader-meeting") return ["UID:reader-series"];
    if (line === "SUMMARY:Team offsite") return ["SUMMARY:Weekly offsite"];
    if (line === "END:VEVENT")
      return [
        "ATTENDEE:mailto:inbox@example.test",
        "RRULE:FREQ=WEEKLY",
        "EXDATE;VALUE=DATE:20310110",
        line,
      ];
    return [line];
  });
  const inline = await seed(shared, "Inline series", 9, "request", [
    "--test",
    "Content-Type: text/calendar; method=REQUEST",
    "",
    ...series,
  ]);
  const attached = await seed(
    shared,
    "Attached series",
    8,
    "request",
    icsPart("series", series),
  );
  const readSeries = (cookie: string, id: string) =>
    read(cookie, mailboxUrl(inboxMessageApi(id), shared));
  const addSeries = (
    cookie: string,
    id: string,
    calendarId = defaultCalendarId,
  ) => add(cookie, inboxInvitationApi(id, 0), calendarId);
  for (const id of [inline, attached]) {
    expect(await readSeries(first.cookie, id)).toMatchObject({
      invitations: [
        {
          part: 0,
          title: "Weekly offsite",
          recurring: true,
          allDay: true,
          start: "2031-01-17",
          end: "2031-01-18",
          status: { state: "available" },
        },
      ],
      invitationCalendars: [{ id: defaultCalendarId, name: "Personal" }],
    });
  }
  expect((await addSeries(first.cookie, inline, ownerCalendar)).status).toBe(
    404,
  );
  const revokeDuringSave = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(async (statements: Parameters<typeof batch>[0]) => {
      sqlite
        .query(
          "UPDATE mailbox_grants SET can_read = 0 WHERE account_id = ? AND mailbox_id = ?",
        )
        .run(first.accountId, shared);
      return batch(statements);
    });
  try {
    expect((await addSeries(first.cookie, inline)).status).toBe(404);
    expect(revokeDuringSave).toHaveBeenCalledOnce();
    expect(
      sqlite
        .query("SELECT event_id FROM calendar_invitations WHERE recurring = 1")
        .all(),
    ).toEqual([]);
    expect((await addSeries(first.cookie, attached)).status).toBe(403);
  } finally {
    revokeDuringSave.mockRestore();
    expect((await changeGrant(first, shared, "PUT", true, false)).status).toBe(
      200,
    );
  }
  const seriesIds = [];
  for (const [reader, id] of [
    [first, inline],
    [second, attached],
  ] as const) {
    const response = await addSeries(reader.cookie, id);
    expect(response.status).toBe(200);
    const status = await response.json();
    expect(status).toMatchObject({ state: "saved" });
    seriesIds.push(status.eventId);
    const otherPart = id === inline ? attached : inline;
    expect(await (await addSeries(reader.cookie, otherPart)).json()).toEqual(
      status,
    );
    expect(await readSeries(reader.cookie, otherPart)).toMatchObject({
      invitations: [{ status }],
    });
    expect(
      sqlite
        .query(
          "SELECT account_id, calendar_id FROM calendar_events WHERE id = ?",
        )
        .get(status.eventId),
    ).toEqual({ account_id: reader.accountId, calendar_id: defaultCalendarId });
  }
  expect(new Set(seriesIds).size).toBe(2);
  expect(send).not.toHaveBeenCalled();
  await awaitDeliveries();
}, 20_000);

it("composes from current assigned senders and files copies for the selected mailbox's readers", async () => {
  using sqlite = new Database(":memory:");
  const main = "compose-main@dpeek.com";
  const alias = "compose-alias@dpeek.com";
  const inactive = "compose-inactive@orumai.app";
  const personal = "compose-personal@dpeek.com";
  const send = vi.fn(
    async (_message: EmailMessage | EmailMessageBuilder) => ({
      messageId: crypto.randomUUID(),
    }),
  );
  let duringLimit: (() => void) | undefined;
  let withinLimit = true;
  const limit = vi.fn(async (_options: { key: string }) => {
    duringLimit?.();
    return { success: withinLimit };
  });
  const originals = new Map<string, ReturnType<typeof rawOriginal>>();
  const getOriginal = vi.fn(async (key: string) => originals.get(key) ?? null);
  const copies = new Map<
    string,
    Pick<R2ObjectBody, "key" | "customMetadata" | "json">
  >();
  const fixture = await setupWorker(sqlite, {
    APP_ORIGIN: "http://localhost:1337",
    INBOX_EMAIL_FROM: main,
    INBOX_SENDING_DOMAINS: ["dpeek.com"],
    INBOX_SEND: { send },
    INBOX_SEND_LIMIT: { limit },
    INBOX_MESSAGES: {
      list: async () => ({ objects: [], truncated: false }),
      get: getOriginal,
      head: async (key: string) => originals.get(key) ?? null,
    } as unknown as WorkerEnv["INBOX_MESSAGES"],
    SENT_MESSAGES: {
      put: async (
        key: string,
        value: string,
        { customMetadata }: { customMetadata: Record<string, string> },
      ) => {
        const entry = {
          key,
          customMetadata,
          json: async <T>() => JSON.parse(value) as T,
        };
        copies.set(key, entry);
        return entry;
      },
      get: async (key: string) => copies.get(key) ?? null,
      head: async (key: string) => copies.get(key) ?? null,
      list: async () => ({ objects: [...copies.values()], truncated: false }),
    } as unknown as WorkerEnv["SENT_MESSAGES"],
  });
  const { call, request, cookies, signIn, origin, awaitDeliveries } = fixture;
  const owner = cookies(await signIn(password));
  const first = await signInReader(fixture, owner, "compose-one@example.test");
  const reader = await signInReader(fixture, owner, "compose-two@example.test");
  const unrelated = await signInReader(
    fixture,
    owner,
    "compose-three@example.test",
  );
  const api = (cookie: string, path: string, method: string, body?: object) =>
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
    const response = await api(cookie, path, "GET");
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const makeMailbox = async (address: string) => {
    const [name, domain] = address.split("@");
    const response = await call(mailboxesApiPath, { name, domain }, owner);
    expect(response.status).toBe(201);
    return String((await response.json()).id);
  };
  const mainBox = await makeMailbox(main);
  const aliasBox = await makeMailbox(alias);
  const inactiveBox = await makeMailbox(inactive);
  sqlite
    .query("INSERT INTO mail_inbound_routes VALUES (?, 'personal')")
    .run(personal);
  const toggle = (address: string, enabled: boolean) =>
    api(owner, mailboxSendingApiPath, "PUT", { address, enabled });
  expect((await toggle(alias, true)).status).toBe(200);
  expect((await toggle(inactive, true)).status).toBe(200);
  expect((await toggle(personal, true)).status).toBe(200);

  sqlite
    .query("INSERT INTO mailbox_grants VALUES ('owner', ?, 1, 0, 1)")
    .run(aliasBox);

  const assignmentPath = mailboxAssignmentsApiPath(first.accountId);
  const grant = (
    mailboxId: string,
    canRead: boolean,
    canSendAs: boolean,
    method = "POST",
    target = first.accountId,
  ) =>
    api(owner, mailboxAssignmentsApiPath(target), method, {
      mailboxId,
      canRead,
      canSendAs,
      canManage: false,
    });
  expect((await read(owner, assignmentPath)).mailboxes).toEqual([
    {
      id: aliasBox,
      address: alias,
      sendAvailable: true,
      signInProtected: false,
    },
    {
      id: inactiveBox,
      address: inactive,
      sendAvailable: false,
      signInProtected: false,
    },
    { id: mainBox, address: main, sendAvailable: true, signInProtected: false },
  ]);
  expect((await grant(inactiveBox, true, true)).status).toBe(409);
  expect((await grant("personal", true, true)).status).toBe(409);
  // Legacy or stray grants still need a current sending domain and a shared route.
  for (const id of [inactiveBox, "personal"])
    sqlite
      .query("INSERT INTO mailbox_grants VALUES (?, ?, 1, 1, 1)")
      .run(first.accountId, id);
  expect((await grant(mainBox, false, true)).status).toBe(200);
  expect((await grant(aliasBox, true, false)).status).toBe(200);
  expect(
    (await grant(aliasBox, true, false, "POST", reader.accountId)).status,
  ).toBe(200);

  const draft = {
    to: "recipient@example.test",
    subject: "Shared compose",
    text: "Draft body",
  };
  const deliver = (
    from: string | undefined,
    cookie = first.cookie,
    box = mainBox,
  ) => api(cookie, mailboxUrl(inboxSendPath, box), "POST", { ...draft, from });
  const options = (cookie: string, box = mainBox) =>
    read(cookie, mailboxUrl(inboxSendersPath, box));
  const noSenders = { senders: [], senderIdentities: [] };
  expect(await options(first.cookie)).toEqual(noSenders);
  for (const from of [main, alias, inactive, personal])
    expect((await deliver(from)).status).toBe(409);
  expect(await options(unrelated.cookie)).toEqual(noSenders);
  expect((await deliver(alias, unrelated.cookie)).status).toBe(409);
  expect(send).not.toHaveBeenCalled();

  expect((await grant(mainBox, true, true, "PUT")).status).toBe(200);
  expect((await grant(aliasBox, true, true, "PUT")).status).toBe(200);
  const capabilities = {
    senders: [main, alias],
    senderIdentities: [
      { address: main, mailboxId: mainBox },
      { address: alias, mailboxId: aliasBox },
    ],
  };
  expect(await options(first.cookie)).toEqual(capabilities);
  expect(await read(first.cookie, readableMailboxesPath)).toMatchObject(
    capabilities,
  );
  expect((await deliver(undefined)).status).toBe(409);
  const seed = async (mailboxId: string, messageId?: string) => {
    const id = `0-0000000000001-${crypto.randomUUID()}.eml`;
    const key = `mailboxes/${mailboxId}/${id}`;
    originals.set(key, rawOriginal(key, alias, messageId));
    await indexMail(mailDatabase(fixture.env.DB, mailboxId), {
      id,
      folder: "inbox",
      from: "sender@example.test",
      to: alias,
      subject: "New incoming email",
      timestamp: 1,
      messageIds: messageId ? [messageId] : [],
      unread: true,
    });
    return id;
  };
  const messageId = "<original@example.test>";
  const original = await seed(aliasBox, messageId);
  const noMessageId = await seed(aliasBox);
  const hidden = await seed(aliasBox);
  const unassigned = await seed(await makeMailbox("compose-private@dpeek.com"));
  expect((await api(owner, inboxMessageApi(hidden), "DELETE")).status).toBe(
    204,
  );
  const reply = (
    replyToId: string,
    from: string | null = alias,
    cookie = first.cookie,
  ) =>
    api(cookie, mailboxUrl(inboxSendPath, mainBox), "POST", {
      ...draft,
      from: from ?? undefined,
      replyToId,
    });
  getOriginal.mockClear();
  expect((await reply(original, alias, reader.cookie)).status).toBe(409);
  expect((await reply(original, null)).status).toBe(409);
  expect((await reply(original, main)).status).toBe(409);
  expect((await reply(noMessageId, main)).status).toBe(409);
  expect((await reply(unassigned)).status).toBe(404);
  expect((await reply(hidden)).status).toBe(404);
  expect(getOriginal).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(await read(first.cookie, inboxMessageApi(original))).toMatchObject({
    mailboxId: aliasBox,
    reply: { threaded: true, deliveryAddress: alias },
  });
  for (const [method, path] of [
    ["POST", inboxReplyApi(original)],
    ["DELETE", inboxMessageApi(original)],
    ["GET", assignmentPath],
    ["PUT", mailboxSendingApiPath],
    ["GET", mailSettingsApiPath],
  ] as const)
    expect((await api(first.cookie, path, method)).status, path).toBe(403);
  expect(
    (
      await api(first.cookie, conversationArchiveApi(original), "PATCH", {
        archived: true,
      })
    ).status,
  ).toBe(403);

  const assertStale = async (expected: string[]) => {
    const rejected = await deliver(alias);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ senders: expected });
    expect(send).not.toHaveBeenCalled();
    expect(copies.size).toBe(0);
  };
  expect((await grant(aliasBox, true, false, "PUT")).status).toBe(200);
  await assertStale([main]);
  const staleReply = await reply(original);
  expect(staleReply.status).toBe(409);
  expect(await staleReply.json()).toMatchObject({
    senderIdentities: [{ address: main, mailboxId: mainBox }],
  });
  expect((await grant(aliasBox, false, true, "PUT")).status).toBe(200);
  await assertStale([main]);
  expect((await reply(noMessageId)).status).toBe(409);
  expect((await grant(aliasBox, true, true, "PUT")).status).toBe(200);
  expect((await toggle(alias, false)).status).toBe(200);
  expect((await read(owner, assignmentPath)).mailboxes).toContainEqual({
    id: aliasBox,
    address: alias,
    sendAvailable: false,
    signInProtected: false,
  });
  await assertStale([main]);
  expect((await toggle(alias, true)).status).toBe(200);
  sqlite
    .query("INSERT INTO mailboxes VALUES ('foreign', ?, 'Foreign')")
    .run(unrelated.accountId);
  const changeIdentity = sqlite.query(
    "UPDATE mailbox_addresses SET mailbox_id = ? WHERE address = ?",
  );
  changeIdentity.run("foreign", alias);
  expect((await read(owner, assignmentPath)).mailboxes).toContainEqual({
    id: aliasBox,
    address: alias,
    sendAvailable: false,
    signInProtected: false,
  });
  await assertStale([main]);
  changeIdentity.run(aliasBox, alias);
  // Reject access changes that land during the await for the per-account limit.
  duringLimit = () => {
    sqlite
      .query(
        "UPDATE mailbox_grants SET can_read = 0 WHERE account_id = ? AND mailbox_id = ?",
      )
      .run(first.accountId, aliasBox);
  };
  await assertStale([main]);
  duringLimit = () => {
    sqlite
      .query("UPDATE accounts SET active = 0 WHERE id = ?")
      .run(first.accountId);
  };
  expect((await grant(aliasBox, true, true, "PUT")).status).toBe(200);
  await assertStale([]);
  sqlite
    .query("UPDATE accounts SET active = 1 WHERE id = ?")
    .run(first.accountId);
  duringLimit = undefined;
  withinLimit = false;
  expect((await deliver(alias)).status).toBe(429);
  expect((await reply(original)).status).toBe(429);
  expect(send).not.toHaveBeenCalled();
  withinLimit = true;

  // The selected address determines storage even when Compose opened in another mailbox.
  const response = await deliver(alias);
  expect(response.status).toBe(204);
  const sentId = response.headers.get(sentMessageHeader);
  expect(sentId).toBeTruthy();
  expect(response.headers.get(sentMailboxHeader)).toBe(aliasBox);
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...draft, from: alias });
  expect(limit).toHaveBeenLastCalledWith({ key: first.accountId });
  expect([...copies.keys()]).toEqual([`mailboxes/${aliasBox}/${sentId}`]);
  expect(
    (await read(first.cookie, mailboxUrl(sentApiPath, mainBox))).messages,
  ).toEqual([]);
  for (const cookie of [first.cookie, reader.cookie, owner]) {
    expect(
      (await read(cookie, mailboxUrl(sentApiPath, aliasBox))).messages,
    ).toMatchObject([{ id: sentId, subject: draft.subject, from: alias }]);
    expect(await read(cookie, conversationApi(sentId!))).toMatchObject({
      messages: [{ id: sentId, unread: false }],
    });
  }
  expect(
    (await api(unrelated.cookie, conversationApi(sentId!), "GET")).status,
  ).toBe(403);
  expect(
    (
      await api(first.cookie, inboxReadApi(original), "PATCH", {
        unread: false,
      })
    ).status,
  ).toBe(200);
  expect(
    (await read(first.cookie, conversationApi(original))).messages,
  ).toMatchObject([{ unread: false }]);
  expect(
    (await read(reader.cookie, conversationApi(original))).messages,
  ).toMatchObject([{ unread: true }]);
  expect((await grant(aliasBox, false, true, "PUT")).status).toBe(200);
  expect(
    (await api(first.cookie, conversationApi(sentId!), "GET")).status,
  ).toBe(404);
  expect(
    (await read(reader.cookie, mailboxUrl(sentApiPath, aliasBox))).messages,
  ).toHaveLength(1);

  expect((await grant(aliasBox, true, true, "PUT")).status).toBe(200);
  const setDeleted = sqlite.query(
    "UPDATE mail_index_messages SET deleted = ? WHERE mailbox_id = ? AND id = ?",
  );
  duringLimit = () => {
    setDeleted.run(1, aliasBox, original);
  };
  expect((await reply(original)).status).toBe(404);
  setDeleted.run(0, aliasBox, original);
  const moveRoute = sqlite.query(
    "UPDATE mail_inbound_routes SET mailbox_id = ? WHERE address = ?",
  );
  duringLimit = () => {
    sqlite.query("DELETE FROM mail_inbound_routes WHERE address = ?").run(main);
    moveRoute.run(mainBox, alias);
  };
  const moved = await reply(original);
  expect(moved.status).toBe(409);
  expect(await moved.json()).toMatchObject({
    senderIdentities: [{ address: alias, mailboxId: mainBox }],
  });
  moveRoute.run(aliasBox, alias);
  sqlite
    .query("INSERT INTO mail_inbound_routes VALUES (?, ?)")
    .run(main, mainBox);
  duringLimit = () => {
    sqlite
      .query(
        "UPDATE mailbox_grants SET can_send_as = 0 WHERE account_id = ? AND mailbox_id = ?",
      )
      .run(first.accountId, aliasBox);
  };
  expect((await reply(original)).status).toBe(409);
  expect(send).toHaveBeenCalledTimes(1);
  duringLimit = undefined;
  expect((await grant(aliasBox, true, true, "PUT")).status).toBe(200);

  for (const [id, headers] of [
    [original, { "In-Reply-To": messageId, References: messageId }],
    [noMessageId, undefined],
  ] as const) {
    const response = await reply(id);
    expect(response.status).toBe(204);
    const replyId = response.headers.get(sentMessageHeader);
    expect(replyId).toBeTruthy();
    expect(response.headers.get(sentMailboxHeader)).toBe(aliasBox);
    expect(response.headers.get(replyCompletionHeader)).toBeNull();
    expect(send).toHaveBeenLastCalledWith({
      ...draft,
      from: alias,
      ...(headers ? { headers } : {}),
    });
    expect(limit).toHaveBeenLastCalledWith({ key: first.accountId });
    expect(copies.has(`mailboxes/${aliasBox}/${replyId}`)).toBe(true);
    for (const cookie of [first.cookie, reader.cookie, owner]) {
      expect(await read(cookie, conversationApi(id))).toMatchObject({
        archived: false,
        messages: [
          { id, unread: id === noMessageId || cookie !== first.cookie },
          { id: replyId, unread: false, folder: "sent" },
        ],
      });
      expect(
        (await read(cookie, mailboxUrl(sentApiPath, aliasBox))).messages,
      ).toContainEqual(expect.objectContaining({ id: replyId }));
    }
  }
  expect(
    (
      await api(owner, mailboxAssignmentsApiPath("owner"), "PUT", {
        mailboxId: aliasBox,
        canRead: true,
        canSendAs: true,
        canManage: true,
      })
    ).status,
  ).toBe(200);
  const scoped = (
    cookie: string,
    box: string,
    from: string,
    sourceId = original,
    threaded = true,
  ) =>
    api(cookie, mailboxUrl(inboxSendPath, box), "POST", {
      ...draft,
      from,
      sourceId,
      ...(threaded && { replyToId: sourceId }),
    });
  const sends = send.mock.calls.length;
  expect((await scoped(first.cookie, mainBox, alias)).status).toBe(404);
  expect((await scoped(first.cookie, aliasBox, main)).status).toBe(409);
  expect((await scoped(reader.cookie, aliasBox, alias)).status).toBe(409);
  expect(
    (await scoped(first.cookie, aliasBox, alias, original, false)).status,
  ).toBe(403);
  expect((await scoped(owner, aliasBox, alias, hidden, false)).status).toBe(
    404,
  );
  duringLimit = () => setDeleted.run(1, aliasBox, original);
  expect((await scoped(first.cookie, aliasBox, alias)).status).toBe(404);
  duringLimit = undefined;
  setDeleted.run(0, aliasBox, original);
  expect(send).toHaveBeenCalledTimes(sends);
  expect((await scoped(first.cookie, aliasBox, alias)).status).toBe(204);
  expect(send).toHaveBeenLastCalledWith({
    ...draft,
    from: alias,
    headers: { "In-Reply-To": messageId, References: messageId },
  });
  const forward = await scoped(owner, aliasBox, alias, original, false);
  expect(forward.status).toBe(204);
  expect(forward.headers.get(sentMailboxHeader)).toBe(aliasBox);
  expect(send).toHaveBeenLastCalledWith({ ...draft, from: alias });

  const ownerReply = await api(owner, inboxSendPath, "POST", {
    ...draft,
    replyToId: original,
  });
  expect(ownerReply.status).toBe(204);
  expect(ownerReply.headers.get(sentMailboxHeader)).toBe(aliasBox);
  expect(ownerReply.headers.get(replyCompletionHeader)).toBe("done");
  expect(
    (
      await api(owner, mailboxAssignmentsApiPath("owner"), "DELETE", {
        mailboxId: aliasBox,
      })
    ).status,
  ).toBe(204);
  expect(
    (await api(owner, inboxSendPath, "POST", { ...draft, from: alias })).status,
  ).toBe(409);
  expect(await read(owner, inboxSendersPath)).toMatchObject({
    senders: expect.not.arrayContaining([alias]),
  });
  expect(send).toHaveBeenLastCalledWith({
    ...draft,
    from: alias,
    headers: { "In-Reply-To": messageId, References: messageId },
  });
  await awaitDeliveries();
}, 20_000);

const rawOriginal = (key: string, address: string, messageId?: string) => {
  const raw = [
    "From: Sender <sender@example.test>",
    `To: ${address}`,
    "Subject: New incoming email",
    ...(messageId ? [`Message-ID: ${messageId}`] : []),
    "",
    "Shared fixture body",
  ].join("\r\n");
  return {
    key,
    size: raw.length,
    uploaded: new Date(1),
    customMetadata: {
      envelopeFrom: "sender@example.test",
      envelopeTo: address,
    },
    get body() {
      return new Response(raw).body;
    },
    text: async () => raw,
    arrayBuffer: () => new Response(raw).arrayBuffer(),
  };
};

it("backfills routed owner permissions and clears existing reader access to the sign-in mailbox", async () => {
  using sqlite = new Database(":memory:");
  await setupWorker(sqlite);
  sqlite.exec(`
    UPDATE oneapp_auth_identifiers SET value = 'sign-in@orumai.app'
      WHERE subject_id = 'owner' AND namespace = 'email';
    INSERT INTO accounts (id, active, security_revision) VALUES ('reader', 1, '1');
    INSERT INTO mailboxes VALUES ('sign-in', 'owner', 'Sign-in'), ('team', 'owner', 'Team');
    INSERT INTO mail_inbound_routes VALUES ('sign-in@orumai.app', 'sign-in'), ('team@orumai.app', 'team');
    INSERT INTO mailbox_addresses (address, mailbox_id, can_send) VALUES ('sign-in@orumai.app', 'personal', 1);
    INSERT INTO mailbox_grants VALUES ('reader', 'sign-in', 1, 1, 1), ('reader', 'team', 1, 0, 0);
  `);
  const root = new URL("../../drizzle/", import.meta.url);
  const migration = [
    ...new Bun.Glob("*_owner_mailbox_assignments/migration.sql").scanSync(
      root.pathname,
    ),
  ][0]!;
  sqlite.exec(await Bun.file(new URL(migration, root)).text());
  expect(
    sqlite
      .query(
        `
    SELECT account_id, mailbox_id, can_read, can_send_as, can_manage
    FROM mailbox_grants ORDER BY account_id, mailbox_id
  `,
      )
      .values(),
  ).toEqual([
    ["owner", "sign-in", 1, 1, 1],
    ["owner", "team", 1, 0, 1],
    ["reader", "sign-in", 0, 1, 1],
    ["reader", "team", 1, 0, 0],
  ]);
});

it("keeps the exact hosted sign-in mailbox and the change code private across address changes", async () => {
  using sqlite = new Database(":memory:");
  const originals = new Map<string, string>();
  const original = (key: string) => {
    const text = originals.get(key);
    if (text === undefined) return null;
    const response = new Response(text);
    return {
      key,
      size: text.length,
      uploaded: new Date(),
      body: response.body,
      arrayBuffer: () => response.arrayBuffer(),
    };
  };
  const fixture = await setupWorker(sqlite, {
    APP_ORIGIN: "http://localhost:1337",
    INBOX_MESSAGES: {
      async put(key: string, raw: string) {
        originals.set(key, raw);
        return original(key);
      },
      async get(key: string) {
        return original(key);
      },
      async head(key: string) {
        return original(key);
      },
      async list() {
        return { objects: [], truncated: false };
      },
    } as unknown as WorkerEnv["INBOX_MESSAGES"],
  });
  const { call, request, cookies, signIn, messages, origin, env } = fixture;
  let owner = cookies(await signIn(password));
  const reader = await signInReader(
    fixture,
    owner,
    "sign-in-mail-reader@example.test",
  );
  const api = (path: string, method: string, body: object) =>
    request(path, {
      method,
      headers: {
        cookie: owner,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const create = async (name: string) => {
    const response = await call(
      mailboxesApiPath,
      { name, domain: "orumai.app" },
      owner,
    );
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; address: string };
  };
  const hosted = await create("hosted-owner");
  const other = await create("hosted-owner+other");
  const ownerPath = mailboxAssignmentsApiPath("owner");
  const readerPath = mailboxAssignmentsApiPath(reader.accountId);
  const grant = (mailboxId: string, canRead = true) => ({
    mailboxId,
    canRead,
    canSendAs: false,
    canManage: false,
  });
  const scopedAll = (id: string, cookie: string) =>
    call(mailboxUrl(allMailApiPath, id), undefined, cookie);
  expect((await scopedAll(hosted.id, owner)).status).toBe(403);
  expect((await api(readerPath, "POST", grant(hosted.id))).status).toBe(200);
  expect((await api(readerPath, "POST", grant(other.id))).status).toBe(200);
  const id = `0-0000000000001-${crypto.randomUUID()}.eml`;
  await indexMail(mailDatabase(env.DB, hosted.id), {
    id,
    folder: "inbox",
    from: "a@example.net",
    to: hosted.address,
    timestamp: Date.now(),
    subject: "Mail delivered to the hosted address",
    messageIds: [],
  });
  expect(
    (await call(conversationApi(id), undefined, reader.cookie)).status,
  ).toBe(200);

  const outboundBefore = messages.length;
  const pending = await call(
    emailChangePath,
    { email: hosted.address, currentPassword: password },
    owner,
  );
  expect(pending.status).toBe(200);
  const change = await pending.json();
  expect(change).toMatchObject({
    email: hosted.address,
    deliveredToPersonal: true,
  });
  expect(messages).toHaveLength(outboundBefore);
  const [codeId, originalCode] = [...originals][0]!;
  expect(codeId).not.toContain("/");
  const code = originalCode.match(/\b\d{6}\b/)?.[0];
  expect(code).toHaveLength(6);
  expect(
    (await call(inboxOriginalApi(codeId), undefined, reader.cookie)).status,
  ).toBe(404);
  expect((await call(inboxOriginalApi(codeId), undefined, owner)).status).toBe(
    200,
  );
  expect((await scopedAll(hosted.id, reader.cookie)).status).toBe(200);
  expect(
    (await call(`${emailChangePath}/confirm`, { id: change.id, code }, owner))
      .status,
  ).toBe(200);

  expect((await scopedAll(hosted.id, owner)).status).toBe(401);
  owner = cookies(await signIn(password, hosted.address));
  expect(owner).toBeTruthy();
  expect(
    sqlite
      .query("SELECT * FROM mailbox_grants WHERE account_id = 'owner'")
      .all(),
  ).toEqual([]);
  expect(await (await call(ownerPath, undefined, owner)).json()).toMatchObject({
    mailboxes: expect.arrayContaining([
      expect.objectContaining({ id: hosted.id, signInProtected: true }),
      expect.objectContaining({ id: other.id, signInProtected: false }),
    ]),
    grants: [grant(hosted.id)],
  });
  expect((await scopedAll(hosted.id, owner)).status).toBe(200);
  expect((await call(conversationApi(id), undefined, owner)).status).toBe(200);
  expect((await scopedAll(hosted.id, reader.cookie)).status).toBe(403);
  expect((await scopedAll(other.id, reader.cookie)).status).toBe(200);
  expect(
    (await api(ownerPath, "DELETE", { mailboxId: hosted.id })).status,
  ).toBe(409);
  expect((await api(ownerPath, "PUT", grant(hosted.id, false))).status).toBe(
    409,
  );
  expect((await api(readerPath, "PUT", grant(hosted.id))).status).toBe(409);
  expect(
    (await api(readerPath, "DELETE", { mailboxId: hosted.id })).status,
  ).toBe(204);
  expect((await api(readerPath, "POST", grant(hosted.id))).status).toBe(409);
  expect(
    (await api(ownerPath, "PUT", { ...grant(hosted.id), canManage: true }))
      .status,
  ).toBe(200);
  expect((await api(ownerPath, "PUT", grant(hosted.id))).status).toBe(200);

  const external = "new-external-owner@example.test";
  const next = await call(
    emailChangePath,
    { email: external, currentPassword: password },
    owner,
  );
  expect(next.status).toBe(200);
  const nextChange = await next.json();
  expect(nextChange.deliveredToPersonal).toBeUndefined();
  expect(messages.at(-1)).toMatchObject({ to: external });
  const externalCode = messages.at(-1)?.text.match(/\b\d{6}\b/)?.[0];
  expect(
    (
      await call(
        `${emailChangePath}/confirm`,
        { id: nextChange.id, code: externalCode },
        owner,
      )
    ).status,
  ).toBe(200);
  owner = cookies(await signIn(password, external));
  expect(owner).toBeTruthy();
  expect(
    (await api(ownerPath, "DELETE", { mailboxId: hosted.id })).status,
  ).toBe(204);
  expect((await api(readerPath, "POST", grant(hosted.id))).status).toBe(200);
  expect((await scopedAll(hosted.id, owner)).status).toBe(403);
  expect((await scopedAll(hosted.id, reader.cookie)).status).toBe(200);
  expect(
    (await call(inboxOriginalApi(codeId), undefined, reader.cookie)).status,
  ).toBe(404);
}, 20_000);
