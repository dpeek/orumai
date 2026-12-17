import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { usersPath } from "../account-invitation-contract.ts";
import {
  editorHeaders,
  itemCursor,
  itemChangesApi,
  ItemPage,
  itemPageBytes,
  itemsAccountHeader,
  itemsFormat,
  itemsFormatHeader,
  ItemSources,
  itemSourcesApi,
  workspaceDirectoryItemsFormat,
  type ItemSource,
} from "../item-sync-contract.ts";
import {
  personalViewsApi,
  SavedView,
  savedViewsApi,
  taskViewDefinition,
  viewsChanged,
  workspaceViewsApi,
} from "../saved-views-contract.ts";
import { workspaceItemApi } from "../search-contract.ts";
import { taskViewsApi } from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { listItemRelations, setItemRelation } from "./item-relations-store.ts";
import { readItemPage } from "./item-sync.ts";
import { writeSavedView } from "./saved-views-store.ts";
import { listTaskViews, writeTaskView } from "./task-views-store.ts";
import {
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";
import {
  acceptWorkspaceInvitationApi,
  workspaceIdHeader,
  workspaceInvitationsApi,
  workspaceMemberApi,
} from "../workspaces-contract.ts";

const fileView = {
  source: "files",
  query: { category: "document", tagFilter: null },
  sort: "updated",
  layout: "table",
  grouped: true,
  columns: ["name", "updated"],
} as const;

it("syncs workspace views after authorized writes and fences removed and replaced grants", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { call, request, signIn, cookies, origin, awaitDeliveries } =
    await setupWorker(sqlite, {
      INBOX_UPDATES: {
        getByName: () => ({ publish }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
    });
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
  const workspaceId = crypto.randomUUID();
  const otherWorkspace = crypto.randomUUID();
  for (const workspace of [workspaceId, otherWorkspace])
    sqlite.run(
      "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Shared', 'owner')",
      [workspace],
    );
  const join = async () => {
    expect(
      (
        await call(
          workspaceInvitationsApi(workspaceId),
          { email: pilotEmail, confirmSharedContent: true },
          owner,
        )
      ).status,
    ).toBe(201);
    const { invitation_id, account_id } = sqlite
      .query<{ invitation_id: string; account_id: string }, [string]>(
        "SELECT invitation_id, account_id FROM team_memberships WHERE team_id = ?",
      )
      .get(workspaceId)!;
    expect(
      (
        await call(
          acceptWorkspaceInvitationApi(invitation_id),
          { confirmSharedContent: true },
          member,
        )
      ).status,
    ).toBe(204);
    return account_id;
  };
  const memberId = await join();
  const outsiderId = sqlite
    .query<{ id: string }, [string]>(
      "SELECT subject_id AS id FROM oneapp_auth_identifiers WHERE namespace = 'email' AND value = ?",
    )
    .get(outsiderEmail)!.id;
  const accountFor = (cookie: string) =>
    cookie === owner ? "owner" : cookie === member ? memberId : outsiderId;
  const sources = async (cookie: string) =>
    Schema.decodeUnknownSync(ItemSources)(
      await (
        await request(itemSourcesApi, {
          headers: { cookie, [itemsAccountHeader]: accountFor(cookie) },
        })
      ).json(),
    );
  const source = async (cookie: string) =>
    (await sources(cookie)).find((row) => row.workspaceId === workspaceId)!;
  const personal = (cookie: string, input?: object) =>
    request(personalViewsApi, {
      method: input ? "POST" : "GET",
      headers: {
        cookie,
        origin,
        [itemsAccountHeader]: accountFor(cookie),
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
  const ownerSource = await source(owner);
  const memberSource = await source(member);
  expect(memberSource).toMatchObject({ writable: true, owner: false });
  expect(await source(outsider)).toBeUndefined();
  const send = (
    cookie: string,
    account: string,
    access: ItemSource,
    input: unknown,
  ) =>
    request(workspaceViewsApi, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [itemsAccountHeader]: account,
        ...editorHeaders(access),
      },
      body: JSON.stringify(input),
    });
  const page = async (cookie: string, scope: ItemSource, after = 0) => {
    const response = await request(
      `${itemChangesApi}?after=${itemCursor(scope, after)}`,
      {
        headers: {
          cookie,
          [itemsAccountHeader]: accountFor(cookie),
          ...editorHeaders(scope),
          [workspaceIdHeader]: scope.workspaceId,
          [itemsFormatHeader]: workspaceDirectoryItemsFormat,
        },
      },
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(ItemPage)(await response.json());
  };
  const tag = crypto.randomUUID();
  const foreignTag = crypto.randomUUID();
  for (const [workspace, id] of [
    [workspaceId, tag],
    [otherWorkspace, foreignTag],
  ])
    sqlite.run(
      "INSERT INTO workspace_tags (workspace_id, id, name, name_key) VALUES (?, ?, 'Launch', 'launch')",
      [workspace!, id!],
    );
  const id = crypto.randomUUID();
  const query = {
    type: "all",
    query: "",
    tagIds: [],
    workspaceIds: [workspaceId],
  };
  const definition = {
    source: "search",
    query,
    layout: "list",
    grouped: false,
    sort: "default",
    columns: ["title"],
  };
  const create = { _tag: "Create", id, name: "Shared launch", definition };
  for (const invalid of [
    { workspaceIds: [] },
    { workspaceIds: [workspaceId, otherWorkspace] },
    { tagIds: [tag] },
    { workspaceTags: [{ workspaceId, id: foreignTag }] },
    { workspaceTags: [{ workspaceId: otherWorkspace, id: foreignTag }] },
    { workspaceProjects: [{ workspaceId, id: tag }] },
    { workspaceRelated: { workspaceId, id: foreignTag } },
  ]) {
    const bad = {
      ...create,
      definition: { ...definition, query: { ...query, ...invalid } },
    };
    expect((await send(owner, "owner", ownerSource, bad)).status).toBe(400);
  }
  publish.mockClear();
  const created = await send(owner, "owner", ownerSource, create);
  expect(created.status, await created.clone().text()).toBe(200);
  const initial = Schema.decodeUnknownSync(SavedView)(await created.json());
  const first = await page(member, memberSource);
  expect(first.changes).toContainEqual(
    expect.objectContaining({
      id,
      value: expect.objectContaining({
        view: expect.objectContaining({ name: create.name }),
      }),
    }),
  );
  await awaitDeliveries();
  expect(publish).toHaveBeenCalledWith(
    {
      type: "items.workspace-changed",
      workspaceId,
      accessRevision: memberSource.accessRevision,
    },
    memberId,
  );
  const detail = workspaceItemApi(workspaceId, id);
  expect((await call(detail, undefined, owner)).status).toBe(200);
  expect((await call(detail, undefined, member)).status).toBe(200);
  expect((await call(detail, undefined, outsider)).status).toBe(404);
  expect(
    (
      await page(
        owner,
        (await sources(owner)).find(({ initial }) => initial)!,
      )
    ).changes,
  ).not.toContainEqual(expect.objectContaining({ id }));
  expect(
    (await personal(owner, { ...create, name: "Private launch" })).status,
  ).toBe(200);
  expect(await (await personal(member)).json()).toEqual([]);
  const update = {
    _tag: "Update",
    id,
    revision: initial.revision,
    name: "Updated launch",
    definition: {
      ...definition,
      query: {
        ...query,
        workspaceTags: [{ workspaceId, id: tag }],
        workspaceRelated: { workspaceId, id: tag },
      },
    },
  };
  expect((await send(outsider, outsiderId, ownerSource, update)).status).toBe(
    412,
  );
  const setMemberEdit = (canEdit: boolean) =>
    sqlite.run(
      "UPDATE workspace_item_readers SET can_edit = ? WHERE workspace_id = ? AND account_id = ?",
      [Number(canEdit), workspaceId, memberId],
    );
  setMemberEdit(false);
  expect((await call(detail, undefined, member)).status).toBe(200);
  expect((await send(member, memberId, memberSource, update)).status).toBe(412);
  setMemberEdit(true);
  const edited = await send(member, memberId, memberSource, update);
  expect(edited.status).toBe(200);
  const latest = Schema.decodeUnknownSync(SavedView)(await edited.json());
  const second = await page(owner, ownerSource, first.version);
  expect(second.changes).toContainEqual(
    expect.objectContaining({
      id,
      value: expect.objectContaining({ title: update.name }),
    }),
  );
  expect((await send(owner, "owner", ownerSource, update)).status).toBe(409);
  const remove = { _tag: "Delete", id, revision: latest.revision };
  expect(
    (
      await request(workspaceMemberApi(workspaceId, memberId), {
        method: "DELETE",
        headers: { cookie: owner, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  expect((await call(detail, undefined, member)).status).toBe(404);
  expect((await send(member, memberId, memberSource, remove)).status).toBe(412);
  expect(
    (
      await send(member, memberId, memberSource, {
        ...create,
        id: crypto.randomUUID(),
      })
    ).status,
  ).toBe(412);
  await join();
  const rejoined = await source(member);
  expect(rejoined.accessRevision).not.toBe(memberSource.accessRevision);
  expect((await call(detail, undefined, member)).status).toBe(200);
  expect(
    (
      await send(member, memberId, memberSource, {
        ...update,
        revision: latest.revision,
      })
    ).status,
  ).toBe(412);
  expect((await send(member, memberId, rejoined, remove)).status).toBe(204);
  expect((await call(detail, undefined, owner)).status).toBe(404);
  expect(
    (await page(owner, ownerSource, second.version)).changes,
  ).toContainEqual({ kind: "item", id, value: null });
  expect(await (await personal(owner)).json()).toMatchObject([
    { id, name: "Private launch" },
  ]);
});

it("migrates active and deleted task views, aborting on collisions with existing items", async () => {
  using sqlite = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const migration = files.find((file) => file.includes("_saved_views/"))!;
  for (const file of files.filter((file) => file < migration))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(
    "PRAGMA foreign_keys = ON; INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1')",
  );
  const id = crypto.randomUUID();
  const receipt = crypto.randomUUID();
  const options = {
    filters: {
      ...emptyFilters,
      statuses: ["completed"],
      priorities: [null],
      tagIds: [crypto.randomUUID()],
    },
    sort: "due",
  } as const;
  for (const account of ["owner", "other"])
    sqlite.run("INSERT INTO task_views VALUES (?, ?, 'Plan', 123, ?, ?, ?)", [
      account,
      id,
      JSON.stringify(options.filters),
      options.sort,
      account === "owner" ? null : receipt,
    ]);
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'file', 'Keep', 'r', 1, 1)",
    [id],
  );
  const sql = await Bun.file(root + migration).text();
  const migrate = sqlite.transaction(() => sqlite.exec(sql));
  expect(migrate).toThrow();
  expect(sqlite.query("SELECT title FROM items").all()).toEqual([
    { title: "Keep" },
  ]);
  expect(sqlite.query("SELECT * FROM task_views").all()).toHaveLength(2);
  sqlite.run("DELETE FROM items WHERE id = ?", [id]);
  migrate();
  for (const file of files.filter((file) => file > migration))
    sqlite.exec(await Bun.file(root + file).text());
  const db = testD1Database(sqlite);
  const expected = { id, name: "Plan", createdAt: 123, ...options };
  expect(await listTaskViews(db, "owner")).toEqual([expected]);
  expect(await listTaskViews(db, "other")).toEqual([]);
  const page = Schema.decodeUnknownSync(ItemPage)(
    await readItemPage(db, "owner", 0),
  );
  expect(page.changes).toMatchObject([
    {
      kind: "item",
      id,
      value: {
        kind: "view",
        title: "Plan",
        view: { definition: taskViewDefinition(options), createdAt: 123 },
      },
    },
  ]);
  expect(
    await writeTaskView(db, "other", { _tag: "Restore", id, receipt }, 200),
  ).toEqual(expected);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("requires account, CSRF and revision for saved views and syncs only successful changes", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { request, origin, signIn, cookies, env, call } = await setupWorker(
    sqlite,
    {
      INBOX_UPDATES: {
        getByName: () => ({ publish }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
    },
  );
  const cookie = cookies(await signIn(password));
  const headers = {
    cookie,
    origin,
    [itemsAccountHeader]: "owner",
    "content-type": "application/json",
    "x-effect-auth-csrf": "1",
  };
  const send = (input: unknown, overrides: Record<string, string> = {}) =>
    request(savedViewsApi, {
      method: "POST",
      headers: { ...headers, ...overrides },
      body: JSON.stringify(input),
    });
  const page = async (version = 0) =>
    Schema.decodeUnknownSync(ItemPage)(
      await (
        await request(`${itemChangesApi}?after=${version}`, {
          headers: { ...headers, [itemsFormatHeader]: itemsFormat },
        })
      ).json(),
    );
  const id = crypto.randomUUID();
  const input = { _tag: "Create", id, name: "Documents", definition: fileView };
  expect((await send(input, { cookie: "" })).status).toBe(401);
  expect((await call(savedViewsApi, input, cookie)).status).toBe(403);
  expect((await send(input, { [itemsAccountHeader]: "other" })).status).toBe(
    403,
  );
  expect((await send(input, { "x-effect-auth-csrf": "" })).status).toBe(403);
  expect(
    (
      await send({
        ...input,
        definition: { ...fileView, columns: ["updated"] },
      })
    ).status,
  ).toBe(400);
  const created = Schema.decodeUnknownSync(SavedView)(
    await (await send(input)).json(),
  );
  expect(created).toMatchObject({ id, name: input.name, definition: fileView });
  expect(publish).toHaveBeenCalledWith(viewsChanged, "owner");
  const snapshot = await page();
  expect(snapshot.changes).toEqual([
    {
      kind: "item",
      id,
      value: {
        id,
        kind: "view",
        title: input.name,
        updatedAt: created.updatedAt,
        tagIds: [],
        view: created,
      },
    },
  ]);
  expect(await listTaskViews(env.DB, "owner")).toEqual([]);
  expect(
    (
      await call(
        taskViewsApi,
        { _tag: "Rename", id, name: "Wrong source" },
        cookie,
      )
    ).status,
  ).toBe(404);
  const update = {
    ...input,
    _tag: "Update",
    revision: created.revision,
    name: "Files",
  };
  expect(
    (
      await send({
        ...update,
        definition: taskViewDefinition({ filters: emptyFilters, sort: "due" }),
      })
    ).status,
  ).toBe(409);
  const saved = Schema.decodeUnknownSync(SavedView)(
    await (await send(update)).json(),
  );
  expect(saved.revision).not.toBe(created.revision);
  expect((await send(update)).status).toBe(409);
  expect((await send({ ...update, _tag: "Delete" })).status).toBe(409);
  expect(publish).toHaveBeenCalledTimes(2);
  const renamed = await page(snapshot.version);
  expect(renamed.changes).toMatchObject([
    { id, value: { title: "Files", view: saved } },
  ]);
  expect(
    (await send({ _tag: "Delete", id, revision: saved.revision })).status,
  ).toBe(204);
  expect((await page(renamed.version)).changes).toEqual([
    { kind: "item", id, value: null },
  ]);
  expect(publish).toHaveBeenCalledTimes(3);

  sqlite.run("INSERT INTO items VALUES ('owner', ?, 'file', 'Keep', ?, 1, 1)", [
    id,
    created.revision,
  ]);
  expect((await send(input)).status).toBe(409);
  expect((await send(update)).status).toBe(404);
  expect((await send({ ...update, _tag: "Delete" })).status).toBe(404);
  expect(sqlite.query("SELECT title FROM items").all()).toEqual([
    { title: "Keep" },
  ]);
});

it("orders successive saves even when both writers have the same timestamp", async () => {
  using sqlite = new Database(":memory:");
  const { env } = await setupWorker(sqlite);
  const input = {
    id: crypto.randomUUID(),
    name: "Linked documents",
    definition: fileView,
  };
  const create = Schema.decodeUnknownSync(SavedView)(
    await writeSavedView(env.DB, "owner", { ...input, _tag: "Create" }, 42),
  );
  const update = Schema.decodeUnknownSync(SavedView)(
    await writeSavedView(
      env.DB,
      "owner",
      {
        ...input,
        _tag: "Update",
        revision: create.revision,
        definition: {
          ...fileView,
          query: { ...fileView.query, relatedTo: crypto.randomUUID() },
        },
      },
      42,
    ),
  );
  expect(update.updatedAt).toBeGreaterThan(create.updatedAt);
});

it("preserves related filters in saved files, search and legacy task views when their target is hidden", async () => {
  using sqlite = new Database(":memory:");
  const { request, origin, signIn, cookies, env, call } =
    await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const relatedTo = crypto.randomUUID();
  await writeTaskView(env.DB, "owner", { _tag: "Create", id: relatedTo }, 1);
  const create = (definition: unknown) =>
    request(savedViewsApi, {
      method: "POST",
      headers: {
        cookie,
        origin,
        [itemsAccountHeader]: "owner",
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({
        _tag: "Create",
        id: crypto.randomUUID(),
        name: "Related",
        definition,
      }),
    });
  const files = { ...fileView, query: { ...fileView.query, relatedTo } };
  const search = {
    source: "search",
    query: { query: "", type: "all", tagIds: [], relatedTo },
    sort: "title",
    layout: "list",
    grouped: false,
    columns: ["title", "kind", "date"],
  };
  expect(
    (await create({ ...files, query: { ...files.query, relatedTo: "bad" } }))
      .status,
  ).toBe(400);
  expect(
    (await create({ ...search, query: { ...search.query, type: "mail" } }))
      .status,
  ).toBe(400);
  for (const definition of [files, search]) {
    const response = await create(definition);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ definition });
  }

  const id = crypto.randomUUID();
  const options = {
    filters: { ...emptyFilters, relatedTo },
    sort: "due",
  } as const;
  const write = (input: object) => call(taskViewsApi, input, cookie);
  expect((await write({ _tag: "Create", id })).status).toBe(200);
  expect((await write({ _tag: "Save", id, ...options })).status).toBe(200);
  expect(
    (
      await write({
        _tag: "Delete",
        id: relatedTo,
        receipt: crypto.randomUUID(),
      })
    ).status,
  ).toBe(200);
  expect(await listTaskViews(env.DB, "owner")).toMatchObject([
    { id, ...options },
  ]);
  const page = Schema.decodeUnknownSync(ItemPage)(
    await readItemPage(env.DB, "owner", 0),
  );
  const definitions = page.changes.flatMap((change) =>
    change.kind === "item" && change.value?.view
      ? [change.value.view.definition]
      : [],
  );
  expect(definitions).toHaveLength(3);
  expect(definitions).toEqual(
    expect.arrayContaining([files, search, taskViewDefinition(options)]),
  );
});

it("hides links on receipt deletion, restores them on undo and cascades a permanent delete", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
    signIn,
    cookies,
    call,
  } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID()).sort();
  const id = ids[1]!;
  for (const key of ids)
    await writeTaskView(db, "owner", { _tag: "Create", id: key }, 1);
  const ends = [ids[0]!, ids[2]!];
  for (const key of ends)
    expect(await setItemRelation(db, "owner", id, key, true)).toBe(true);
  const first = await readItemPage(db, "owner", 0);
  expect(
    first.changes.filter((change) => change.kind === "related"),
  ).toHaveLength(2);
  const receipt = crypto.randomUUID();
  const write = (_tag: string) =>
    call(taskViewsApi, { _tag, id, receipt }, cookie);
  expect((await write("Delete")).status).toBe(200);
  expect(await listItemRelations(db, "owner", id)).toBeNull();
  expect(await listItemRelations(db, "owner", ends[0]!)).toEqual([]);
  const hidden = await readItemPage(db, "owner", first.version);
  const expected = (linked: boolean) => [
    { kind: "related", firstId: ids[0], secondId: id, linked },
    { kind: "related", firstId: id, secondId: ids[2], linked },
  ];
  expect(hidden.changes).toEqual(
    expect.arrayContaining([
      ...expected(false),
      { kind: "item", id, value: null },
    ]),
  );
  expect((await write("Restore")).status).toBe(200);
  const restored = await readItemPage(db, "owner", hidden.version);
  expect(restored.changes).toEqual(expect.arrayContaining(expected(true)));
  const change = restored.changes.find((change) => change.kind === "item");
  const view = change?.value?.view;
  expect(view).toBeDefined();
  expect(await listItemRelations(db, "owner", id)).toHaveLength(2);
  expect(
    await writeSavedView(
      db,
      "owner",
      { _tag: "Delete", id, revision: view!.revision },
      3,
    ),
  ).toBe("deleted");
  expect((await readItemPage(db, "owner", restored.version)).changes).toEqual(
    expect.arrayContaining(expected(false)),
  );
  expect(sqlite.query("SELECT * FROM item_relations").all()).toEqual([]);
});

it("pages large legacy definitions without skipping or truncating them", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  const filters = {
    ...emptyFilters,
    tagIds: Array.from({ length: 2800 }, () => crypto.randomUUID()),
  };
  const definition = taskViewDefinition({ filters, sort: "updated" });
  for (let i = 0; i < 3; i++)
    await writeSavedView(
      db,
      "owner",
      {
        _tag: "Create",
        id: crypto.randomUUID(),
        name: `View ${i}`,
        definition,
      },
      1,
    );
  let cursor = 0;
  for (let i = 0; i < 3; i++) {
    const page = await readItemPage(db, "owner", cursor);
    expect(
      new TextEncoder().encode(JSON.stringify(page)).length,
    ).toBeLessThanOrEqual(itemPageBytes);
    expect(page.changes).toMatchObject([
      { value: { title: `View ${i}`, view: { definition } } },
    ]);
    expect(page.more).toBe(i < 2);
    cursor = page.version;
  }
});

it("round-trips a typed task query through the Tasks API and the shared item feed", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn, env } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const id = crypto.randomUUID();
  const write = (input: object) => call(taskViewsApi, input, cookie);
  expect((await write({ _tag: "Create", id })).status).toBe(200);
  const options = {
    filters: {
      ...emptyFilters,
      relatedTo: crypto.randomUUID(),
      relationType: "downstreamOf",
      dependencyState: "blocked",
    },
    sort: "priority",
  } as const;
  for (const filters of [
    { ...emptyFilters, relationType: "blocks" },
    { ...options.filters, relationType: "unknown" },
    { ...options.filters, dependencyState: "unknown" },
  ]) {
    expect(
      (await write({ _tag: "Save", id, sort: options.sort, filters })).status,
    ).toBe(400);
  }
  expect((await write({ _tag: "Save", id, ...options })).status).toBe(200);
  expect(await listTaskViews(env.DB, "owner")).toMatchObject([
    { id, ...options },
  ]);
  const page = Schema.decodeUnknownSync(ItemPage)(
    await readItemPage(env.DB, "owner", 0),
  );
  expect(page.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "item",
        id,
        value: expect.objectContaining({
          view: expect.objectContaining({
            definition: taskViewDefinition(options),
          }),
        }),
      }),
    ]),
  );
});
