import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { filesAccountHeader } from "../files-contract.ts";
import {
  editorHeaders,
  filesVersionHeader,
  itemsAccessChangedStatus,
  itemsAccessHeader,
  itemsVersionHeader,
} from "../item-sync-contract.ts";
import { Tag, tagsApi } from "../items-contract.ts";
import { taskScreenshotMarkdown } from "../task-image-markdown.ts";
import { taskProjectsApi } from "../task-projects-contract.ts";
import {
  Task,
  taskApi,
  tasksAccountHeader,
  tasksVersionHeader,
} from "../tasks-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import {
  createTaskProject,
  readProjectsWithVersion,
  updateTaskProject,
} from "./task-projects-store.ts";
import { createTask, deleteTask, getTask, updateTask } from "./tasks-store.ts";
import {
  password,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";
import {
  listItemSources,
  readableWorkspaceIndexes,
} from "./workspace-access.ts";

const accountId = "owner";
const workspaceId = crypto.randomUUID();
const readOnlyId = crypto.randomUUID();
const id = crypto.randomUUID();
const path = taskApi(id);
const project = {
  id: crypto.randomUUID(),
  name: "Team project",
  repositoryUrl: "https://example.test/repo",
  baseBranch: "main",
  description: "Original notes",
};

const fixture = async (sqlite: Database) => {
  const changes: unknown[] = [];
  const {
    env: { DB: db },
    request,
    signIn,
    cookies,
    origin,
  } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({
        publish: async (change: unknown) => changes.push(change),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const cookie = cookies(await signIn(password));
  sqlite.run(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, 'r')",
  );
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Team', 'owner'), (?, 'Read only', 'other')",
    [workspaceId, readOnlyId],
  );
  sqlite.run("INSERT INTO team_memberships VALUES (?, 'owner', ?, 1)", [
    readOnlyId,
    crypto.randomUUID(),
  ]);
  sqlite.run(
    "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, 'owner')",
    [readOnlyId],
  );
  await createTaskProject(db, accountId, { ...project, name: "Personal" }, 1);
  const personal = (
    await createTask(
      db,
      { accountId, kind: "owner" },
      { id, title: "Personal task" },
      1,
    )
  ).task!;
  // A revision check alone would allow an edit of the same private ID.
  sqlite.run(
    `INSERT INTO workspace_items VALUES
       (?1, ?2, 'task', 'Team task', ?3, 1, 1),
       (?1, ?4, 'project', ?5, ?6, 1, 1)`,
    [
      workspaceId,
      id,
      personal.revision,
      project.id,
      project.name,
      crypto.randomUUID(),
    ],
  );
  sqlite.run(
    "INSERT INTO workspace_tasks (workspace_id, item_id, author, author_account_id) VALUES (?, ?, 'owner', 'other')",
    [workspaceId, id],
  );
  sqlite.run(
    "INSERT INTO workspace_task_projects VALUES (?, ?, ?, ?, ?, 1, ?)",
    [
      workspaceId,
      project.id,
      project.name,
      project.repositoryUrl,
      project.baseBranch,
      project.description,
    ],
  );
  const actor = workspaceActorFixture(sqlite, accountId);
  const sources = (await listItemSources(db, actor))!;
  const source = sources.find((s) => s.workspaceId === workspaceId)!;
  const readOnly = sources.find((s) => s.workspaceId === readOnlyId)!;
  const scope = {
    workspaceId,
    accountId,
    guard: () => {
      const grant = readableWorkspaceIndexes(actor, source.accessRevision);
      return {
        sql: `EXISTS (SELECT 1 FROM (${grant.sql}) WHERE id = ? AND writable)`,
        bindings: [...grant.bindings, workspaceId],
      };
    },
  };
  const task = (await getTask(db, scope, id))!;
  const version = () =>
    sqlite
      .query<{ version: number }, [string]>(
        "SELECT max(version) AS version FROM workspace_item_changes WHERE workspace_id = ?",
      )
      .get(workspaceId)!.version;
  const headers: Record<string, string> = {
    [tasksAccountHeader]: accountId,
    ...editorHeaders(source),
  };
  const call = (
    method: string,
    url: string,
    body?: object,
    selection: Record<string, string> = headers,
  ) =>
    request(url, {
      method,
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        ...selection,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  return {
    db,
    scope,
    personal,
    task,
    version,
    source,
    readOnly,
    call,
    headers,
    changes,
  };
};

it("edits and deletes the selected workspace task and returns its scoped tag, task and conflict receipts", async () => {
  using sqlite = new Database(":memory:");
  const { db, scope, personal, task, version, call, source, changes } =
    await fixture(sqlite);
  expect(task).toMatchObject({
    title: "Team task",
    author: "contributor",
    latestRun: null,
  });
  const before = version();
  for (const change of [
    { assignee: "oru" },
    { tagIds: [crypto.randomUUID()] },
    { projectId: crypto.randomUUID() },
    { description: taskScreenshotMarkdown(id, crypto.randomUUID(), "Missing") },
  ])
    expect((await call("PUT", path, { ...task, ...change })).status).toBe(400);
  expect(version()).toBe(before);
  const create = await call("POST", tagsApi, { name: "Focus" });
  expect(create.status).toBe(200);
  const tag = Schema.decodeUnknownSync(Tag)(await create.json());
  for (const header of [
    itemsVersionHeader,
    tasksVersionHeader,
    filesVersionHeader,
  ])
    expect(create.headers.get(header)).toBe(String(version()));
  const existing = await call(
    "POST",
    tagsApi,
    { name: "focus" },
    {
      [filesAccountHeader]: accountId,
      ...editorHeaders(source),
    },
  );
  expect(await existing.json()).toEqual(tag);
  expect(await (await call("GET", tagsApi, undefined, {})).json()).toEqual([]);
  const input = {
    ...task,
    title: "Updated team task",
    priority: "high",
    dueOn: "2027-02-03",
    status: "in-review",
    assignee: "owner",
    tagIds: [tag.id],
    projectId: project.id,
  };
  const updated = await call("PUT", path, input);
  expect(updated.status).toBe(200);
  expect(updated.headers.get(tasksVersionHeader)).toBe(String(version()));
  const current = Schema.decodeUnknownSync(Task)(await updated.json());
  expect(current).toEqual({
    ...input,
    updatedAt: expect.any(Number),
    revision: expect.any(String),
  });
  expect(await getTask(db, scope, id)).toEqual(current);
  expect(current.revision).not.toBe(task.revision);
  const conflict = await call("PUT", path, task);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual(current);
  expect((await call("DELETE", path, task)).status).toBe(409);
  expect((await call("DELETE", path, current)).status).toBe(204);
  expect(await getTask(db, scope, id)).toBeNull();
  expect(await getTask(db, accountId, id)).toEqual(personal);
  expect(changes).toContainEqual({
    type: "items.workspace-changed",
    workspaceId,
    accessRevision: source.accessRevision,
  });
});

it("publishes shared project edits once without changing a private project of the same ID", async () => {
  using sqlite = new Database(":memory:");
  const { db, call, version } = await fixture(sqlite);
  const personal = await readProjectsWithVersion(db, accountId);
  expect(await (await call("GET", taskProjectsApi)).json()).toEqual([project]);
  const before = version();
  const changed = { ...project, description: "Revised notes" };
  for (let i = 0; i < 2; i++) {
    const saved = await call("PUT", taskProjectsApi, changed);
    expect(saved.status).toBe(200);
    expect(saved.headers.get(itemsVersionHeader)).toBe(String(before + 1));
    expect(await saved.json()).toEqual(changed);
  }
  const renamed = {
    ...changed,
    name: "Launch",
    repositoryUrl: "https://example.test/launch",
    baseBranch: "release",
  };
  expect((await call("PUT", taskProjectsApi, renamed)).status).toBe(200);
  expect(version()).toBe(before + 2);
  expect(await (await call("GET", taskProjectsApi)).json()).toEqual([renamed]);
  expect(
    sqlite
      .query(
        "SELECT title FROM workspace_items WHERE workspace_id = ? AND id = ?",
      )
      .get(workspaceId, project.id),
  ).toEqual({ title: renamed.name });
  expect(await readProjectsWithVersion(db, accountId)).toEqual(personal);
});

it("rejects mixed, read-only and stale workspace selections without falling back to the private task", async () => {
  using sqlite = new Database(":memory:");
  const { db, personal, headers, readOnly, call, source, task, version } =
    await fixture(sqlite);
  const before = version();
  const save = (selection: Record<string, string>) =>
    call("PUT", path, { ...task, title: "Blocked" }, selection);
  expect((await save({ [workspaceIdHeader]: workspaceId })).status).toBe(400);
  expect(
    (await save({ ...headers, [tasksAccountHeader]: "other" })).status,
  ).toBe(403);
  expect((await call("POST", taskProjectsApi, project)).status).toBe(400);
  for (const invalid of [
    editorHeaders(source),
    { [itemsAccessHeader]: headers[itemsAccessHeader]! },
    { ...headers, [workspaceIdHeader]: readOnlyId },
    { ...headers, ...editorHeaders(readOnly) },
  ])
    expect((await save(invalid)).status).toBe(itemsAccessChangedStatus);
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16))) WHERE workspace_id = ?",
    [workspaceId],
  );
  expect((await save(headers)).status).toBe(itemsAccessChangedStatus);
  expect((await call("DELETE", path, task)).status).toBe(
    itemsAccessChangedStatus,
  );
  expect((await call("GET", taskProjectsApi)).status).toBe(
    itemsAccessChangedStatus,
  );
  expect((await call("PUT", taskProjectsApi, project)).status).toBe(
    itemsAccessChangedStatus,
  );
  expect((await call("POST", tagsApi, { name: "Blocked" })).status).toBe(
    itemsAccessChangedStatus,
  );
  expect(version()).toBe(before);
  expect(await getTask(db, accountId, id)).toEqual(personal);
});

