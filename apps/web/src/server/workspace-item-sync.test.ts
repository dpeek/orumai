import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { usersPath } from "../account-invitation-contract.ts";
import {
  creationAccessHeader,
  creationAudienceHeader,
} from "../creation-destination.ts";
import { fileNameHeader, filesApi } from "../files-contract.ts";
import {
  editorHeaders,
  itemChangesApi,
  itemCursor,
  ItemPage,
  itemPageBytes,
  itemPageRecords,
  itemSourcesApi,
  ItemSources,
  itemsAccountHeader,
  itemsAccessHeader,
  itemsCursorHeader,
  itemsFormatHeader,
  itemsVersionHeader,
  workspaceItemsFormat,
  type ItemSource,
} from "../item-sync-contract.ts";
import {
  acceptWorkspaceInvitationApi,
  leaveWorkspaceApi,
  workspaceIdHeader,
  workspaceInvitationsApi,
  workspaceInvitationApi,
  workspaceMemberApi,
  workspaceMembersApi,
} from "../workspaces-contract.ts";
import { acceptTeamInvitationApi, teamMembersApi } from "../teams-contract.ts";
import { taskApi, tasksApi } from "../tasks-contract.ts";
import { taskProjectsApi } from "../task-projects-contract.ts";
import { personalViewsApi } from "../saved-views-contract.ts";
import {
  searchApi,
  workspaceFileContentApi,
  workspaceItemApi,
} from "../search-contract.ts";
import {
  itemSourcesChanged,
  scopedItemChangesParameter,
  workspaceEventsPath,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import {
  isActiveSocketSession,
  publishWorkspaceChange,
  socketSession,
} from "./workspace-events.ts";
import {
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("revokes workspace notifications, downloads and sync without ending other account access", async () => {
  using sqlite = new Database(":memory:");
  const makeSocket = (session: ReturnType<typeof socketSession>) => ({
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => session,
    send: vi.fn(),
    close: vi.fn(),
  });
  const sockets: ReturnType<typeof makeSocket>[] = [];
  const stored = new Map<string, Uint8Array<ArrayBuffer>>();
  const reading = Promise.withResolvers<void>();
  const finishRead = Promise.withResolvers<void>();
  const putting = Promise.withResolvers<void>();
  const finishPut = Promise.withResolvers<void>();
  let delayRead = false;
  let delayPut = false;
  const { call, request, cookies, signIn, origin, env, awaitDeliveries } =
    await setupWorker(sqlite, {
      INBOX_UPDATES: {
        getByName: () => ({
          fetch: async (_url: string, init: RequestInit) => {
            const session = socketSession(new Headers(init.headers));
            if (!session || !(await isActiveSocketSession(env.DB, session)))
              return new Response(null, { status: 403 });
            sockets.push(makeSocket(session));
            return new Response(null, { status: 204 });
          },
          publish: (change: WorkspaceChange, accountId: string) =>
            publishWorkspaceChange(env.DB, sockets, change, accountId),
        }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
      FILE_UPLOADS: {
        put: async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
          if (delayPut) {
            putting.resolve();
            await finishPut.promise;
          }
          stored.set(key, bytes.slice());
          return { size: bytes.length };
        },
        get: async (key: string) => {
          if (delayRead) {
            reading.resolve();
            await finishRead.promise;
          }
          const bytes = stored.get(key);
          return bytes
            ? { size: bytes.length, body: new Response(bytes).body }
            : null;
        },
      } as unknown as WorkerEnv["FILE_UPLOADS"],
    });
  const owner = cookies(await signIn(password));
  const outsiderEmail = "outsider@example.net";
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
    expect(
      (
        await call(
          usersPath,
          { email: outsiderEmail, newPassword: pilotPassword },
          owner,
        )
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const cookie = cookies(await signIn(pilotPassword, pilotEmail));
  const accountId = (email: string) =>
    sqlite
      .query<{ id: string }, [string]>(
        "SELECT subject_id AS id FROM oneapp_auth_identifiers WHERE namespace = 'email' AND value = ?",
      )
      .get(email)!.id;
  const member = accountId(pilotEmail);
  const outsider = accountId(outsiderEmail);
  const outsiderCookie = cookies(await signIn(pilotPassword, outsiderEmail));
  const connect = async (cookie: string, scoped = false) => {
    const path = scoped
      ? `${workspaceEventsPath}?${scopedItemChangesParameter}=1`
      : workspaceEventsPath;
    const response = await request(path, {
      headers: { cookie, origin, upgrade: "websocket" },
    });
    expect(response.status).toBe(204);
    return sockets.at(-1)!;
  };
  const ownerSocket = await connect(owner);
  const memberSocket = await connect(cookie);
  const scopedOwner = await connect(owner, true);
  const scopedMember = await connect(cookie, true);
  const outsiderSocket = await connect(outsiderCookie, true);
  const session = { cookie, [itemsAccountHeader]: member };
  const list = async () => {
    const response = await request(itemSourcesApi, { headers: session });
    expect(response.status).toBe(200);
    expect(response.headers.get(itemsFormatHeader)).toBe(workspaceItemsFormat);
    return Schema.decodeUnknownSync(ItemSources)(await response.json());
  };
  const [initial] = await list();
  expect(initial).toMatchObject({ initial: true });
  const workspaceId = crypto.randomUUID();
  const pending = crypto.randomUUID();
  for (const id of [workspaceId, pending])
    sqlite.run(
      "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Team', 'owner')",
      [id],
    );

  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO items VALUES (?, ?, 'task', 'Initial task', ?, 1, 1)",
    [member, id, revision],
  );
  sqlite.run("INSERT INTO tasks (account_id, item_id) VALUES (?, ?)", [
    member,
    id,
  ]);
  sqlite.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Shared task', ?, 1, 1)",
    [workspaceId, id, revision],
  );
  sqlite.run(
    "INSERT INTO workspace_tasks (workspace_id, item_id, description) VALUES (?, ?, 'Shared details')",
    [workspaceId, id],
  );
  const filler = sqlite.query("INSERT INTO workspace_tags VALUES (?, ?, ?, ?)");
  for (let n = 0; n < itemPageRecords; n++)
    filler.run(workspaceId, crypto.randomUUID(), "Tag " + n, "tag " + n);
  const tail = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO workspace_links VALUES (?, ?, 'https://example.invalid/late', 5)",
    [workspaceId, tail],
  );
  sqlite.run(
    "INSERT INTO team_memberships VALUES (?, ?, ?, 1), (?, ?, ?, NULL)",
    [
      workspaceId,
      member,
      crypto.randomUUID(),
      pending,
      member,
      crypto.randomUUID(),
    ],
  );
  const grant = (workspace: string) =>
    sqlite.run(
      "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, ?)",
      [workspace, member],
    );
  grant(pending);
  expect(await list()).toEqual([initial]);
  grant(workspaceId);
  const [, shared] = await list();
  expect(shared).toMatchObject({ workspaceId, initial: false });
  sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, NULL)", [
    workspaceId,
    outsider,
    crypto.randomUUID(),
  ]);
  sqlite.run(
    "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, ?)",
    [workspaceId, outsider],
  );
  const detailApi = workspaceItemApi(workspaceId, id);
  expect((await call(detailApi, undefined, outsiderCookie)).status).toBe(404);
  const change = {
    type: "items.workspace-changed" as const,
    workspaceId,
    accessRevision: shared!.accessRevision,
  };
  await publishWorkspaceChange(env.DB, sockets, change, outsider);
  expect(outsiderSocket.send).not.toHaveBeenCalled();

  const read = (
    source: ItemSource,
    version: number,
    after = itemCursor(source, version),
  ) =>
    request(`${itemChangesApi}?after=${after}`, {
      headers: {
        ...session,
        [workspaceIdHeader]: source.workspaceId,
        [itemsFormatHeader]: workspaceItemsFormat,
      },
    });
  const page = async (source: ItemSource, version: number) => {
    const response = await read(source, version);
    expect(response.status).toBe(200);
    expect(response.headers.get(workspaceIdHeader)).toBe(source.workspaceId);
    const body = await response.text();
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(
      itemPageBytes,
    );
    const value = Schema.decodeUnknownSync(ItemPage)(JSON.parse(body));
    expect(response.headers.get(itemsVersionHeader)).toBe(
      String(value.version),
    );
    expect(response.headers.get(itemsCursorHeader)).toBe(
      itemCursor(source, value.version),
    );
    return value;
  };
  const [own, first] = await Promise.all([page(initial!, 0), page(shared!, 0)]);
  expect(own.changes).toEqual([
    expect.objectContaining({
      id,
      value: expect.objectContaining({ title: "Initial task" }),
    }),
  ]);
  expect(first.changes[0]).toMatchObject({
    id,
    value: { title: "Shared task", task: { description: "Shared details" } },
  });
  expect(first.changes).toHaveLength(itemPageRecords);
  expect(first.more).toBe(true);
  expect(first.version).toBeGreaterThan(own.version);
  expect(
    (await read(initial!, 0, itemCursor(shared!, first.version))).status,
  ).toBe(409);
  expect((await read(initial!, first.version)).status).toBe(409);
  expect((await read(shared!, 0, "0")).status).toBe(400);
  const legacy = await request(itemChangesApi, { headers: session });
  expect(await legacy.text()).not.toContain("Shared task");

  const ownerSources = await request(itemSourcesApi, {
    headers: { cookie: owner, [itemsAccountHeader]: "owner" },
  });
  const ownerSource = Schema.decodeUnknownSync(ItemSources)(
    await ownerSources.json(),
  ).find((source) => source.workspaceId === workspaceId)!;
  const destination = (
    (await (
      await call("/api/creation-destinations", undefined, owner)
    ).json()) as { id: string; audience: string }[]
  ).find((workspace) => workspace.id === workspaceId)!;
  const upload = (filename: string) =>
    request(filesApi, {
      method: "POST",
      headers: {
        cookie: owner,
        origin,
        "x-effect-auth-csrf": "1",
        "content-type": "text/plain",
        [workspaceIdHeader]: workspaceId,
        [fileNameHeader]: filename,
        [creationAudienceHeader]: destination.audience,
        [creationAccessHeader]: ownerSource.accessRevision,
      },
      body: "Disposable attachment",
    });
  const uploaded = await upload("shared.txt");
  expect(uploaded.status).toBe(201);
  const file = ((await uploaded.json()) as { id: string }).id;
  const download = (withCookie: string, source?: ItemSource) =>
    request(workspaceFileContentApi(workspaceId, file), {
      headers: {
        cookie: withCookie,
        ...(source && { [itemsAccessHeader]: itemCursor(source, 0) }),
      },
    });
  expect(await (await download(cookie, shared)).text()).toBe(
    "Disposable attachment",
  );
  expect((await download(outsiderCookie)).status).toBe(404);
  await awaitDeliveries();
  expect(ownerSocket.send).toHaveBeenCalledExactlyOnceWith(itemSourcesChanged);
  expect(memberSocket.send).toHaveBeenCalledExactlyOnceWith(itemSourcesChanged);
  expect(scopedOwner.send).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ ...change, accessRevision: ownerSource.accessRevision }),
  );
  expect(scopedMember.send).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify(change),
  );
  expect(outsiderSocket.send).not.toHaveBeenCalled();
  for (const socket of [memberSocket, scopedMember]) socket.send.mockClear();
  delayRead = true;
  const interruptedDownload = download(cookie, shared);
  await reading.promise;
  delayPut = true;
  const interruptedUpload = upload("interrupted.txt");
  await putting.promise;

  expect(
    (
      await request(workspaceMemberApi(workspaceId, member), {
        method: "DELETE",
        headers: { cookie: owner, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  finishRead.resolve();
  finishPut.resolve();
  expect((await interruptedDownload).status).toBe(404);
  expect((await interruptedUpload).status).toBe(422);
  expect(
    sqlite
      .query("SELECT 1 FROM workspace_items WHERE title = 'interrupted.txt'")
      .get(),
  ).toBeNull();
  await awaitDeliveries();
  const lostAccess = JSON.stringify({
    type: "items.access-changed",
    workspaceId,
  });
  expect(memberSocket.send.mock.calls).toEqual([
    [itemSourcesChanged],
    [lostAccess],
  ]);
  expect(scopedMember.send).toHaveBeenCalledExactlyOnceWith(lostAccess);
  for (const socket of [memberSocket, scopedMember]) socket.send.mockClear();
  await publishWorkspaceChange(env.DB, sockets, change, member);
  expect(memberSocket.send).not.toHaveBeenCalled();
  expect(scopedMember.send).not.toHaveBeenCalled();
  expect(memberSocket.close).not.toHaveBeenCalled();
  await connect(cookie);
  expect((await download(cookie)).status).toBe(404);
  expect((await call(detailApi, undefined, cookie)).status).toBe(404);
  expect((await request(personalViewsApi, { headers: session })).status).toBe(
    200,
  );
  const denied = await read(shared!, first.version);
  expect(denied.status).toBe(404);
  expect(denied.headers.has(itemsCursorHeader)).toBe(false);
  expect(await list()).toEqual([initial]);

  sqlite.run(
    "UPDATE items SET title = 'Initial edit' WHERE account_id = ? AND id = ?",
    [member, id],
  );
  const ownEdit = await page(initial!, own.version);
  expect(ownEdit.changes).toEqual([
    expect.objectContaining({
      id,
      value: expect.objectContaining({ title: "Initial edit" }),
    }),
  ]);
  expect(
    (
      await call(
        workspaceInvitationsApi(workspaceId),
        { email: pilotEmail, confirmSharedContent: true },
        owner,
      )
    ).status,
  ).toBe(201);
  const cancel = (id: string, session: string) =>
    request(workspaceInvitationApi(workspaceId, id), {
      method: "DELETE",
      headers: { cookie: session, origin, "x-effect-auth-csrf": "1" },
    });
  const canceled = sqlite
    .query<{ invitation_id: string }, [string, string]>(
      "SELECT invitation_id FROM team_memberships WHERE team_id=? AND account_id=?",
    )
    .get(workspaceId, member)!.invitation_id;
  expect([403, 404]).toContain((await cancel(canceled, outsiderCookie)).status);
  expect((await cancel(canceled, owner)).status).toBe(204);
  expect(
    sqlite
      .query(
        "SELECT * FROM workspace_item_readers WHERE workspace_id=? AND account_id=?",
      )
      .get(workspaceId, member),
  ).toBeNull();
  expect(
    (
      await call(
        workspaceInvitationsApi(workspaceId),
        { email: pilotEmail, confirmSharedContent: true },
        owner,
      )
    ).status,
  ).toBe(201);
  expect((await cancel(canceled, owner)).status).toBe(409);
  expect(
    (
      await call(
        acceptWorkspaceInvitationApi(canceled),
        { confirmSharedContent: true },
        cookie,
      )
    ).status,
  ).toBe(404);
  const invitation = sqlite
    .query<{ invitation_id: string }, [string, string]>(
      "SELECT invitation_id FROM team_memberships WHERE team_id = ? AND account_id = ?",
    )
    .get(workspaceId, member)!;
  expect(await list()).toEqual([initial]);
  expect((await call(detailApi, undefined, cookie)).status).toBe(404);
  expect(
    (await call(acceptTeamInvitationApi(invitation.invitation_id), {}, cookie))
      .status,
  ).toBe(409);
  expect(
    (await call(teamMembersApi(workspaceId), { email: pilotEmail }, owner))
      .status,
  ).toBe(409);
  expect(
    (
      await call(
        acceptWorkspaceInvitationApi(invitation.invitation_id),
        { confirmSharedContent: true },
        cookie,
      )
    ).status,
  ).toBe(204);
  const [, rejoined] = await list();
  expect((await cancel(invitation.invitation_id, owner)).status).toBe(409);
  expect(rejoined).toMatchObject({ writable: true, owner: false });
  expect(rejoined!.accessRevision).not.toBe(shared!.accessRevision);
  expect((await read(shared!, first.version)).status).toBe(409);
  expect((await download(cookie, shared)).status).toBe(404);
  expect((await download(cookie, rejoined)).status).toBe(200);

  const editAs =
    (withCookie: string, account: string, source: ItemSource) =>
    (
      path: string,
      method: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) =>
      request(path, {
        method,
        headers: {
          cookie: withCookie,
          origin,
          [itemsAccountHeader]: account,
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
          ...editorHeaders(source),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
  const asMember = editAs(cookie, member, rejoined!);
  const asOwner = editAs(owner, "owner", ownerSource);
  const workspaceDestination = (
    (await (
      await call("/api/creation-destinations", undefined, cookie)
    ).json()) as { id: string; audience: string }[]
  ).find((workspace) => workspace.id === workspaceId)!;
  const creation = { [creationAudienceHeader]: workspaceDestination.audience };
  const createdId = crypto.randomUUID();
  const created = await asMember(
    tasksApi,
    "POST",
    { id: createdId, title: "Member draft" },
    creation,
  );
  expect(created.status).toBe(201);
  const createdTask = await created.json();
  expect(createdTask).toMatchObject({ author: "contributor" });
  expect(
    (
      await asOwner(taskApi(createdId), "PUT", {
        ...(createdTask as object),
        title: "Owner edit",
      })
    ).status,
  ).toBe(200);
  const relate = (targetWorkspace: string, target: string) =>
    request(
      `${workspaceItemApi(workspaceId, createdId)}/related/${targetWorkspace}/${target}`,
      {
        method: "PUT",
        headers: {
          ...session,
          origin,
          "x-effect-auth-csrf": "1",
          [itemsAccessHeader]: itemCursor(rejoined!, 0),
        },
      },
    );
  expect((await relate(workspaceId, file)).status).toBe(204);
  expect((await relate(initial!.workspaceId, id)).status).toBe(400);
  expect(
    await (
      await call(workspaceItemApi(workspaceId, createdId), undefined, cookie)
    ).json(),
  ).toMatchObject({
    item: { title: "Owner edit" },
    related: [{ id: file }],
  });
  expect(
    (
      await call(
        workspaceItemApi(workspaceId, createdId),
        undefined,
        outsiderCookie,
      )
    ).status,
  ).toBe(404);
  const searchTasks = async (withCookie: string, scope = "all") => {
    const response = await call(
      `${searchApi}?workspace=${scope}&type=tasks`,
      undefined,
      withCookie,
    );
    expect(response.status).toBe(200);
    return (
      (await response.json()) as { results: { title: string }[] }
    ).results.map(({ title }) => title);
  };
  expect(await searchTasks(cookie)).toEqual(
    expect.arrayContaining(["Initial edit", "Owner edit"]),
  );
  expect(await searchTasks(cookie, initial!.workspaceId)).toEqual([
    "Initial edit",
  ]);
  expect(await searchTasks(owner)).toContain("Owner edit");
  expect(await searchTasks(outsiderCookie)).toEqual([]);
  expect(
    (
      await asMember(
        tasksApi,
        "POST",
        {
          id: crypto.randomUUID(),
          title: "No runner assignment",
          assignee: "oru",
        },
        creation,
      )
    ).status,
  ).toBe(422);
  expect(
    sqlite.query("SELECT 1 FROM tasks WHERE item_id = ?").get(createdId),
  ).toBeNull();

  const newProject = {
    id: crypto.randomUUID(),
    name: "Local project",
    repositoryUrl: "",
    baseBranch: "",
  };
  expect(
    (await asMember(taskProjectsApi, "POST", newProject, creation)).status,
  ).toBe(201);
  const repository = {
    repositoryUrl: "https://git.example.test/private",
    baseBranch: "private",
  };
  expect(
    (await asOwner(taskProjectsApi, "PUT", { ...newProject, ...repository }))
      .status,
  ).toBe(200);
  expect(
    (
      await asMember(taskProjectsApi, "PUT", {
        ...newProject,
        name: "Shared project edit",
        repositoryUrl: "https://git.example.test/another",
        baseBranch: "main",
      })
    ).status,
  ).toBe(200);
  expect(await (await asMember(taskProjectsApi, "GET")).json()).toEqual([
    { ...newProject, name: "Shared project edit" },
  ]);
  expect(await (await asOwner(taskProjectsApi, "GET")).json()).toEqual([
    { ...newProject, ...repository, name: "Shared project edit" },
  ]);

  const replay = await page(rejoined!, 0);
  sqlite.run(
    "UPDATE workspace_items SET title = 'Shared edit' WHERE workspace_id = ? AND id = ?",
    [workspaceId, id],
  );
  sqlite.run("DELETE FROM workspace_links WHERE workspace_id = ? AND id = ?", [
    workspaceId,
    tail,
  ]);
  const replacement = await page(rejoined!, replay.version);
  expect(replacement).toMatchObject({
    more: false,
    linksComplete: true,
    projectsComplete: true,
  });
  expect(replacement.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: newProject.id,
        value: expect.objectContaining({
          project: expect.objectContaining({
            repositoryUrl: "",
            baseBranch: "",
          }),
        }),
      }),
      expect.objectContaining({
        id,
        value: expect.objectContaining({ title: "Shared edit" }),
      }),
      { kind: "item", id: tail, value: null },
    ]),
  );
  expect((await page(initial!, ownEdit.version)).changes).toEqual([]);
  const ownership = (account: string) =>
    sqlite.run("UPDATE teams SET owner_id = ? WHERE id = ?", [
      account,
      workspaceId,
    ]);
  ownership(member);
  expect((await read(rejoined!, replacement.version)).status).toBe(409);
  const [, promoted] = await list();
  expect(promoted).toMatchObject({ workspaceId, writable: true });
  sqlite.transaction(() => {
    sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, 1)", [
      workspaceId,
      member,
      crypto.randomUUID(),
    ]);
    ownership("owner");
  })();
  const [, demoted] = await list();
  expect(demoted).toMatchObject({ workspaceId, writable: true });
  expect(demoted!.accessRevision).not.toBe(promoted!.accessRevision);
  expect((await read(promoted!, 0)).status).toBe(409);
  expect(await (await call(detailApi, undefined, cookie)).json()).toMatchObject(
    { canEdit: true },
  );
  expect((await download(cookie, demoted)).status).toBe(200);
  expect(
    (
      await request(leaveWorkspaceApi(workspaceId), {
        method: "DELETE",
        headers: { cookie, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  expect(await list()).toEqual([initial]);
  expect((await asMember(taskApi(createdId), "PUT", createdTask)).status).toBe(
    412,
  );
  expect(
    (
      await call(
        workspaceMembersApi(workspaceId),
        {
          email: pilotEmail,
          confirmSharedContent: true,
        },
        owner,
      )
    ).status,
  ).toBe(201);
  const [, directlyAdded] = await list();
  expect(directlyAdded).toMatchObject({ writable: true, owner: false });
  expect((await asMember(taskApi(createdId), "PUT", createdTask)).status).toBe(
    412,
  );
  sqlite.run("UPDATE accounts SET active = 0 WHERE id = ?", [member]);
  const disabledGrant = sqlite
    .query<{ revision: string }, [string, string]>(
      "SELECT revision FROM workspace_item_readers WHERE workspace_id = ? AND account_id = ?",
    )
    .get(initial!.workspaceId, member);
  expect(disabledGrant?.revision).not.toBe(initial!.accessRevision);
  expect((await read(rejoined!, replacement.version)).status).toBe(401);
  expect((await request(itemSourcesApi, { headers: session })).status).toBe(
    401,
  );
});
