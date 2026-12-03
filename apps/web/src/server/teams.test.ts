import { expect, it, vi } from "@effect/vitest";
import { linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import {
  chatAuthorPhotoApi,
  chatCandidatesApi,
  chatChannelApi,
  chatChannelChanged,
  chatChannelsApi,
  chatMembershipsChanged,
  chatMemberApi,
  chatMembersApi,
  chatMessagesApi,
  type ChatChannels,
} from "../chat-contract.ts";
import { fileApi, FileDocument, fileDocumentsApi } from "../files-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import {
  acceptTeamInvitationApi,
  teamApi,
  TeamDetail,
  teamInvitationsApi,
  teamInviteRecipientUnavailable,
  TeamList,
  teamMemberApi,
  teamsApi,
} from "../teams-contract.ts";
import {
  workspaceEventsPath,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import { publishWorkspaceChange, socketSession } from "./workspace-events.ts";
import { email, password, setupWorker } from "./worker-test-fixture.ts";

it("scopes invitations and team ownership to each account and preserves private records after removal", async () => {
  using sqlite = new Database(":memory:");
  const photoKey = crypto.randomUUID();
  const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xd9]);
  const makeSocket = (session: ReturnType<typeof socketSession>) => ({
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => session,
    send: vi.fn(),
    close: vi.fn(),
  });
  const sockets: ReturnType<typeof makeSocket>[] = [];
  const {
    call,
    request,
    signIn,
    cookies,
    messages,
    origin,
    env,
    awaitDeliveries,
  } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({
        fetch: async (_url: string, init: RequestInit) => {
          const session = socketSession(new Headers(init.headers));
          sockets.push(makeSocket(session));
          return new Response(null, { status: 204 });
        },
        publish: (change: WorkspaceChange, accountId: string) =>
          publishWorkspaceChange(env.DB, sockets, change, accountId),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
    FILE_UPLOADS: {
      put: async (_key: string, bytes: Uint8Array) => ({
        size: bytes.byteLength,
      }),
    } as unknown as WorkerEnv["FILE_UPLOADS"],
    PROFILE_PHOTOS: {
      get: async (key: string) =>
        key === photoKey ? { body: new Response(photoBytes).body } : null,
    } as unknown as WorkerEnv["PROFILE_PHOTOS"],
  });
  const owner = cookies(await signIn(password));
  expect(owner).toBeTruthy();

  const createPilot = async (address: string) => {
    const newPassword = "teams fixture private passphrase";
    const invitation = await call(invitationsPath, { email: address }, owner);
    expect(invitation.status).toBe(201);
    const { accountId } = (await invitation.json()) as { accountId: string };
    const link = new URL(messages.at(-1)!.text.match(/https:\/\/\S+/u)![0]);
    vi.stubGlobal("fetch", async () => new Response(""));
    try {
      const activated = await call(redeemInvitationPath, {
        secret: link.hash.slice(1),
        newPassword,
      });
      expect(activated.status).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    const cookie = cookies(await signIn(newPassword, address));
    expect(cookie).toBeTruthy();
    return { accountId, cookie, address, newPassword };
  };

  const pilot = await createPilot("pilot@example.net");
  const other = await createPilot("other@example.net");
  const list = async (cookie: string): Promise<typeof TeamList.Type> => {
    const response = await call(teamsApi, undefined, cookie);
    expect(response.status).toBe(200);
    return response.json();
  };
  const create = async (cookie: string, name: string) => {
    expect((await call(teamsApi, { name }, cookie)).status).toBe(201);
    return (await list(cookie)).teams.find(
      (team) => team.name === name.trim(),
    )!;
  };
  const detail = async (
    id: string,
    cookie: string,
  ): Promise<typeof TeamDetail.Type> => {
    const response = await call(teamApi(id), undefined, cookie);
    expect(response.status).toBe(200);
    return response.json();
  };
  const remove = (id: string, accountId: string, cookie: string) =>
    request(teamMemberApi(id, accountId), {
      method: "DELETE",
      headers: { cookie, origin, "x-effect-auth-csrf": "1" },
    });

  expect((await call(teamsApi)).status).toBe(401);
  expect((await call(teamsApi, { name: "  " }, pilot.cookie)).status).toBe(400);
  expect(
    (await call(teamsApi, { name: "Private" }, owner, "https://other.example"))
      .status,
  ).toBe(403);

  const first = await create(owner, "  Owner’s team  ");
  const second = await create(pilot.cookie, "Pilot’s team");
  expect(first.role).toBe("owner");
  expect(second.role).toBe("owner");

  const invite = (id: string, email: string, cookie: string) =>
    call(teamInvitationsApi(id), { email }, cookie);
  const inactiveEmail = "inactive@example.net";
  expect(
    (await call(invitationsPath, { email: inactiveEmail }, owner)).status,
  ).toBe(201);
  for (const address of ["missing@example.net", inactiveEmail]) {
    const response = await invite(first.id, address, owner);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "No active Orumai account uses that sign-in email.",
      code: teamInviteRecipientUnavailable,
    });
  }
  const selfInvite = await invite(first.id, email, owner);
  expect(selfInvite.status).toBe(409);
  expect(await selfInvite.json()).toEqual({
    error: "You already own this team.",
  });
  const missingTeam = await invite(second.id, other.address, owner);
  expect(missingTeam.status).toBe(404);
  expect(await missingTeam.json()).toEqual({ error: "Team not found." });
  const duplicates = await Promise.all([
    invite(first.id, pilot.address.toUpperCase(), owner),
    invite(first.id, pilot.address, owner),
  ]);
  expect(duplicates.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await duplicates.find(({ status }) => status === 409)!.json()).toEqual(
    {
      error:
        "This account is already a member, has a pending invitation, or no longer uses that email.",
    },
  );
  expect(await detail(first.id, owner)).toMatchObject({
    members: [{ email, role: "owner" }],
    invitations: [{ email: pilot.address }],
  });

  const pending = (await list(pilot.cookie)).invitations;
  const chatList = async (cookie: string): Promise<typeof ChatChannels.Type> =>
    (await call(chatChannelsApi, undefined, cookie)).json();
  expect(await chatList(owner)).toEqual([]);
  expect(await chatList(pilot.cookie)).toEqual([]);
  const createChannel = async (name: string, cookie: string) => {
    const id = crypto.randomUUID().replaceAll("-", "");
    const response = await call(chatChannelsApi, { id, name }, cookie);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id, name, role: "owner" });
    return id;
  };
  const general = await createChannel(first.name, owner);
  const pilotGeneral = await createChannel(second.name, pilot.cookie);
  expect(general).not.toBe(pilotGeneral);
  const history = chatMessagesApi(general);
  const pilotHistory = chatMessagesApi(pilotGeneral);
  expect((await call(chatChannelsApi)).status).toBe(401);
  expect(await chatList(pilot.cookie)).toEqual([
    {
      id: pilotGeneral,
      name: second.name,
      role: "owner",
    },
  ]);
  expect(await chatList(other.cookie)).toEqual([]);
  const membershipDenied = (cookie: string) =>
    Promise.all([
      call(history, undefined, cookie),
      call(
        history,
        { requestId: crypto.randomUUID(), body: "Forbidden" },
        cookie,
      ),
    ]).then((responses) => responses.map(({ status }) => status));
  expect(await membershipDenied(pilot.cookie)).toEqual([404, 404]);
  expect(await membershipDenied(other.cookie)).toEqual([404, 404]);
  expect(pending).toEqual([{ id: expect.any(String), name: first.name }]);
  expect((await list(other.cookie)).invitations).toEqual([]);
  expect((await call(teamApi(first.id), undefined, pilot.cookie)).status).toBe(
    404,
  );
  const accept = (id: string, cookie: string) =>
    call(acceptTeamInvitationApi(id), {}, cookie);
  expect((await accept(pending[0]!.id, other.cookie)).status).toBe(404);
  expect((await accept(pending[0]!.id, owner)).status).toBe(404);
  expect((await accept(pending[0]!.id, pilot.cookie)).status).toBe(204);
  expect((await accept(pending[0]!.id, pilot.cookie)).status).toBe(204);
  expect(await membershipDenied(pilot.cookie)).toEqual([404, 404]);

  expect(await list(pilot.cookie)).toEqual({
    teams: [{ ...first, role: "member" }, second],
    invitations: [],
  });
  expect(await detail(first.id, owner)).toMatchObject({
    members: [
      { email, role: "owner" },
      { email: pilot.address, role: "member" },
    ],
    invitations: [],
  });
  expect(await detail(first.id, pilot.cookie)).toMatchObject({
    role: "member",
    members: [],
    invitations: [],
  });
  expect((await invite(first.id, other.address, pilot.cookie)).status).toBe(
    403,
  );
  expect((await remove(first.id, pilot.accountId, pilot.cookie)).status).toBe(
    403,
  );

  expect((await invite(second.id, email, pilot.cookie)).status).toBe(201);
  const [ownerInvitation] = (await list(owner)).invitations;
  expect(ownerInvitation?.name).toBe(second.name);
  expect((await accept(ownerInvitation!.id, owner)).status).toBe(204);
  expect((await invite(second.id, other.address, owner)).status).toBe(403);
  expect((await remove(second.id, pilot.accountId, owner)).status).toBe(403);

  const changeChannelMember = (
    channel: string,
    accountId: string,
    cookie: string,
    method: "PUT" | "DELETE",
  ) =>
    request(chatMemberApi(channel, accountId), {
      method,
      headers: { cookie, origin, "x-effect-auth-csrf": "1" },
    });
  const renameChannel = (channel: string, name: string, cookie: string) =>
    request(chatChannelApi(channel), {
      method: "PATCH",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ name }),
    });
  const lookup = `${chatCandidatesApi(general)}?q=pilot`;
  expect(await (await call(lookup, undefined, owner)).json()).toEqual([
    { id: pilot.accountId, email: pilot.address, name: null },
  ]);
  expect((await call(lookup, undefined, other.cookie)).status).toBe(404);
  expect(
    (await changeChannelMember(pilotGeneral, "owner", pilot.cookie, "PUT"))
      .status,
  ).toBe(204);

  const connect = async (cookie: string) => {
    const response = await request(workspaceEventsPath, {
      headers: { upgrade: "websocket", origin, cookie },
    });
    expect(response.status).toBe(204);
    return sockets.at(-1)!;
  };
  await awaitDeliveries();
  const ownerSocket = await connect(owner);
  const pilotSocket = await connect(pilot.cookie);
  const otherSocket = await connect(other.cookie);
  expect(
    (await changeChannelMember(general, pilot.accountId, owner, "PUT")).status,
  ).toBe(204);
  await awaitDeliveries();
  expect(pilotSocket.send.mock.calls).toEqual([[chatMembershipsChanged]]);
  expect(
    await (await call(chatMembersApi(general), undefined, owner)).json(),
  ).toMatchObject([
    { id: "owner", role: "owner" },
    { id: pilot.accountId, role: "member" },
  ]);
  expect(await (await call(lookup, undefined, owner)).json()).toEqual([]);
  expect((await call(lookup, undefined, pilot.cookie)).status).toBe(403);
  expect(
    (await changeChannelMember(general, other.accountId, pilot.cookie, "PUT"))
      .status,
  ).toBe(403);
  expect(
    (await changeChannelMember(general, "owner", owner, "DELETE")).status,
  ).toBe(409);
  expect((await renameChannel(general, "Changed", pilot.cookie)).status).toBe(
    403,
  );
  expect((await renameChannel(general, "Owner’s channel", owner)).status).toBe(
    204,
  );
  await awaitDeliveries();
  expect((await chatList(pilot.cookie))[0]).toEqual({
    id: general,
    name: "Owner’s channel",
    role: "member",
  });
  for (const socket of sockets) socket.send.mockClear();
  expect((await chatList(pilot.cookie)).map(({ id }) => id)).toEqual([
    general,
    pilotGeneral,
  ]);
  const send = (
    path: string,
    body: string,
    cookie: string,
    requestId = crypto.randomUUID(),
  ) => call(path, { requestId, body }, cookie);
  const firstPost = crypto.randomUUID();
  sqlite
    .query(
      `INSERT INTO people (id, account_id, name, photo, revision)
       VALUES (?, 'owner', 'Team Owner', ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET name = excluded.name, photo = excluded.photo`,
    )
    .run(crypto.randomUUID(), photoKey, crypto.randomUUID());
  expect(
    (await send(history, "  <b>First</b>\nPlain text  ", owner, firstPost))
      .status,
  ).toBe(201);
  expect(
    (await send(history, "Duplicate retry", owner, firstPost)).status,
  ).toBe(204);
  await awaitDeliveries();
  expect(ownerSocket.send.mock.calls).toEqual([[chatChannelChanged(general)]]);
  expect(pilotSocket.send.mock.calls).toEqual([[chatChannelChanged(general)]]);
  expect(otherSocket.send).not.toHaveBeenCalled();
  expect((await send(pilotHistory, "Other room", pilot.cookie)).status).toBe(
    201,
  );
  expect(
    await (await call(history, undefined, pilot.cookie)).json(),
  ).toMatchObject({
    messages: [
      {
        sequence: 1,
        authorEmail: email,
        authorName: "Team Owner",
        authorPhoto: photoKey,
        body: "<b>First</b>\nPlain text",
      },
    ],
    hasMore: false,
  });
  const avatar = chatAuthorPhotoApi(general, "owner", photoKey);
  expect((await call(avatar)).status).toBe(401);
  expect((await call(avatar, undefined, other.cookie)).status).toBe(404);
  expect(
    (
      await call(
        chatAuthorPhotoApi(pilotGeneral, "owner", photoKey),
        undefined,
        pilot.cookie,
      )
    ).status,
  ).toBe(404);
  const image = await call(avatar, undefined, pilot.cookie);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/jpeg");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(photoBytes);
  const replies = await Promise.all(
    Array.from({ length: 51 }, () => send(history, "Reply", pilot.cookie)),
  );
  expect(replies.every(({ status }) => status === 201)).toBe(true);
  const sequences = (start: number, length: number) =>
    Array.from({ length }, (_, index) => ({ sequence: start + index }));
  for (const [cursor, expected, hasMore] of [
    ["", sequences(3, 50), true],
    ["?before=3", sequences(1, 2), false],
    ["?after=1", sequences(2, 50), true],
    ["?after=51", sequences(52, 1), false],
  ] as const) {
    expect(
      await (await call(history + cursor, undefined, owner)).json(),
    ).toMatchObject({ messages: expected, hasMore });
  }
  expect(
    await (await call(pilotHistory, undefined, pilot.cookie)).json(),
  ).toMatchObject({
    messages: [{ sequence: 1, body: "Other room" }],
  });

  const taskId = crypto.randomUUID();
  expect(
    (await call(tasksApi, { id: taskId, title: "Private task" }, pilot.cookie))
      .status,
  ).toBe(201);
  const file = await call(
    fileDocumentsApi,
    { title: "Private file", markdown: "# Private" },
    pilot.cookie,
  );
  expect(file.status).toBe(201);
  const {
    file: { id: fileId },
  } = (await file.json()) as FileDocument;
  const url = "https://example.net/private";
  expect((await call(linksPath, { url }, pilot.cookie)).status).toBe(201);
  expect(await (await call(tasksApi, undefined, owner)).json()).toMatchObject({
    tasks: [],
  });
  expect((await call(fileApi(fileId), undefined, owner)).status).toBe(404);
  expect(await (await call(linksPath, undefined, owner)).json()).toEqual([]);

  await awaitDeliveries();
  for (const socket of sockets) socket.send.mockClear();
  expect((await remove(first.id, pilot.accountId, owner)).status).toBe(204);
  expect((await call(history, undefined, pilot.cookie)).status).toBe(200);
  expect(
    (await changeChannelMember(general, pilot.accountId, owner, "DELETE"))
      .status,
  ).toBe(204);
  expect(await membershipDenied(pilot.cookie)).toEqual([404, 404]);
  expect((await call(avatar, undefined, pilot.cookie)).status).toBe(404);
  expect((await send(history, "After removal", owner)).status).toBe(201);
  // Model an already queued fan-out that captured the former member.
  await publishWorkspaceChange(
    env.DB,
    sockets,
    chatChannelChanged(general),
    pilot.accountId,
  );
  expect((await send(pilotHistory, "Still a member here", owner)).status).toBe(
    201,
  );
  await awaitDeliveries();
  expect(pilotSocket.send.mock.calls).toEqual([
    [chatMembershipsChanged],
    [chatChannelChanged(pilotGeneral)],
  ]);
  expect(pilotSocket.close).not.toHaveBeenCalled();
  expect(otherSocket.send).not.toHaveBeenCalled();
  expect((await call(teamApi(first.id), undefined, pilot.cookie)).status).toBe(
    404,
  );
  expect(await detail(first.id, owner)).toMatchObject({
    members: [{ email, role: "owner" }],
    invitations: [],
  });
  const freshSession = cookies(await signIn(pilot.newPassword, pilot.address));
  expect(freshSession).toBeTruthy();
  expect((await list(freshSession)).teams).toEqual([second]);
  expect(
    await (await call(tasksApi, undefined, freshSession)).json(),
  ).toMatchObject({
    tasks: [{ id: taskId, title: "Private task" }],
  });
  expect((await call(fileApi(fileId), undefined, freshSession)).status).toBe(
    200,
  );
  expect(
    await (await call(linksPath, undefined, freshSession)).json(),
  ).toMatchObject([{ url }]);

  expect((await invite(first.id, pilot.address, owner)).status).toBe(201);
  expect((await accept(pending[0]!.id, freshSession)).status).toBe(404);
  expect((await list(freshSession)).invitations[0]?.id).not.toBe(
    pending[0]!.id,
  );
}, 15_000);
