import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";
import { vi } from "vitest";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { searchWorkspaceIndex, searchWorkspaceIndexes } from "../item-query.ts";
import {
  itemCursor,
  itemsAccessChangedStatus,
  itemsAccessHeader,
  itemsAccountHeader,
  type ItemIndex,
  type IndexedItem,
  type ItemSource,
} from "../item-sync-contract.ts";
import {
  personalViewsApi,
  savedViewsApi,
  type SavedView,
  type SavedViewDefinition,
} from "../saved-views-contract.ts";
import {
  SearchResponse,
  type SearchFilters,
  type SearchRequest,
  type SearchWorkspace,
  searchApi,
  searchLimit,
  searchResultKey,
  workspaceItemApi,
  workspaceDependencyChoicesApi,
  workspaceSearchParams,
} from "../search-contract.ts";
import * as Soup from "../soup.ts";
import {
  appendWorkspaceResults,
  loadSearchFallbacks,
  mergeWorkspaceResults,
  workspaceQuery,
} from "../workspace-search-sources.ts";
import { writeTaskView, listTaskViews } from "./task-views-store.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

const id = (n: number) =>
  `11111111-2222-4333-8444-${String(n).padStart(12, "0")}`;
const workspace = (n: number, initial = false): SearchWorkspace => ({
  id: id(n),
  name: "Same name",
  initial,
});

