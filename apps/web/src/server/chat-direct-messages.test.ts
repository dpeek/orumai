import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import {
  chatChannelChanged,
  chatDirectMessageLookupApi,
  chatDirectMessagesApi,
  chatFirstDirectMessageApi,
  chatMembershipsChanged,
  chatMembersApi,
  chatMessagesApi,
} from "../chat-contract.ts";
import {
  workspaceEventsPath,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import { email, password, setupWorker } from "./worker-test-fixture.ts";
import { publishWorkspaceChange, socketSession } from "./workspace-events.ts";

it("shares one persistent direct conversation with exactly the two account participants", async () => {
  using sqlite = new Database(":memory:");
  const makeSocket = (session: ReturnType<typeof socketSession>) => ({
    readyState: WebSocket.OPEN as number,
    deserializeAttachment: () => session,
    send: vi.fn(),
    close: vi.fn(),
  });
  const sockets: ReturnType<typeof makeSocket>[] = [];
  const {
    env,
    origin,
    call,
    request,
    signIn,
    cookies,
    messages,
    awaitDeliveries,
  } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({
        fetch: async (_url: string, init: RequestInit) => {
          sockets.push(makeSocket(socketSession(new Headers(init.headers))));
          return new Response(null, { status: 204 });
        },
        publish: (change: WorkspaceChange, accountId: string) =>
          publishWorkspaceChange(env.DB, sockets, change, accountId),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const owner = cookies(await signIn(password));
  const activate = async (address: string) => {
    const invitation = await call(invitationsPath, { email: address }, owner);
    expect(invitation.status).toBe(201);
    const { accountId } = (await invitation.json()) as { accountId: string };
    const link = new URL(messages.at(-1)!.text.match(/https:\/\/\S+/u)![0]);
    const newPassword = "direct messages fixture passphrase";
    vi.stubGlobal("fetch", async () => new Response(""));
    try {
      expect(
        (
          await call(redeemInvitationPath, {
            secret: link.hash.slice(1),
            newPassword,
          })
        ).status,
      ).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    const cookie = cookies(await signIn(newPassword, address));
    expect(cookie).toBeTruthy();
    return { accountId, address, cookie };
  };
  const first = await activate("first@example.net");
  const second = await activate("second@example.net");
  const disabled = await activate("disabled@example.net");
  sqlite.run("UPDATE accounts SET active = 0 WHERE id = ?", [
    disabled.accountId,
  ]);
  const lookup = (address: string, cookie?: string) =>
    call(chatDirectMessageLookupApi, { email: address }, cookie);
  const list = (cookie: string) =>
    call(chatDirectMessagesApi, undefined, cookie).then((response) =>
      response.json(),
    );
  const connect = async (cookie: string) => {
    expect(
      (
        await request(workspaceEventsPath, {
          headers: { upgrade: "websocket", origin, cookie },
        })
      ).status,
    ).toBe(204);
    return sockets.at(-1)!;
  };
  const sendFirst = (
    peer: typeof second,
    cookie: string,
    requestId: string,
    body: string,
  ) =>
    call(
      chatFirstDirectMessageApi,
      { recipientId: peer.accountId, email: peer.address, requestId, body },
      cookie,
    );

  expect((await lookup(second.address)).status).toBe(401);
  for (const address of [
    "second",
    "missing@example.net",
    first.address,
    disabled.address,
  ])
    expect(await (await lookup(address, first.cookie)).json()).toBeNull();
  expect(
    await (
      await lookup(`  ${second.address.toUpperCase()}  `, first.cookie)
    ).json(),
  ).toEqual({
    id: second.accountId,
    name: null,
    email: second.address,
    conversationId: null,
  });
  expect(await list(first.cookie)).toEqual([]);
  expect(await list(second.cookie)).toEqual([]);
  expect(
    (
      await sendFirst(
        disabled,
        first.cookie,
        crypto.randomUUID(),
        "Disabled account",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await sendFirst(
        { ...second, address: email },
        first.cookie,
        crypto.randomUUID(),
        "Wrong address",
      )
    ).status,
  ).toBe(404);

  const firstSocket = await connect(first.cookie);
  const secondSocket = await connect(second.cookie);
  const ownerSocket = await connect(owner);
  const firstRequest = crypto.randomUUID();
  const opened = await Promise.all([
    sendFirst(second, first.cookie, firstRequest, "First direction"),
    sendFirst(first, second.cookie, crypto.randomUUID(), "Other direction"),
  ]);
  expect(opened.map(({ status }) => status)).toEqual([201, 201]);
  const [{ id }, reverse] = (await Promise.all(
    opened.map((response) => response.json()),
  )) as [{ id: string }, { id: string }];
  expect(reverse).toEqual({ id });
  const retry = await sendFirst(
    second,
    first.cookie,
    firstRequest,
    "Duplicate",
  );
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ id });
  expect(await list(first.cookie)).toEqual([
    { id, peer: { id: second.accountId, name: null, email: second.address } },
  ]);
  expect(await list(second.cookie)).toEqual([
    { id, peer: { id: first.accountId, name: null, email: first.address } },
  ]);
  expect(await list(owner)).toEqual([]);
  expect(
    await (await lookup(first.address, second.cookie)).json(),
  ).toMatchObject({ conversationId: id });
  expect(
    await (await lookup(second.address, first.cookie)).json(),
  ).toMatchObject({ conversationId: id });
  await awaitDeliveries();
  for (const socket of [firstSocket, secondSocket]) {
    expect(socket.send).toHaveBeenCalledWith(chatMembershipsChanged);
    expect(socket.send).toHaveBeenCalledWith(chatChannelChanged(id));
    socket.send.mockClear();
  }

  const path = chatMessagesApi(id);
  const post = (body: string, cookie: string) =>
    call(path, { requestId: crypto.randomUUID(), body }, cookie);
  const history = (await (
    await call(path, undefined, first.cookie)
  ).json()) as {
    messages: { sequence: number; body: string }[];
  };
  expect(history.messages.map(({ sequence }) => sequence)).toEqual([1, 2]);
  expect(history.messages.map(({ body }) => body).sort()).toEqual([
    "First direction",
    "Other direction",
  ]);

  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES ('team', 'owner', 'Shared team')",
  );
  for (const { accountId } of [first, second])
    sqlite.run(
      "INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at) VALUES ('team', ?, ?, 1)",
      [accountId, crypto.randomUUID()],
    );
  expect((await call(path, undefined, owner)).status).toBe(404);
  expect((await post("Team owner", owner)).status).toBe(404);
  expect((await call(chatMembersApi(id), undefined, owner)).status).toBe(404);
  await publishWorkspaceChange(
    env.DB,
    sockets,
    chatChannelChanged(id),
    "owner",
  );

  sqlite.run("DELETE FROM team_memberships WHERE account_id = ?", [
    second.accountId,
  ]);
  secondSocket.readyState = WebSocket.CLOSED;
  expect((await post("After leaving the team", first.cookie)).status).toBe(201);
  await awaitDeliveries();
  expect(firstSocket.send.mock.calls).toEqual([[chatChannelChanged(id)]]);
  expect(secondSocket.send).not.toHaveBeenCalled();
  expect(ownerSocket.send).not.toHaveBeenCalled();
  const reconnected = await connect(second.cookie);
  expect(
    await (await call(`${path}?after=2`, undefined, second.cookie)).json(),
  ).toMatchObject({
    messages: [{ body: "After leaving the team", sequence: 3 }],
    hasMore: false,
  });
  expect((await post("Reply after reconnecting", second.cookie)).status).toBe(
    201,
  );
  await awaitDeliveries();
  expect(reconnected.send.mock.calls).toEqual([[chatChannelChanged(id)]]);
  expect(ownerSocket.send).not.toHaveBeenCalled();
});
