import { expect, it, vi } from "@effect/vitest";
import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { Database } from "bun:sqlite";
import { Effect } from "effect";
import { usersPath } from "../account-invitation-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import { projectChatClaimApi } from "../project-chat-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import {
  acceptWorkspaceInvitationApi,
  workspaceApi,
  workspaceIdHeader,
  workspaceInvitationsApi,
  workspaceMemberApi,
  workspacesApi,
  type WorkspaceList,
} from "../workspaces-contract.ts";
import { sessionCookieName } from "./auth.ts";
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
      memberId,
      Bun.CryptoHasher.hash("sha256", token, "hex"),
      Date.now(),
      JSON.stringify(taskRunnerScopes),
    ],
  );
  const bearer = { authorization: `Bearer ${token}` };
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
