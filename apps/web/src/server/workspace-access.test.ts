import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { expect, it, vi } from "@effect/vitest";
import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { digestSecret, extensionAccessPath } from "@orumai/core/extension-auth";
import {
  linkDestinationPath,
  linksPath,
  linksWriteScope,
} from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Effect } from "effect";
import { usersPath } from "../account-invitation-contract.ts";
import {
  creationAudienceHeader,
  creationDestinationsApi,
  type CreationWorkspace,
} from "../creation-destination.ts";
import {
  itemChangesApi,
  itemCursor,
  itemReadHeaders,
  itemSourcesApi,
  itemsAccountHeader,
  itemsFormatHeader,
  workspaceDirectoryItemsFormat,
  type ItemSources,
} from "../item-sync-contract.ts";
import { projectChatClaimApi } from "../project-chat-contract.ts";
import { workspaceItemApi } from "../search-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import { teamApi } from "../teams-contract.ts";
import {
  acceptWorkspaceInvitationApi,
  initialWorkspaceSharingApi,
  leaveWorkspaceApi,
  transferWorkspaceApi,
  workspaceApi,
  workspaceIdHeader,
  workspaceInvitationsApi,
  workspaceMemberApi,
  workspaceMembersApi,
  workspacesApi,
  type WorkspaceDetail,
  type WorkspaceList,
} from "../workspaces-contract.ts";
import { sessionCookieName } from "./auth.ts";
import { deleteAccount } from "./account-deletion.ts";
import {
  resolveWorkspaceAccess,
  workspaceAccessGuard,
  type WorkspaceContext,
} from "./workspace-access.ts";
import {
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";

const cliBearer = (
  sqlite: Database,
  accountId: string,
  scopes: readonly string[],
) => {
  const token =
    "one_" +
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      "base64url",
    );
  sqlite.run(
    `INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes)
      VALUES (?, ?, 'Workspace access fixture', ?, ?, ?)`,
    [
      crypto.randomUUID(),
      accountId,
      Bun.CryptoHasher.hash("sha256", token, "hex"),
      Date.now(),
      JSON.stringify(scopes),
    ],
  );
  return { authorization: `Bearer ${token}` };
};

const runnerBearer = (sqlite: Database, accountId: string) =>
  cliBearer(sqlite, accountId, taskRunnerScopes);