it("paginates globally with scoped identities, filters, readiness, and access checks", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn, request } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const initial = {
    ...workspace(100, true),
    ...sqlite
      .query<{ id: string; name: string }, []>(
        "SELECT t.id, t.name FROM teams t JOIN account_initial_workspaces w ON w.workspace_id = t.id WHERE w.account_id = 'owner'",
      )
      .get()!,
  };
  const extra = workspace(101);
  const denied = workspace(102);
  sqlite.run(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, 'r')",
  );
  for (const [source, owner] of [
    [extra, "owner"],
    [denied, "other"],
  ] as const)
    sqlite.run("INSERT INTO teams (id, owner_id, name) VALUES (?, ?, ?)", [
      source.id,
      owner,
      source.name,
    ]);
  sqlite.run(
    "INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at) VALUES (?, 'owner', ?, 1)",
    [denied.id, id(199)],
  );

  const tag = id(200);
  const project = id(201);
  const duplicate = id(1);
  const middle = id(2);
  const end = id(3);
  const unique = id(99);
  const data = new Map<string, ItemIndex>();
  const putItem = (
    scope: string,
    key: string,
    kind: IndexedItem["kind"],
    title: string,
  ) =>
    sqlite.run("INSERT INTO workspace_items VALUES (?, ?, ?, ?, ?, 1, 10)", [
      scope,
      key,
      kind,
      title,
      id(300),
    ]);
  for (const source of [initial, extra, denied]) {
    const scope = source.id;
    sqlite.run("INSERT INTO workspace_tags VALUES (?, ?, 'Launch', 'launch')", [
      scope,
      tag,
    ]);
    if (source.initial) putItem(scope, tag, "tag", "Launch");
    putItem(scope, project, "project", "Launch");
    const description = source.initial
      ? "Private launch plan"
      : "Shared launch plan";
    sqlite.run(
      "INSERT INTO workspace_task_projects (workspace_id, id, name, repository_url, base_branch, created_at, description) VALUES (?, ?, 'Launch', 'https://example.test/project', 'main', 1, ?)",
      [scope, project, description],
    );
    const items: IndexedItem[] = [
      { id: tag, kind: "tag", title: "Launch", updatedAt: 10, tagIds: [] },
      {
        id: project,
        kind: "project",
        title: "Launch",
        updatedAt: 10,
        tagIds: [],
        project: {
          createdAt: 1,
          repositoryUrl: "https://example.test/project",
          baseBranch: "main",
          description,
        },
      },
    ];
    const addTask = (taskId: string, status: "not-started" | "completed") => {
      putItem(scope, taskId, "task", "Tied task");
      sqlite.run(
        "INSERT INTO workspace_tasks (workspace_id, item_id, status, project_id) VALUES (?, ?, ?, ?)",
        [scope, taskId, status, project],
      );
      sqlite.run("INSERT INTO workspace_item_tags VALUES (?, ?, ?)", [
        scope,
        taskId,
        tag,
      ]);
      items.push({
        id: taskId,
        kind: "task",
        title: "Tied task",
        updatedAt: 10,
        tagIds: [tag],
        task: {
          status,
          projectId: project,
          revision: id(300),
          createdAt: 1,
          description: "",
          priority: null,
          dueOn: null,
          author: null,
          assignee: null,
          latestRun: null,
        },
      });
    };
    for (let n = 1; n < 54; n++)
      addTask(id(n), n === 2 ? "completed" : "not-started");
    if (source === initial) addTask(unique, "not-started");
    const edges =
      source === extra
        ? [
            {
              kind: "dependency" as const,
              sourceId: duplicate,
              targetId: middle,
            },
            { kind: "dependency" as const, sourceId: middle, targetId: end },
          ]
        : [];
    for (const edge of edges)
      sqlite.run(
        "INSERT INTO workspace_item_edges VALUES (?, 'dependency', ?, ?)",
        [scope, edge.sourceId, edge.targetId],
      );
    const relations = source.initial
      ? [{ firstId: duplicate, secondId: project }]
      : [];
    for (const { firstId, secondId } of relations)
      sqlite.run("INSERT INTO workspace_item_relations VALUES (?, ?, ?)", [
        scope,
        firstId,
        secondId,
      ]);
    data.set(scope, { version: 1, items, relations, edges });
  }

  const workspaces = [initial, extra].toSorted(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const base: SearchFilters = {
    workspaceIds: [],
    type: "tasks",
    tagIds: [],
    query: "tied",
  };
  const fetchPage = async (filters: SearchRequest = base, offset = 0) => {
    const response = await call(
      `${searchApi}?${workspaceSearchParams(filters, offset)}`,
      undefined,
      cookie,
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(SearchResponse)(await response.json());
  };
  const sources = workspaces.map(
    ({ id: workspaceId, name, initial }): ItemSource => ({
      workspaceId,
      name,
      initial,
      writable: true,
      accessRevision: sqlite
        .query<{ revision: string }, [string]>(
          "SELECT revision FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
        )
        .get(workspaceId)!.revision,
    }),
  );
  const replicas = sources.reduce(
    (soup, source) =>
      Soup.receive(soup, {
        source,
        status: "ready",
        progress: 1,
        snapshot: { ...data.get(source.workspaceId)!, source },
      }),
    { ...Soup.initial, sources } as Soup.Model,
  );
  const extraSync = replicas.workspaceSync[extra.id]!;
  const incomplete = Soup.receive(replicas, {
    ...extraSync,
    snapshot: { ...extraSync.snapshot!, tasksVersion: null },
  });
  const fallbackRequest = vi.fn((path: string, init: RequestInit) => {
    expect(
      new URL(path, "https://oneapp.example").searchParams.getAll("workspace"),
    ).toEqual([extra.id]);
    return request(path, { ...init, headers: { ...init.headers, cookie } });
  });
  vi.stubGlobal("fetch", fallbackRequest);
  try {
    for (const sort of ["recent", "title", "workspace"] as const) {
      const filters = { ...base, query: "  TASK\tTiEd ", sort };
      const warmQuery = workspaceQuery(workspaces, replicas, filters, false);
      expect(warmQuery.fallbacks).toEqual([]);
      const mixedQuery = workspaceQuery(workspaces, incomplete, filters, false);
      expect(
        mixedQuery.fallbacks.map(({ workspaceId }) => workspaceId),
      ).toEqual([extra.id]);
      expect(mixedQuery.local.map(({ workspaceId }) => workspaceId)).toEqual([
        initial.id,
      ]);
      fallbackRequest.mockClear();
      const pages = [];
      let fallback = await Effect.runPromise(
        loadSearchFallbacks("owner", mixedQuery.fallbacks, 0),
      );
      for (const offset of [0, searchLimit, 2 * searchLimit]) {
        const remote = await fetchPage(filters, offset);
        const local = searchWorkspaceIndexes(workspaces, data, filters, offset);
        expect(remote).toMatchObject({
          total: 107,
          nextOffset: offset < 100 ? offset + 50 : null,
        });
        expect(remote.results).toEqual(local?.results);
        expect(remote.groups).toEqual(local?.groups);
        expect(remote.workspaces).toEqual(workspaces);
        if (offset === searchLimit)
          fallback = appendWorkspaceResults(
            fallback,
            await Effect.runPromise(
              loadSearchFallbacks("owner", mixedQuery.fallbacks, offset, {
                append: true,
              }),
            ),
          );
        pages.push(...remote.results);
        for (const page of [
          mergeWorkspaceResults(warmQuery, null, offset, sort),
          mergeWorkspaceResults(mixedQuery, fallback, offset, sort),
        ]) {
          expect(page.results.map(searchResultKey)).toEqual(
            pages.map(searchResultKey),
          );
          expect(page.groups).toEqual(remote.groups);
          expect(page.total).toBe(remote.total);
          expect(page.nextOffset).toBe(remote.nextOffset);
        }
      }
      expect(fallbackRequest).toHaveBeenCalledTimes(2);
      expect(pages.filter((row) => row.id === duplicate)).toHaveLength(2);
      expect(new Set(pages.map(searchResultKey)).size).toBe(107);
    }
  } finally {
    vi.unstubAllGlobals();
  }
  expect((await fetchPage({ ...base, workspaceIds: [extra.id] })).total).toBe(
    53,
  );
  for (const [type, key] of [
    ["tag-choices", tag],
    ["projects", project],
  ] as const) {
    const page = await fetchPage({
      ...base,
      type,
      query: "Launch",
      sort: "title",
    });
    expect(page.results).toMatchObject(
      [initial.id, extra.id]
        .toSorted()
        .map((workspaceId) => ({ id: key, workspaceId, title: "Launch" })),
    );
  }
  const launch = {
    ...base,
    type: "all",
    query: "Launch",
    workspaceIds: [initial.id, extra.id],
  } as const;
  const matches = await fetchPage(launch);
  expect(matches).toMatchObject({ total: 2, nextOffset: null });
  expect(matches.results.map(({ kind }) => kind)).toEqual([
    "project",
    "project",
  ]);
  expect(matches.results).toEqual(
    searchWorkspaceIndexes(workspaces, data, launch)?.results,
  );
  expect(await fetchPage({ ...launch, type: "tags" })).toMatchObject({
    total: 0,
    results: [],
  });
  const choices = {
    ...launch,
    type: "relation-choices",
    workspaceIds: [initial.id],
  } as const;
  const localChoices = searchWorkspaceIndex(
    initial,
    data.get(initial.id),
    choices,
  );
  const remoteChoices = await fetchPage(choices);
  expect(localChoices?.map((row) => row.kind)).toEqual(["project", "tag"]);
  expect(remoteChoices.results).toEqual(localChoices);
  expect(
    await fetchPage({ ...choices, workspaceIds: [denied.id] }),
  ).toMatchObject({ results: [], unavailable: true });
  expect(
    (await fetchPage({ ...base, workspaceIds: [initial.id, extra.id] })).total,
  ).toBe(107);
  expect(
    await fetchPage({ ...base, workspaceIds: [initial.id, denied.id] }),
  ).toMatchObject({
    results: [],
    unavailable: true,
  });
  expect(
    (
      await fetchPage({
        ...base,
        workspaceTags: [{ workspaceId: denied.id, id: tag }],
      })
    ).total,
  ).toBeUndefined();
  const tagged = await fetchPage({
    ...base,
    workspaceTags: [{ workspaceId: extra.id, id: tag }],
  });
  expect(tagged.total).toBe(53);
  expect(
    tagged.results.every(
      (row) => row.kind === "task" && row.workspaceId === extra.id,
    ),
  ).toBe(true);
  const multiType: SearchFilters = {
    ...base,
    query: "",
    type: "all",
    types: ["projects", "tasks"],
    sort: "title",
  };
  const mixed = await fetchPage(multiType);
  expect(mixed.total).toBe(109);
  expect(new Set(mixed.results.map(({ kind }) => kind))).toEqual(
    new Set(["project", "task"]),
  );
  expect(mixed.results).toEqual(
    searchWorkspaceIndexes(workspaces, data, multiType)?.results,
  );
  const legacyRelation = {
    ...base,
    query: "",
    type: "projects",
    relatedTo: duplicate,
  } as const;
  for (const workspaceIds of [[], [extra.id]]) {
    const filters = { ...legacyRelation, workspaceIds };
    const server = await fetchPage(filters);
    expect(server.results).toEqual(
      searchWorkspaceIndexes(workspaces, data, filters)?.results,
    );
    expect(server.total).toBe(workspaceIds.length ? 0 : 1);
  }
  const multiFacet = {
    ...multiType,
    workspaceTags: workspaces.map(({ id }) => ({ workspaceId: id, id: tag })),
    workspaceProjects: workspaces.map(({ id }) => ({
      workspaceId: id,
      id: project,
    })),
  };
  expect((await fetchPage(multiFacet)).total).toBe(107);
  const intersected = {
    ...multiFacet,
    workspaceProjects: [{ workspaceId: extra.id, id: project }],
  };
  expect(await fetchPage(intersected)).toMatchObject({
    total: 53,
    results: searchWorkspaceIndexes(workspaces, data, intersected)?.results,
  });
  const ready = {
    ...base,
    ready: true,
    workspaceProjects: [{ workspaceId: extra.id, id: project }],
  };
  const expectedReady = searchWorkspaceIndexes(workspaces, data, ready);
  expect(await fetchPage(ready)).toMatchObject({
    total: 51,
    results: expectedReady?.results,
  });
  expect(expectedReady?.results.some(({ id }) => id === duplicate)).toBe(false);
  // Project task collections include direct dependencies in either direction,
  // as well as membership. The same IDs exist in other workspaces.
  for (const [source, total] of [
    [duplicate, 1],
    [middle, 2],
    [project, 53],
    [tag, 53],
    [unique, 0],
  ] as const) {
    const filters = {
      ...base,
      workspaceProjects: [{ workspaceId: extra.id, id: project }],
      workspaceRelated: { workspaceId: extra.id, id: source },
    };
    const local = searchWorkspaceIndexes(workspaces, data, filters);
    const remote = await fetchPage(filters);
    expect(local?.total).toBe(total);
    expect(remote.total).toBe(total);
    expect(remote.results).toEqual(local?.results);
    if (source === middle)
      expect(remote.results.map((row) => row.id)).toEqual([end, duplicate]);
  }
  for (const [source, total] of [
    [middle, 2],
    [project, 53],
    [tag, 53],
  ] as const) {
    const mixedRelated = {
      ...multiType,
      workspaceRelated: { workspaceId: extra.id, id: source },
    };
    const local = searchWorkspaceIndexes(workspaces, data, mixedRelated);
    const remote = await fetchPage(mixedRelated);
    expect(remote.total).toBe(total);
    expect(remote.results).toEqual(local?.results);
    expect(remote.results.every((row) => row.kind === "task")).toBe(true);
  }
  expect(
    searchWorkspaceIndexes(
      workspaces,
      new Map([[initial.id, data.get(initial.id)!]]),
      base,
    ),
  ).toBeNull();
  const broken = id(800);
  sqlite.run(
    "INSERT INTO workspace_tags VALUES (?, ?, 'Missing item', 'missing item')",
    [extra.id, broken],
  );
  sqlite.run("DELETE FROM workspace_items WHERE workspace_id = ? AND id = ?", [
    extra.id,
    broken,
  ]);
  expect(
    await fetchPage({ ...base, type: "tag-choices", query: "missing item" }),
  ).toMatchObject({
    indexIncomplete: true,
    results: [],
  });

  const itemPath = workspaceItemApi(extra.id, duplicate);
  const read = await call(itemPath, undefined, cookie);
  expect(await read.json()).toMatchObject({
    item: { id: duplicate, workspaceId: extra.id },
    dependsOn: [
      { id: middle, workspaceId: extra.id, status: "completed", blocked: true },
    ],
  });
  expect(
    (await call(workspaceItemApi(denied.id, duplicate), undefined, cookie))
      .status,
  ).toBe(404);
  // Make the excluded tasks newer than the limit so filtering must happen first.
  sqlite.run(
    "UPDATE workspace_items SET updated_at = 11 WHERE workspace_id = ? AND id IN (?, ?, ?)",
    [extra.id, duplicate, middle, end],
  );
  const fetchPrerequisites = (
    workspaceId: string,
    taskId: string,
    q = "tied task",
  ) =>
    call(
      `${workspaceDependencyChoicesApi(workspaceId, taskId)}?${new URLSearchParams({ q })}`,
      undefined,
      cookie,
    );
  const candidates = await fetchPrerequisites(extra.id, middle);
  expect(candidates.status).toBe(200);
  expect((await candidates.json()).map(({ id }: { id: string }) => id)).toEqual(
    Array.from({ length: searchLimit }, (_, index) => id(53 - index)),
  );
  const cycleCandidates = await fetchPrerequisites(extra.id, end);
  expect(
    (await cycleCandidates.json()).map(({ id }: { id: string }) => id),
  ).toEqual(Array.from({ length: searchLimit }, (_, index) => id(53 - index)));
  expect((await fetchPrerequisites(denied.id, duplicate)).status).toBe(404);
  expect(
    await (await fetchPrerequisites(extra.id, end, "no match")).json(),
  ).toEqual([]);
  const edit = (path: string, method = "PUT", access?: string) =>
    request(path, {
      method,
      headers: {
        cookie,
        "x-effect-auth-csrf": "1",
        origin: "https://oneapp.example",
        ...(access ? { [itemsAccessHeader]: access } : {}),
      },
    });
  expect(
    (await edit(`${itemPath}/related/${initial.id}/${middle}`)).status,
  ).toBe(400);
  expect((await edit(`${itemPath}/related/${extra.id}/${unique}`)).status).toBe(
    404,
  );
  expect((await edit(`${itemPath}/related/${extra.id}/${middle}`)).status).toBe(
    204,
  );
  expect(
    (
      await edit(
        `${workspaceItemApi(extra.id, end)}/dependency/${extra.id}/${duplicate}`,
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await fetchPage({
        ...base,
        workspaceRelated: { workspaceId: extra.id, id: duplicate },
      })
    ).results,
  ).toMatchObject([{ id: middle, workspaceId: extra.id }]);
  expect(
    (await edit(`${itemPath}/related/${extra.id}/${middle}`, "DELETE")).status,
  ).toBe(204);

  const grant = sqlite
    .query<{ revision: string }, [string]>(
      "SELECT revision FROM workspace_item_readers WHERE account_id = 'owner' AND workspace_id = ?",
    )
    .get(extra.id)!;
  const previous = itemCursor(
    { workspaceId: extra.id, accessRevision: grant.revision },
    0,
  );
  const current = "b".repeat(32);
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = ? WHERE account_id = 'owner' AND workspace_id = ?",
    [current, extra.id],
  );
  const lookup = (accessRevision: string) =>
    request(
      `${searchApi}?${workspaceSearchParams({ ...base, workspaceIds: [extra.id] })}`,
      { headers: { cookie, [itemsAccessHeader]: accessRevision } },
    );
  expect((await lookup(previous)).status).toBe(itemsAccessChangedStatus);
  expect(
    (await edit(`${itemPath}/related/${extra.id}/${middle}`, "PUT", previous))
      .status,
  ).toBe(404);
  const active = itemCursor(
    { workspaceId: extra.id, accessRevision: current },
    0,
  );
  expect((await lookup(active)).status).toBe(200);
  expect(
    (await edit(`${itemPath}/related/${extra.id}/${middle}`, "PUT", active))
      .status,
  ).toBe(204);

  const tagPath = `${itemPath}/tag/${extra.id}/${tag}`;
  expect((await edit(tagPath, "DELETE", previous)).status).toBe(404);
  expect(
    (await edit(`${itemPath}/tag/${initial.id}/${tag}`, "DELETE", active))
      .status,
  ).toBe(400);
  expect((await edit(tagPath, "DELETE", active)).status).toBe(204);
  expect((await edit(tagPath, "DELETE", active)).status).toBe(204);
  const readDetail = async (path: string) =>
    (await call(path, undefined, cookie)).json();
  expect(await readDetail(itemPath)).toMatchObject({ canEdit: true, tags: [] });
  expect(
    await readDetail(workspaceItemApi(initial.id, duplicate)),
  ).toMatchObject({
    tags: [{ id: tag, name: "Launch" }],
  });
  expect((await edit(tagPath, "PUT", active)).status).toBe(204);
  expect(await readDetail(itemPath)).toMatchObject({
    tags: [{ id: tag, name: "Launch" }],
  });

  sqlite.run(
    "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, 'owner')",
    [denied.id],
  );
  const memberRevision = sqlite
    .query<{ revision: string }, [string]>(
      "SELECT revision FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
    )
    .get(denied.id)!.revision;
  const member = itemCursor(
    { workspaceId: denied.id, accessRevision: memberRevision },
    0,
  );
  const memberPath = workspaceItemApi(denied.id, duplicate);
  sqlite.run(
    "INSERT INTO workspace_item_edges VALUES (?, 'dependency', ?, ?)",
    [denied.id, duplicate, middle],
  );
  expect(await readDetail(memberPath)).toMatchObject({
    canEdit: false,
    dependsOn: [{ id: middle, status: "completed", blocked: false }],
  });
  expect((await fetchPrerequisites(denied.id, duplicate)).status).toBe(404);
  expect(
    (
      await request(workspaceDependencyChoicesApi(extra.id, end), {
        headers: { cookie, [itemsAccessHeader]: previous },
      })
    ).status,
  ).toBe(404);
  expect(
    (await edit(`${memberPath}/related/${denied.id}/${middle}`, "PUT", member))
      .status,
  ).toBe(404);
  const picker = new URLSearchParams({
    type: "items",
    workspace: denied.id,
    linkFrom: duplicate,
  });
  expect(
    await (await call(`${searchApi}?${picker}`, undefined, cookie)).json(),
  ).toMatchObject({ results: [], total: 0, groups: [] });
  const readOnlyFilter = {
    ...base,
    workspaceIds: [denied.id],
    workspaceRelated: { workspaceId: denied.id, id: duplicate },
  };
  expect(await fetchPage(readOnlyFilter)).toMatchObject({
    results: [{ id: middle, workspaceId: denied.id }],
    total: 1,
    groups: [{ workspaceId: denied.id, count: 1 }],
  });
  expect(
    (await edit(`${memberPath}/tag/${denied.id}/${tag}`, "DELETE", member))
      .status,
  ).toBe(404);
  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
    [denied.id],
  );
  expect(await fetchPage(readOnlyFilter)).toMatchObject({
    results: [],
    groups: [],
    total: 0,
    nextOffset: null,
  });
  expect(
    (
      await request(memberPath, {
        headers: { cookie, [itemsAccessHeader]: member },
      })
    ).status,
  ).toBe(404);
});