it("rechecks a revoked grant in the transaction before writes, deletion and cleanup", async () => {
  using sqlite = new Database(":memory:");
  const { db, scope, task, version } = await fixture(sqlite);
  const before = version();
  sqlite.run(
    `INSERT INTO workspace_task_attachments
       (workspace_id, task_id, id, name, media_type, size, created_at, state, object_key)
       VALUES (?, ?, ?, 'image.png', 'image/png', 1, 1, 'ready', 'team-image')`,
    [workspaceId, id, crypto.randomUUID()],
  );
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16))) WHERE workspace_id = ?",
    [workspaceId],
  );
  expect(await getTask(db, scope, id)).toBeNull();
  expect((await readProjectsWithVersion(db, scope)).projects).toEqual([]);
  expect(
    (await updateTask(db, scope, id, { ...task, title: "Blocked" }, 3)).status,
  ).toBe("missing");
  expect(
    (await updateTaskProject(db, scope, { ...project, name: "Blocked" }))
      .project,
  ).toBeNull();
  expect((await deleteTask(db, scope, id, task.revision)).status).toBe(
    "missing",
  );
  expect(version()).toBe(before);
  expect(
    sqlite
      .query(
        "SELECT * FROM workspace_deleted_task_attachments WHERE object_key = 'team-image'",
      )
      .get(),
  ).toBeNull();
  await expect(
    getTask(db, { ...scope, accountId: "other" }, id),
  ).rejects.toThrow("Workspace unavailable");
});