it("keeps actor, workspace, and privilege independent through membership changes", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, signIn, cookies, origin, env } =
    await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  screenPilotPasswords();
  try {
    expect(
      (
        await call(
          usersPath,
          { email: pilotEmail, newPassword: pilotPassword },
          owner,
        )
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const member = cookies(await signIn(pilotPassword, pilotEmail));
  const list = async (cookie: string): Promise<typeof WorkspaceList.Type> => {
    const response = await call(workspacesApi, undefined, cookie);
    expect(response.status).toBe(200);
    return response.json();
  };
  const ownerInitial = (await list(owner)).initialWorkspace!.id;
  const memberInitial = (await list(member)).initialWorkspace!.id;
  expect(memberInitial).not.toBe(ownerInitial);
  const memberId = sqlite
    .query<{ account_id: string }, [string]>(
      "SELECT account_id FROM account_initial_workspaces WHERE workspace_id = ?",
    )
    .get(memberInitial)!.account_id;
  const ownerActor = workspaceActorFixture(sqlite, "owner");
  const memberActor = workspaceActorFixture(sqlite, memberId);
  const resolve = (
    actor: typeof memberActor,
    workspaceId: string | null,
    operation: Parameters<typeof resolveWorkspaceAccess>[3],
  ) =>
    Effect.runPromise(
      resolveWorkspaceAccess(env.DB, actor, workspaceId, operation),
    );
  const first = await resolve(ownerActor, null, "item-read");
  const second = await resolve(memberActor, null, "item-write");
  expect(first).toMatchObject({
    context: { actor: ownerActor, workspaceId: ownerInitial },
    allowed: true,
  });
  expect(second).toMatchObject({
    context: { actor: memberActor, workspaceId: memberInitial },
    allowed: true,
  });

  expect(
    (await call(workspacesApi, { name: "Shared roster" }, owner)).status,
  ).toBe(201);
  const [shared] = (await list(owner)).workspaces;
  const path = workspaceApi(shared!.id);
  const read = (
    path: string,
    cookie?: string,
    headers?: Record<string, string>,
  ) =>
    request(path, { headers: { ...headers, ...(cookie ? { cookie } : {}) } });
  const rename = (cookie: string, headers?: Record<string, string>) =>
    request(path, {
      method: "PATCH",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...headers,
      },
      body: JSON.stringify({ name: "Updated roster", revision: 0 }),
    });
  expect((await read(path)).status).toBe(401);
  expect((await read(path, `${sessionCookieName}=forged`)).status).toBe(401);
  expect((await read(path, member)).status).toBe(404);
  expect((await read(workspaceApi(ownerInitial), member)).status).toBe(404);
  expect((await read(workspaceApi("invalid"), member)).status).toBe(404);
  expect((await read(workspaceApi(crypto.randomUUID()), member)).status).toBe(
    404,
  );
  for (const id of ["", "invalid", ownerInitial]) {
    expect(
      (
        await read(workspaceApi(memberInitial), member, {
          [workspaceIdHeader]: id,
        })
      ).status,
    ).toBe(404);
  }
  expect(
    (
      await read(workspaceApi(memberInitial), member, {
        [workspaceIdHeader]: memberInitial,
      })
    ).status,
  ).toBe(200);
  await expect(resolve(memberActor, "", "item-read")).rejects.toMatchObject({
    _tag: "WorkspaceNotFound",
  });
  await expect(
    resolve(memberActor, ownerInitial, "item-read"),
  ).rejects.toMatchObject({ _tag: "WorkspaceNotFound" });
  await expect(
    resolve({ ...memberActor, accountId: "owner" }, null, "metadata"),
  ).rejects.toMatchObject({ _tag: "WorkspaceNotFound" });
  expect(
    (await read(path, owner, { [itemsAccountHeader]: memberId })).status,
  ).toBe(403);
  expect((await rename(owner, { [itemsAccountHeader]: memberId })).status).toBe(
    403,
  );

  const invite = () =>
    call(workspaceInvitationsApi(shared!.id), { email: pilotEmail }, owner);
  expect((await invite()).status).toBe(201);
  expect((await read(path, member)).status).toBe(404);
  await expect(
    resolve(memberActor, shared!.id, "item-write"),
  ).rejects.toMatchObject({ _tag: "WorkspaceNotFound" });
  const accept = async () => {
    const [pending] = (await list(member)).invitations;
    expect(
      (await call(acceptWorkspaceInvitationApi(pending!.id), {}, member))
        .status,
    ).toBe(204);
  };
  await accept();
  const metadata = await read(path, member, {
    [workspaceIdHeader]: shared!.id,
  });
  expect(metadata.status).toBe(200);
  expect(await metadata.json()).toMatchObject({
    id: shared!.id,
    role: "member",
    members: [],
  });
  const { context } = await resolve(memberActor, shared!.id, "metadata");
  expect(context).toEqual({ actor: memberActor, workspaceId: shared!.id });
  for (const operation of [
    "manage",
    "item-read",
    "item-write",
    "privileged",
  ] as const)
    expect((await resolve(memberActor, shared!.id, operation)).allowed).toBe(
      false,
    );
  expect((await resolve(ownerActor, shared!.id, "item-write")).allowed).toBe(
    false,
  );
  expect(
    (await resolve(memberActor, null, "item-read")).context.workspaceId,
  ).toBe(memberInitial);
  expect((await rename(member)).status).toBe(403);
  expect((await rename(owner)).status).toBe(200);
  expect((await rename(owner)).status).toBe(409);
  expect((await call(usersPath, undefined, member)).status).toBe(403);

  const bearer = runnerBearer(sqlite, memberId);
  expect((await read(path, undefined, bearer)).status).toBe(401);
  expect(
    (
      await request(projectChatClaimApi, {
        method: "POST",
        headers: { ...bearer, "content-type": "application/json" },
        body: "{}",
      })
    ).status,
  ).toBe(403);

  const taskId = crypto.randomUUID();
  expect(
    (await call(tasksApi, { id: taskId, title: "Private task" }, member))
      .status,
  ).toBe(201);
  expect(await (await read(tasksApi, member)).json()).toMatchObject({
    tasks: [{ id: taskId }],
  });
  expect(await (await read(tasksApi, owner)).json()).toMatchObject({
    tasks: [],
  });
  expect(
    (await read(tasksApi, member, { [workspaceIdHeader]: shared!.id })).status,
  ).toBe(400);
  expect(
    (
      await request(tasksApi, {
        method: "POST",
        headers: {
          cookie: member,
          origin,
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
          [workspaceIdHeader]: shared!.id,
        },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          title: "Cannot fall back",
        }),
      })
    ).status,
  ).toBe(400);

  const canReadMetadata = async (current: WorkspaceContext) => {
    const guard = workspaceAccessGuard(current, "metadata");
    return env.DB.prepare(`SELECT 1 WHERE ${guard.sql}`)
      .bind(...guard.bindings)
      .first();
  };
  expect(await canReadMetadata(context)).not.toBeNull();
  expect(
    (
      await request(workspaceMemberApi(shared!.id, memberId), {
        method: "DELETE",
        headers: { cookie: owner, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  expect(await canReadMetadata(context)).toBeNull();
  expect((await read(path, member)).status).toBe(404);
  expect((await invite()).status).toBe(201);
  await accept();
  sqlite.run("UPDATE accounts SET active = 0 WHERE id = ?", [memberId]);
  expect((await read(path, member)).status).toBe(401);
  expect(await canReadMetadata(context)).toBeNull();
  await expect(resolve(memberActor, null, "item-read")).rejects.toMatchObject({
    _tag: "WorkspaceNotFound",
  });

  // Revoke the owner's session after the route check and before SQLite prepares the write.
  const prepare = env.DB.prepare.bind(env.DB);
  const intercept = vi
    .spyOn(env.DB, "prepare")
    .mockImplementation((sql: string) => {
      if (sql.startsWith("UPDATE teams SET name"))
        sqlite.run("DELETE FROM oneapp_auth_sessions WHERE session_id = ?", [
          ownerActor.sessionId,
        ]);
      return prepare(sql);
    });
  try {
    expect((await rename(owner)).status).toBe(404);
  } finally {
    intercept.mockRestore();
  }
  expect(
    sqlite
      .query("SELECT name_revision FROM teams WHERE id = ?")
      .get(shared!.id),
  ).toEqual({ name_revision: 1 });
  expect((await read(path, owner)).status).toBe(401);
}, 15_000);

it("serializes transfer against departure and keeps legacy calls on their own account", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, signIn, cookies, origin, env } =
    await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  screenPilotPasswords();
  try {
    expect(
      (
        await call(
          usersPath,
          { email: pilotEmail, newPassword: pilotPassword },
          owner,
        )
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const member = cookies(await signIn(pilotPassword, pilotEmail));
  const list = async (cookie: string): Promise<typeof WorkspaceList.Type> =>
    (await call(workspacesApi, undefined, cookie)).json();
  const ownerInitial = (await list(owner)).initialWorkspace!;
  const memberInitial = (await list(member)).initialWorkspace!;
  const accountId = sqlite
    .query<{ account_id: string }, [string]>(
      "SELECT account_id FROM account_initial_workspaces WHERE workspace_id = ?",
    )
    .get(memberInitial.id)!.account_id;
  expect(
    (await call(workspacesApi, { name: "Team workspace" }, owner)).status,
  ).toBe(201);
  const [shared] = (await list(owner)).workspaces;
  const workspaceId = shared!.id;
  const transfer = (overrides = {}, cookie = owner, id = workspaceId) =>
    call(
      transferWorkspaceApi(id),
      { accountId, email: pilotEmail, revision: 0, ...overrides },
      cookie,
    );
  const remove = (path: string, cookie: string) =>
    request(path, {
      method: "DELETE",
      headers: { origin, cookie, "x-effect-auth-csrf": "1" },
    });
  const members = () =>
    sqlite
      .query(
        "SELECT account_id, accepted_at FROM team_memberships WHERE team_id = ?",
      )
      .all(workspaceId);

  expect((await transfer({}, owner, ownerInitial.id)).status).toBe(409);
  expect((await remove(leaveWorkspaceApi(workspaceId), owner)).status).toBe(
    409,
  );
  expect(
    (await remove(workspaceMemberApi(workspaceId, "owner"), owner)).status,
  ).toBe(409);
  expect((await transfer({ accountId: "unknown" })).status).toBe(409);
  expect(members()).toEqual([]);
  expect(
    (
      await call(
        workspaceInvitationsApi(workspaceId),
        { email: pilotEmail },
        owner,
      )
    ).status,
  ).toBe(201);
  expect((await transfer()).status).toBe(409);
  const [pending] = (await list(member)).invitations;
  expect(
    (await call(acceptWorkspaceInvitationApi(pending!.id), {}, member)).status,
  ).toBe(204);

  expect((await transfer({}, member)).status).toBe(403);
  expect((await transfer({ email: "old@example.net" })).status).toBe(409);
  expect((await transfer({ revision: 1 })).status).toBe(409);
  sqlite.run("UPDATE accounts SET active = 0 WHERE id = ?", [accountId]);
  expect((await transfer()).status).toBe(409);
  sqlite.run("UPDATE accounts SET active = 1 WHERE id = ?", [accountId]);
  const started = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const batch = env.DB.batch.bind(env.DB);
  const intercept = vi
    .spyOn(env.DB, "batch")
    .mockImplementationOnce(async <A>(statements: D1PreparedStatement[]) => {
      started.resolve();
      await released.promise;
      return batch<A>(statements);
    });
  const delayed = transfer();
  try {
    await started.promise;
    expect(
      (await remove(workspaceMemberApi(workspaceId, accountId), owner)).status,
    ).toBe(204);
  } finally {
    released.resolve();
    intercept.mockRestore();
  }
  expect((await delayed).status).toBe(409);
  expect(members()).toEqual([]);
  expect((await list(owner)).workspaces).toEqual([shared]);

  expect(
    (await call(workspaceMembersApi(workspaceId), { email: pilotEmail }, owner))
      .status,
  ).toBe(201);
  const sources = async (
    cookie: string,
    account: string,
  ): Promise<typeof ItemSources.Type> => {
    const response = await request(itemSourcesApi, {
      headers: { cookie, [itemsAccountHeader]: account },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const priorSources = await sources(owner, "owner");
  const prior = priorSources.find(
    (source) => source.workspaceId === workspaceId,
  )!;
  expect((await transfer()).status).toBe(204);
  expect((await transfer()).status).toBe(403);
  expect(
    (await remove(workspaceMemberApi(workspaceId, accountId), owner)).status,
  ).toBe(403);
  expect((await remove(leaveWorkspaceApi(workspaceId), member)).status).toBe(
    409,
  );
  expect(members()).toEqual([expect.objectContaining({ account_id: "owner" })]);
  expect(await list(owner)).toMatchObject({
    initialWorkspace: ownerInitial,
    workspaces: [{ id: workspaceId, role: "member" }],
  });
  expect(await list(member)).toMatchObject({
    initialWorkspace: memberInitial,
    workspaces: [{ id: workspaceId, role: "owner" }],
  });
  expect(await sources(owner, "owner")).toContainEqual(
    expect.objectContaining({
      workspaceId,
      writable: false,
      accessRevision: expect.not.stringMatching(prior.accessRevision),
    }),
  );
  expect(
    (
      await request(teamApi(workspaceId), {
        method: "PATCH",
        headers: {
          origin,
          cookie: owner,
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify({ name: "Stale rename", revision: 0 }),
      })
    ).status,
  ).toBe(403);
  expect((await call(usersPath, undefined, member)).status).toBe(403);
  expect(
    (
      await request(projectChatClaimApi, {
        method: "POST",
        headers: {
          ...runnerBearer(sqlite, accountId),
          "content-type": "application/json",
        },
        body: "{}",
      })
    ).status,
  ).toBe(403);
  const capture = async (cookie: string) =>
    (await call(creationDestinationsApi, undefined, cookie)).json();
  expect(await capture(member)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: memberInitial.id,
        initial: true,
        audience: "[]",
      }),
      expect.objectContaining({
        id: workspaceId,
        initial: false,
        audience: expect.not.stringMatching(/^\[\]$/u),
      }),
    ]),
  );
  expect((await remove(leaveWorkspaceApi(workspaceId), owner)).status).toBe(
    204,
  );
  expect((await remove(leaveWorkspaceApi(workspaceId), owner)).status).toBe(
    404,
  );
  expect(await sources(owner, "owner")).toEqual([
    expect.objectContaining({ workspaceId: ownerInitial.id, initial: true }),
  ]);
  expect((await list(member)).workspaces).toEqual([
    { ...shared, role: "owner" },
  ]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
}, 15_000);

it("shares an empty area of a populated initial workspace while legacy capture stays private", async () => {
  using sqlite = new Database(":memory:");
  const {
    applyRemainingMigrations,
    call,
    request,
    signIn,
    cookies,
    origin,
    env,
  } = await setupWorker(sqlite, undefined, "initial_workspace_sharing");
  const owner = cookies(await signIn(password));
  const outsiderEmail = "outsider@example.net";
  screenPilotPasswords();
  try {
    for (const email of [pilotEmail, outsiderEmail])
      expect(
        (await call(usersPath, { email, newPassword: pilotPassword }, owner))
          .status,
      ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const member = cookies(await signIn(pilotPassword, pilotEmail));
  const outsider = cookies(await signIn(pilotPassword, outsiderEmail));
  const accountId = (email: string) =>
    sqlite
      .query<
        { subject_id: string },
        [string]
      >("SELECT subject_id FROM oneapp_auth_identifiers WHERE value = ? AND namespace = 'email'")
      .get(email)!.subject_id;
  const memberId = accountId(pilotEmail);
  const outsiderId = accountId(outsiderEmail);
  const list = async (cookie: string): Promise<typeof WorkspaceList.Type> =>
    (await call(workspacesApi, undefined, cookie)).json();
  const initial = (await list(owner)).initialWorkspace!.id;
  const privateTask = crypto.randomUUID();
  expect(
    (
      await call(
        tasksApi,
        { id: privateTask, title: "Private task before migration" },
        owner,
      )
    ).status,
  ).toBe(201);
  const contact = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO people (id, directory_owner_id, name, kind, revision) VALUES (?, 'owner', 'Private contact', 'person', ?)",
    [contact, crypto.randomUUID()],
  );
  const privateRows = () =>
    sqlite
      .query("SELECT * FROM workspace_items WHERE workspace_id = ? ORDER BY id")
      .all(initial);
  const original = privateRows();
  await applyRemainingMigrations();
  expect(privateRows()).toEqual(original);
  expect((await list(owner)).workspaces).toEqual([]);
  const sharing = initialWorkspaceSharingApi(initial);
  const confirmation = {
    name: "Workspace collaboration",
    confirmPrivateCapture: true,
  };
  expect((await call(sharing, { name: confirmation.name }, owner)).status).toBe(
    400,
  );
  expect((await call(sharing, confirmation, member)).status).toBe(404);
  expect((await call(sharing, confirmation, outsider)).status).toBe(404);
  expect((await call(sharing, confirmation, owner)).status).toBe(201);
  expect((await call(sharing, confirmation, owner)).status).toBe(409);
  const detail: typeof WorkspaceDetail.Type = await (
    await call(workspaceApi(initial), undefined, owner)
  ).json();
  const shared = detail.sharedArea!.id;
  expect(detail).toMatchObject({
    membershipOpen: false,
    privateItemCount: original.length,
    sharedArea: { name: confirmation.name },
  });
  expect((await list(owner)).workspaces.map(({ id }) => id)).toEqual([shared]);
  expect((await list(member)).workspaces).toEqual([]);
  expect(privateRows()).toEqual(original);
  expect(
    sqlite
      .query("SELECT * FROM workspace_items WHERE workspace_id = ?")
      .all(shared),
  ).toEqual([]);

  const consent = { email: pilotEmail, confirmSharedContent: true };
  expect(
    (await call(workspaceMembersApi(initial), consent, owner)).status,
  ).toBe(403);
  expect(
    (await call(workspaceInvitationsApi(shared), consent, owner)).status,
  ).toBe(201);
  const [invitation] = (await list(member)).invitations;
  expect(invitation).toMatchObject({
    name: confirmation.name,
    sharesContent: true,
  });
  expect((await call(workspaceApi(shared), undefined, member)).status).toBe(
    404,
  );
  expect(
    (
      await call(
        acceptWorkspaceInvitationApi(invitation!.id),
        consent,
        outsider,
      )
    ).status,
  ).toBe(404);
  expect(
    (await call(acceptWorkspaceInvitationApi(invitation!.id), {}, member))
      .status,
  ).toBe(409);
  expect(
    (await call(acceptWorkspaceInvitationApi(invitation!.id), consent, member))
      .status,
  ).toBe(204);
  expect(
    (
      await call(
        workspaceMembersApi(shared),
        { ...consent, email: outsiderEmail },
        member,
      )
    ).status,
  ).toBe(403);

  const viewTask = (workspace: string, id: string, cookie: string) =>
    request(workspaceItemApi(workspace, id), {
      headers: { cookie, ...itemReadHeaders },
    });
  expect((await viewTask(initial, privateTask, owner)).status).toBe(200);
  expect((await viewTask(initial, contact, owner)).status).toBe(200);
  for (const id of [privateTask, contact]) {
    expect((await viewTask(initial, id, member)).status).toBe(404);
    expect((await viewTask(shared, id, member)).status).toBe(404);
  }

  const capture = await call(creationDestinationsApi, undefined, owner);
  const destinations = (await capture.json()) as CreationWorkspace[];
  const audience = destinations.find(({ id }) => id === shared)!.audience;
  expect(audience).not.toBe("[]");
  expect(destinations.find(({ id }) => id === initial)?.audience).toBe("[]");
  const sharedTask = crypto.randomUUID();
  const createTask = (headers: Record<string, string>) =>
    request(tasksApi, {
      method: "POST",
      headers: {
        cookie: owner,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ id: sharedTask, title: "Explicit shared task" }),
    });
  expect((await createTask({ [workspaceIdHeader]: shared })).status).toBe(400);
  expect(
    (
      await createTask({
        [workspaceIdHeader]: shared,
        [creationAudienceHeader]: audience,
      })
    ).status,
  ).toBe(201);
  expect((await viewTask(shared, sharedTask, member)).status).toBe(200);
  expect((await viewTask(shared, sharedTask, outsider)).status).toBe(404);

  const extensionSecret = `one_ext_${"b".repeat(43)}`;
  expect(
    (
      await call(
        extensionAccessPath,
        {
          id: crypto.randomUUID(),
          digest: await digestSecret(extensionSecret),
        },
        owner,
      )
    ).status,
  ).toBe(204);
  const extension = { authorization: `Bearer ${extensionSecret}` };
  const cli = cliBearer(sqlite, "owner", [linksWriteScope]);
  expect(
    await (await request(linkDestinationPath, { headers: extension })).json(),
  ).toEqual({ workspaceId: initial });
  const saveLink = (
    url: string,
    headers: Record<string, string>,
    workspaceId?: string,
  ) =>
    request(linksPath, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ url: `https://example.net/${url}`, workspaceId }),
    });
  expect((await saveLink("legacy-extension", extension)).status).toBe(201);
  expect((await saveLink("extension", extension, initial)).status).toBe(201);
  expect((await saveLink("cli", cli)).status).toBe(201);
  expect((await saveLink("wrong-destination", cli, shared)).status).toBe(422);
  expect(
    (await call(linksPath, { url: "https://example.net/old-browser" }, owner))
      .status,
  ).toBe(201);
  expect(
    sqlite
      .query(
        "SELECT url FROM workspace_links WHERE workspace_id = ? ORDER BY url",
      )
      .all(initial),
  ).toEqual(
    ["cli", "extension", "legacy-extension", "old-browser"].map((path) => ({
      url: `https://example.net/${path}`,
    })),
  );
  expect(
    sqlite
      .query("SELECT url FROM workspace_links WHERE workspace_id = ?")
      .all(shared),
  ).toEqual([]);
  expect((await call(usersPath, undefined, member)).status).toBe(403);
  const claim = (headers: Record<string, string>) =>
    request(projectChatClaimApi, {
      method: "POST",
      headers: {
        ...runnerBearer(sqlite, memberId),
        "content-type": "application/json",
        ...headers,
      },
      body: "{}",
    });
  expect((await claim({ [workspaceIdHeader]: shared })).status).toBe(400);
  expect((await claim({})).status).toBe(403);

  expect(
    (
      await call(
        transferWorkspaceApi(shared),
        {
          accountId: memberId,
          email: pilotEmail,
          revision: 0,
          confirmSharedContent: true,
        },
        owner,
      )
    ).status,
  ).toBe(409);
  // The previous Worker's ownership and initial membership writes remain guarded.
  expect(() =>
    sqlite.run("UPDATE teams SET owner_id = ? WHERE id = ?", [
      memberId,
      shared,
    ]),
  ).toThrow(/ownership is immutable/);
  expect(() =>
    sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, 1)", [
      initial,
      memberId,
      crypto.randomUUID(),
    ]),
  ).toThrow(/membership is unavailable/);

  const sources = await request(itemSourcesApi, {
    headers: { cookie: member, [itemsAccountHeader]: memberId },
  });
  expect(sources.status).toBe(200);
  const inventory: typeof ItemSources.Type = await sources.json();
  const source = inventory.find(({ workspaceId }) => workspaceId === shared)!;
  const replay = () =>
    request(`${itemChangesApi}?after=${itemCursor(source, 0)}`, {
      headers: {
        cookie: member,
        [itemsAccountHeader]: memberId,
        [workspaceIdHeader]: shared,
        [itemsFormatHeader]: workspaceDirectoryItemsFormat,
      },
    });
  const page = await replay();
  expect(page.status).toBe(200);
  const { changes } = (await page.json()) as { changes: { id: string }[] };
  expect([...new Set(changes.map(({ id }) => id))]).toEqual([sharedTask]);
  expect(
    (
      await request(workspaceMemberApi(shared, memberId), {
        method: "DELETE",
        headers: { cookie: owner, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  expect((await replay()).status).toBe(404);

  expect((await call(workspaceMembersApi(shared), consent, owner)).status).toBe(
    201,
  );
  expect((await viewTask(shared, sharedTask, member)).status).toBe(200);
  // The documented rollback revokes only shared-area grants.
  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id <> 'owner'",
    [shared],
  );
  expect((await viewTask(shared, sharedTask, member)).status).toBe(404);
  expect((await viewTask(shared, sharedTask, owner)).status).toBe(200);
  expect(
    (
      await call(
        tasksApi,
        { id: crypto.randomUUID(), title: "Private after rollback" },
        owner,
      )
    ).status,
  ).toBe(201);

  const erase = { getByName: () => ({ eraseAccount: async () => {} }) };
  Object.assign(env, {
    FILE_UPLOADS: { list: async () => ({ objects: [], truncated: false }) },
    SAVED_LINKS: erase,
    FILES_INDEX: erase,
    TASKS_REPLICA: erase,
    INBOX_UPDATES: {
      getByName: () => ({
        disconnectAccount: async () => {},
        publish: async () => {},
      }),
    },
  });
  expect((await call(workspaceMembersApi(shared), consent, owner)).status).toBe(
    201,
  );
  const outsiderInitial = (await list(outsider)).initialWorkspace!.id;
  expect(
    (
      await call(
        initialWorkspaceSharingApi(outsiderInitial),
        confirmation,
        outsider,
      )
    ).status,
  ).toBe(201);
  const [outsiderArea] = (await list(outsider)).workspaces;
  expect(
    (await call(workspaceMembersApi(outsiderArea!.id), consent, outsider))
      .status,
  ).toBe(201);
  expect(await deleteAccount(env, outsiderId)).toBe("workspace-conflict");
  await deleteAccount(env, memberId);
  expect((await call(workspaceApi(shared), undefined, member)).status).toBe(
    401,
  );
  expect((await viewTask(shared, sharedTask, owner)).status).toBe(200);
  await deleteAccount(env, outsiderId);
  expect(sqlite.query("SELECT * FROM initial_workspace_sharing").all()).toEqual(
    [{ private_workspace_id: initial, shared_workspace_id: shared }],
  );
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
}, 15_000);