it("keeps personal definitions private after access loss and preserves legacy bookmarks and undo across upgrade", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite, undefined, "personal_views");
  const { call, cookies, env, signIn, request, applyRemainingMigrations } =
    fixture;
  const cookie = cookies(await signIn(password));
  const pilot = await invitePilot({ ...fixture, session: cookie });
  screenPilotPasswords();
  try {
    expect(
      (
        await call(redeemInvitationPath, {
          secret: pilot.secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilotCookie = cookies(await signIn(pilotPassword, pilotEmail));
  const old = id(30);
  const token = id(31);
  const legacy = await writeTaskView(
    env.DB,
    "owner",
    { _tag: "Create", id: old },
    1,
  );
  await writeTaskView(
    env.DB,
    "owner",
    { _tag: "Delete", id: old, receipt: token },
    2,
  );
  const legacySearch: SavedViewDefinition = {
    source: "search",
    query: { type: "tasks", query: "Legacy title", tagIds: [] },
    layout: "list",
    grouped: false,
    sort: "default",
    columns: ["title"],
  };
  const write = (path: string, input: object) =>
    request(path, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
        origin: "https://oneapp.example",
        "x-effect-auth-csrf": "1",
        [itemsAccountHeader]: "owner",
      },
      body: JSON.stringify(input),
    });
  const original = (await (
    await write(savedViewsApi, {
      _tag: "Create",
      id: id(32),
      name: "Legacy search",
      definition: legacySearch,
    })
  ).json()) as SavedView;
  await applyRemainingMigrations();
  expect(await listTaskViews(env.DB, "owner")).toEqual([]);
  expect(
    await writeTaskView(
      env.DB,
      "owner",
      { _tag: "Restore", id: old, receipt: token },
      3,
    ),
  ).toEqual(legacy);
  expect(await listTaskViews(env.DB, "owner")).toEqual([legacy]);
  const renamedLegacy = await writeTaskView(
    env.DB,
    "owner",
    {
      _tag: "Rename",
      id: old,
      name: "After upgrade",
    },
    4,
  );
  await writeTaskView(
    env.DB,
    "owner",
    { _tag: "Delete", id: old, receipt: token },
    5,
  );
  expect(await listTaskViews(env.DB, "owner")).toEqual([]);
  expect(
    await writeTaskView(
      env.DB,
      "owner",
      { _tag: "Restore", id: old, receipt: token },
      6,
    ),
  ).toEqual(renamedLegacy);
  const second = workspace(103);
  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', 'Private owner source')",
    [second.id],
  );
  sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, 1)", [
    second.id,
    pilot.accountId,
    id(777),
  ]);
  const filters: SearchFilters = {
    type: "tasks",
    query: "Private phrase",
    tagIds: [],
    workspaceIds: [second.id],
  };
  const definition = {
    ...legacySearch,
    query: filters,
    columns: ["title", "workspace"],
  };
  const personal = id(33);
  const post = (input: object) => write(personalViewsApi, input);
  const list = (account = "owner") =>
    request(personalViewsApi, {
      headers: { cookie, [itemsAccountHeader]: account },
    });
  const create = await post({
    _tag: "Create",
    id: personal,
    name: "Personal only",
    definition,
  });
  expect(create.status).toBe(200);
  const saved = (await create.json()) as SavedView;
  expect(await (await list()).json()).toEqual([saved]);
  expect((await list("other")).status).toBe(403);
  const pilotViews = await request(personalViewsApi, {
    headers: { cookie: pilotCookie, [itemsAccountHeader]: pilot.accountId },
  });
  expect(pilotViews.status).toBe(200);
  expect(await pilotViews.json()).toEqual([]);
  expect(
    sqlite.query("SELECT * FROM workspace_items WHERE id = ?").get(personal),
  ).toBeNull();
  expect(
    sqlite.query("SELECT * FROM saved_views WHERE item_id = ?").get(personal),
  ).toBeNull();
  expect(
    (
      await write(savedViewsApi, {
        _tag: "Update",
        ...original,
        name: "Legacy renamed",
      })
    ).status,
  ).toBe(200);
  expect(
    (await post({ _tag: "Update", ...saved, name: "Personal renamed" })).status,
  ).toBe(200);
  expect(
    (await post({ _tag: "Delete", id: personal, revision: saved.revision }))
      .status,
  ).toBe(409);
  const renamed = ((await (await list()).json()) as SavedView[])[0]!;
  sqlite.run("DELETE FROM teams WHERE id = ?", [second.id]);
  const response = await call(
    `${searchApi}?${workspaceSearchParams(filters)}`,
    undefined,
    cookie,
  );
  expect(await response.json()).toMatchObject({
    unavailable: true,
    results: [],
  });
  expect(await (await list()).json()).toEqual([renamed]);
  expect(
    (await post({ _tag: "Delete", id: personal, revision: renamed.revision }))
      .status,
  ).toBe(204);
  expect(await (await list()).json()).toEqual([]);
});
