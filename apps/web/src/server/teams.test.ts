import { expect, it, vi } from "@effect/vitest";
import { linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  invitationsPath,
  redeemInvitationPath,
  usersPath,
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
  teamMembersApi,
  teamsApi,
} from "../teams-contract.ts";
import {
  acceptWorkspaceInvitationApi,
  workspaceApi,
  workspaceInvitationsApi,
  WorkspaceList,
  workspacesApi,
} from "../workspaces-contract.ts";
import {
  itemSourcesChanged,
  workspaceEventsPath,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import { publishWorkspaceChange, socketSession } from "./workspace-events.ts";
import {
  email,
  invitePilot,
  password,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("lets only the team owner add an active account and atomically activates pending invitations", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite);
  const { call, signIn, cookies, messages } = fixture;
  const admin = cookies(await signIn(password));
  const ownerEmail = "team-owner@example.net";
  const memberEmail = "direct-member@example.net";
  const inviteeEmail = "invitee@example.net";
  screenPilotPasswords();
  try {
    for (const email of [ownerEmail, memberEmail, inviteeEmail])
      expect(
        (await call(usersPath, { email, newPassword: pilotPassword }, admin))
          .status,
      ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const owner = cookies(await signIn(pilotPassword, ownerEmail));
  const member = cookies(await signIn(pilotPassword, memberEmail));
  const invitee = cookies(await signIn(pilotPassword, inviteeEmail));
  const inactiveEmail = "inactive@example.net";
  await invitePilot({ ...fixture, session: admin }, inactiveEmail);

  expect((await call(teamsApi, { name: "Direct access" }, owner)).status).toBe(
    201,
  );
  const list = async (session: string): Promise<typeof TeamList.Type> => {
    const response = await call(teamsApi, undefined, session);
    expect(response.status).toBe(200);
    return response.json();
  };
  const [team] = (await list(owner)).teams;
  const path = teamMembersApi(team!.id);
  const add = (email: string, cookie?: string, origin?: string) =>
    call(path, { email }, cookie, origin);
  const detail = async (session: string): Promise<typeof TeamDetail.Type> => {
    const response = await call(teamApi(team!.id), undefined, session);
    expect(response.status).toBe(200);
    return response.json();
  };

  expect((await add(memberEmail)).status).toBe(401);
  expect((await add(memberEmail, admin)).status).toBe(404);
  expect((await add(memberEmail, owner, "https://other.example")).status).toBe(
    403,
  );
  expect((await add("invalid", owner)).status).toBe(400);
  for (const address of ["direct-member+alias@example.net", inactiveEmail]) {
    const unavailable = await add(address, owner);
    expect(unavailable.status).toBe(404);
    expect(await unavailable.json()).toEqual({
      error: "No active Orumai account uses that sign-in email.",
    });
  }
  const self = await add(ownerEmail.toUpperCase(), owner);
  expect(self.status).toBe(409);
  expect(await self.json()).toEqual({ error: "You already own this team." });

  const concurrentAdd = async (email: string) => {
    const responses = await Promise.all([
      add(`  ${email.toUpperCase()}  `, owner),
      add(email, owner),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    const duplicate = responses.find(({ status }) => status === 409);
    expect(await duplicate?.json()).toEqual({
      error: "This account is already a member.",
    });
  };

  await concurrentAdd(memberEmail);
  const membership = { ...team!, role: "member" };
  expect(await list(member)).toEqual({ teams: [membership], invitations: [] });
  expect(await detail(member)).toEqual({
    ...membership,
    revision: 0,
    members: [],
    invitations: [],
  });
  expect((await add(inviteeEmail, member)).status).toBe(403);
  expect(await list(invitee)).toEqual({ teams: [], invitations: [] });
  expect((await detail(owner)).invitations).toEqual([]);

  expect(
    (await call(teamInvitationsApi(team!.id), { email: inviteeEmail }, owner))
      .status,
  ).toBe(201);
  expect(await list(invitee)).toMatchObject({
    teams: [],
    invitations: [{ name: team!.name }],
  });
  expect((await detail(owner)).invitations).toMatchObject([
    { email: inviteeEmail },
  ]);
  await concurrentAdd(inviteeEmail);
  expect(await list(invitee)).toEqual({ teams: [membership], invitations: [] });
  expect(await detail(owner)).toMatchObject({
    members: [
      { email: ownerEmail, role: "owner" },
      { email: memberEmail, role: "member" },
      { email: inviteeEmail, role: "member" },
    ],
    invitations: [],
  });
  expect(messages).toHaveLength(1);
}, 15_000);

it("lets a regular workspace owner rename a workspace without changing its memberships or invitations", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, signIn, cookies, origin } = await setupWorker(sqlite);
  const admin = cookies(await signIn(password));
  const regularAccount = async (email: string) => {
    vi.stubGlobal("fetch", async () => new Response(""));
    try {
      const response = await call(
        usersPath,
        { email, newPassword: pilotPassword },
        admin,
      );
      expect(response.status).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    const session = cookies(await signIn(pilotPassword, email));
    expect(session).toBeTruthy();
    return { email, session };
  };
  const owner = await regularAccount("team-owner@example.net");
  const member = await regularAccount("team-member@example.net");
  const invitee = await regularAccount("team-invitee@example.net");
  const list = async (session: string): Promise<typeof WorkspaceList.Type> => {
    const response = await call(workspacesApi, undefined, session);
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(
    (await call(workspacesApi, { name: "Original" }, owner.session)).status,
  ).toBe(201);
  const [workspace] = (await list(owner.session)).workspaces;
  expect(workspace).toMatchObject({ name: "Original", role: "owner" });
  const path = workspaceApi(workspace!.id);
  const invite = (email: string) =>
    call(workspaceInvitationsApi(workspace!.id), { email }, owner.session);
  const accept = (id: string, session: string) =>
    call(acceptWorkspaceInvitationApi(id), {}, session);

  expect((await invite(member.email)).status).toBe(201);
  const [memberInvitation] = (await list(member.session)).invitations;
  expect((await accept(memberInvitation!.id, member.session)).status).toBe(204);
  expect((await invite(invitee.email)).status).toBe(201);
  const [pendingInvitation] = (await list(invitee.session)).invitations;
  expect(pendingInvitation).toMatchObject({ name: "Original" });

  const rename = (
    name: string,
    cookie: string,
    requestOrigin = origin,
    revision = 0,
  ) =>
    request(path, {
      method: "PATCH",
      headers: {
        cookie,
        origin: requestOrigin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ name, revision }),
    });
  for (const session of [invitee.session, admin]) {
    const detail = await call(path, undefined, session);
    const response = await rename("Forbidden", session);
    expect(response.status).toBe(404);
    expect(response.status).toBe(detail.status);
    expect(await response.json()).toEqual(await detail.json());
  }
  const denied = await rename("Forbidden", member.session);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({
    error: "Only the workspace owner can rename this workspace.",
  });
  expect(
    (await rename("Cross-origin", owner.session, "https://other.example"))
      .status,
  ).toBe(403);
  for (const name of ["", "  ", "x".repeat(101)]) {
    const response = await rename(name, owner.session);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Enter a workspace name." });
  }
  expect((await list(owner.session)).workspaces).toEqual([workspace]);

  const response = await rename("  Renamed workspace  ", owner.session);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    name: "Renamed workspace",
    revision: 1,
  });
  expect((await rename("Stale name", owner.session)).status).toBe(409);
  expect((await rename("Original", owner.session, origin, 1)).status).toBe(200);
  expect((await rename("Stale after reverting", owner.session)).status).toBe(
    409,
  );
  expect(
    (await rename("Renamed workspace", owner.session, origin, 2)).status,
  ).toBe(200);
  const renamedWorkspace = { ...workspace, name: "Renamed workspace" };
  const renamedMembership = { ...renamedWorkspace, role: "member" };
  expect((await list(owner.session)).workspaces).toEqual([renamedWorkspace]);
  expect(
    await (await call(path, undefined, owner.session)).json(),
  ).toMatchObject({
    ...renamedWorkspace,
    revision: 3,
    members: [
      { email: owner.email, role: "owner" },
      { email: member.email, role: "member" },
    ],
    invitations: [{ id: pendingInvitation!.id, email: invitee.email }],
  });
  expect((await list(member.session)).workspaces).toEqual([renamedMembership]);
  expect(
    await (await call(path, undefined, member.session)).json(),
  ).toMatchObject(renamedMembership);
  expect((await list(invitee.session)).invitations).toEqual([
    { id: pendingInvitation!.id, name: renamedWorkspace.name },
  ]);
  expect((await accept(pendingInvitation!.id, member.session)).status).toBe(
    404,
  );
  expect((await accept(pendingInvitation!.id, invitee.session)).status).toBe(
    204,
  );
  expect(await list(invitee.session)).toMatchObject({
    workspaces: [renamedMembership],
    invitations: [],
  });
  const legacyDetail = await call(
    teamApi(workspace!.id),
    undefined,
    owner.session,
  );
  const canonicalDetail = await call(path, undefined, owner.session);
  const legacy: typeof TeamDetail.Type = await legacyDetail.json();
  expect(await canonicalDetail.json()).toEqual({
    ...legacy,
    membershipOpen: true,
    members: legacy.members.map((member) =>
      member.role === "member" ? { ...member, active: true } : member,
    ),
  });
}, 15_000);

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
    [itemSourcesChanged],
    [JSON.stringify({ type: "items.access-changed", workspaceId: first.id })],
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
