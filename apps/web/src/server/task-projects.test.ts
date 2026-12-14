import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import {
  ItemPage,
  itemsAccountHeader,
  itemsVersionHeader,
  type IndexedProject,
} from "../item-sync-contract.ts";
import { ItemId } from "../items-contract.ts";
import {
  type Project,
  projectDescriptionLimit,
  projectsChanged,
  taskProjectsApi,
} from "../task-projects-contract.ts";
import { Task, taskApi, tasksApi } from "../tasks-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { listItemRelations, setItemRelation } from "./item-relations-store.ts";
import { readItemPage } from "./item-sync.ts";
import {
  listTaskProjects,
  projectsByIdsStatement,
} from "./task-projects-store.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

const projectChange = (
  id: string,
  title: string,
  updatedAt: number,
  project: IndexedProject,
) => ({
  kind: "item",
  id,
  value: { id, kind: "project", title, updatedAt, tagIds: [], project },
});

it("backfills project items without reassigning IDs or turning task membership into links", async () => {
  using sqlite = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  const migration = files.find((file) => file.includes("_project_items/"))!;
  for (const file of files.filter((file) => file < migration))
    sqlite.exec(await Bun.file(root + file).text());
  const id = crypto.randomUUID();
  const task = crypto.randomUUID();
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1');
    INSERT INTO task_projects VALUES ('${id}', 'owner', 'Roadmap', 'git@example.net:repo', 'develop', 123);
    INSERT INTO items VALUES ('owner', '${id}', 'file', 'Keep', 'r', 1, 1),
      ('other', '${id}', 'file', 'Other', 'r', 1, 1),
      ('owner', '${task}', 'task', 'Member', 'r', 1, 1);
    INSERT INTO tasks (account_id, item_id, status, project_id) VALUES ('owner', '${task}', 'not-started', '${id}');
    INSERT INTO project_chat_sessions VALUES ('${id}', 'session', 'git@example.net:repo', 'develop');
  `);
  const sql = await Bun.file(root + migration).text();
  const migrate = sqlite.transaction(() => sqlite.exec(sql));
  expect(migrate).toThrow();
  expect(
    sqlite
      .query("SELECT title FROM items WHERE account_id = 'owner' AND id = ?")
      .get(id),
  ).toEqual({ title: "Keep" });
  sqlite.run("DELETE FROM items WHERE account_id = 'owner' AND id = ?", [id]);
  const db = testD1Database(sqlite);
  const cursor = () =>
    sqlite
      .query<{ version: number }, []>(
        "SELECT max(version) AS version FROM item_changes WHERE account_id = 'owner'",
      )
      .get()!.version;
  const before = cursor();
  migrate();
  const backfilled = cursor();
  for (const file of files.filter((file) => file > migration))
    sqlite.exec(await Bun.file(root + file).text());
  const page = await readItemPage(db, "owner", before);
  expect(page.version).toBe(backfilled);
  expect(page.projectsComplete).toBe(true);
  expect(page.changes).toEqual([
    projectChange(id, "Roadmap", 123, {
      createdAt: 123,
      repositoryUrl: "git@example.net:repo",
      baseBranch: "develop",
      description: "",
    }),
  ]);
  expect((await readItemPage(db, "other", 0)).changes).toMatchObject([
    { id, value: { kind: "file", title: "Other" } },
  ]);
  expect(await listItemRelations(db, "owner", id)).toEqual([]);
  expect(sqlite.query("SELECT project_id FROM tasks").get()).toEqual({
    project_id: id,
  });
  expect(
    sqlite.query("SELECT project_id FROM project_chat_sessions").get(),
  ).toEqual({ project_id: id });
  expect(await listTaskProjects(db, "owner")).toEqual([
    {
      id,
      name: "Roadmap",
      repositoryUrl: "git@example.net:repo",
      baseBranch: "develop",
    },
  ]);
  expect((await readItemPage(db, "owner", page.version)).changes).toEqual([]);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("syncs complete projects and explicit links while keeping task references and older clients summary-only", async () => {
  using sqlite = new Database(":memory:");
  const publish = vi.fn(async () => {});
  const { call, cookies, env, signIn, request, origin } = await setupWorker(
    sqlite,
    {
      INBOX_UPDATES: {
        getByName: () => ({ publish }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
    },
  );
  const cookie = cookies(await signIn(password));
  const project: Project = {
    id: crypto.randomUUID(),
    name: "Launch",
    repositoryUrl: "git@example.net:private/repo.git",
    baseBranch: "private-branch",
  };
  const { id } = project;
  const file = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO items VALUES ('owner', ?, 'file', 'Brief', 'r', 1, 1)",
    [file],
  );
  const create = (id: string) =>
    call(taskProjectsApi, { ...project, id }, cookie);
  for (const method of ["GET", "POST", "PUT"]) {
    const denied = await request(taskProjectsApi, {
      method,
      headers: {
        cookie,
        origin,
        [itemsAccountHeader]: "other",
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(project) }),
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.has(itemsVersionHeader)).toBe(false);
  }
  expect((await create(file)).status).toBe(409);
  expect(() =>
    sqlite.run(
      "INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at) VALUES (?, 'owner', 'Collision', 'git@example.net:repo', 'main', 1)",
      [file],
    ),
  ).toThrow("Project item ID is in use");
  expect(sqlite.query("SELECT * FROM task_projects").all()).toEqual([]);
  expect(publish).not.toHaveBeenCalled();
  const before = await readItemPage(env.DB, "owner", 0);
  const response = await create(id);
  expect(response.status).toBe(201);
  const replay = await create(id);
  expect(replay.status).toBe(201);
  expect(
    (await call(tasksApi, { id, title: "Collision" }, cookie)).status,
  ).toBe(409);
  expect(publish).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith(projectsChanged, "owner");
  const row = () =>
    sqlite
      .query<
        { revision: string; created_at: number; updated_at: number },
        [string]
      >(
        "SELECT revision, created_at, updated_at FROM items WHERE account_id = 'owner' AND id = ? AND kind='project'",
      )
      .get(id)!;
  const created = row();
  expect(Schema.is(ItemId)(created.revision)).toBe(true);
  expect(created.updated_at).toBe(created.created_at);
  const page = await readItemPage(env.DB, "owner", before.version);
  expect(response.headers.get(itemsVersionHeader)).toBe(String(page.version));
  expect(replay.headers.get(itemsVersionHeader)).toBe(String(page.version));
  const details = {
    createdAt: created.created_at,
    repositoryUrl: project.repositoryUrl,
    baseBranch: project.baseBranch,
    description: "",
  };
  expect(Schema.is(ItemPage)(page)).toBe(true);
  expect(page.changes).toEqual([
    projectChange(id, project.name, created.updated_at, details),
  ]);
  for (const format of ["4", "3", "2", ""]) {
    const old = await readItemPage(env.DB, "owner", before.version, format);
    expect(old).not.toHaveProperty("projectsComplete");
    expect(old.changes).toEqual([
      {
        kind: "item",
        id,
        value: {
          kind: "project",
          id,
          title: project.name,
          tagIds: [],
          updatedAt: created.updated_at,
        },
      },
    ]);
  }
  expect(await setItemRelation(env.DB, "owner", file, id, true)).toBe(true);
  expect(await listItemRelations(env.DB, "owner", id)).toEqual([
    { id: file, kind: "file", title: "Brief" },
  ]);
  expect(await listItemRelations(env.DB, "other", id)).toBeNull();
  const [firstId, secondId] = [file, id].sort();
  const pair = { kind: "related", firstId, secondId, linked: true };
  const linked = await readItemPage(env.DB, "owner", page.version);
  expect(linked.changes).toEqual([pair]);
  // A historical catalog key must not strand a write at a cursor the
  // modern item reader can never reach.
  sqlite.run(
    "INSERT INTO item_changes (account_id, resource, id, version) VALUES ('owner','tag',?,?)",
    [crypto.randomUUID(), linked.version + 1],
  );
  const projects = await request(taskProjectsApi, {
    headers: { cookie, [itemsAccountHeader]: "owner" },
  });
  expect(projects.headers.get(itemsVersionHeader)).toBe(String(linked.version));
  expect(await projects.json()).toEqual([project]);
  expect((await create(id)).headers.get(itemsVersionHeader)).toBe(
    String(linked.version),
  );
  const edit = (baseBranch = project.baseBranch, description?: string) =>
    request(taskProjectsApi, {
      method: "PUT",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({
        ...project,
        name: "Released",
        baseBranch,
        description,
      }),
    });
  expect((await edit()).status).toBe(200);
  expect((await edit()).status).toBe(200);
  expect(publish).toHaveBeenCalledTimes(2);
  const updated = row();
  expect(updated.revision).not.toBe(created.revision);
  expect(updated.created_at).toBe(created.created_at);
  expect(updated.updated_at).toBeGreaterThan(created.updated_at);
  const renamed = await readItemPage(env.DB, "owner", linked.version);
  expect(renamed.changes).toEqual([
    projectChange(id, "Released", updated.updated_at, details),
  ]);
  expect(await listItemRelations(env.DB, "owner", file)).toEqual([
    { id, kind: "project", title: "Released" },
  ]);
  expect((await edit("new-branch")).status).toBe(200);
  expect(publish).toHaveBeenCalledTimes(3);
  const changed = await readItemPage(env.DB, "owner", renamed.version);
  expect(changed.changes).toEqual([
    projectChange(id, "Released", row().updated_at, {
      ...details,
      baseBranch: "new-branch",
    }),
  ]);
  const description = "Private plans\n\n<unformatted text>";
  const described = await edit("new-branch", description);
  expect(await described.json()).toMatchObject({ description });
  expect(publish).toHaveBeenCalledTimes(4);
  expect(publish).toHaveBeenLastCalledWith(projectsChanged, "owner");
  const describedPage = await readItemPage(env.DB, "owner", changed.version);
  expect(described.headers.get(itemsVersionHeader)).toBe(
    String(describedPage.version),
  );
  expect(describedPage.changes).toEqual([
    projectChange(id, "Released", row().updated_at, {
      ...details,
      baseBranch: "new-branch",
      description,
    }),
  ]);
  expect(
    await listTaskProjects(env.DB, "owner", { query: "", limit: 5, offset: 0 }),
  ).toEqual([{ ...project, name: "Released", baseBranch: "new-branch" }]);
  expect(
    (await projectsByIdsStatement(env.DB, "owner", [id]).all()).results,
  ).toEqual([{ ...project, name: "Released", baseBranch: "new-branch" }]);
  expect((await edit("new-branch", description)).status).toBe(200);
  expect(publish).toHaveBeenCalledTimes(4);
  sqlite.run("DELETE FROM task_projects WHERE id = ?", [id]);
  expect(
    (await readItemPage(env.DB, "owner", describedPage.version)).changes,
  ).toEqual([
    { ...pair, linked: false },
    { kind: "item", id, value: null },
  ]);
  expect(await listItemRelations(env.DB, "owner", file)).toEqual([]);
});

it("validates projects and persists task associations within the current account", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite);
  const { call, cookies, origin, request, signIn } = fixture;
  const session = cookies(await signIn(password));
  const send = (
    path: string,
    method: "PUT" | "GET",
    cookie: string,
    body?: unknown,
  ) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const project = {
    id: crypto.randomUUID(),
    name: "Workspace repository",
    repositoryUrl: "https://example.net/workspace/repo.git",
    baseBranch: "main",
  };
  expect((await call(taskProjectsApi)).status).toBe(401);
  for (const invalid of [
    { name: " " },
    { description: "x".repeat(projectDescriptionLimit + 1) },
    { description: null },
    { repositoryUrl: "/local/repo" },
    { repositoryUrl: "https://user:secret@example.net/workspace/repo.git" },
    { baseBranch: "release..current" },
  ]) {
    expect(
      (await call(taskProjectsApi, { ...project, ...invalid }, session)).status,
    ).toBe(400);
  }
  const description = "First line\nSecond line";
  const created = await call(
    taskProjectsApi,
    { ...project, description },
    session,
  );
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ ...project, description });
  const edited = {
    ...project,
    name: "Application",
    repositoryUrl: "git@example.net:workspace/application.git",
    baseBranch: "release/current",
  };
  // Older clients post only the original project fields.
  expect(
    await (await send(taskProjectsApi, "PUT", session, edited)).json(),
  ).toEqual({ ...edited, description });
  expect(await (await send(taskProjectsApi, "GET", session)).json()).toEqual([
    { ...edited, description },
  ]);

  const invitation = await invitePilot({ ...fixture, session });
  screenPilotPasswords();
  try {
    const redeemed = await call(redeemInvitationPath, {
      secret: invitation.secret,
      newPassword: pilotPassword,
    });
    expect(redeemed.ok).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = cookies(await signIn(pilotPassword, pilotEmail));
  const otherProjects = await send(taskProjectsApi, "GET", pilot);
  expect(otherProjects.headers.get(itemsVersionHeader)).toBe("0");
  expect(await otherProjects.json()).toEqual([]);
  expect(
    (
      await send(taskProjectsApi, "PUT", pilot, {
        ...edited,
        description: "Other",
      })
    ).status,
  ).toBe(404);
  expect(await (await send(taskProjectsApi, "GET", session)).json()).toEqual([
    { ...edited, description },
  ]);
  const cleared = await send(taskProjectsApi, "PUT", session, {
    ...edited,
    description: "",
  });
  expect(await cleared.json()).toEqual(edited);
  expect(await (await send(taskProjectsApi, "GET", session)).json()).toEqual([
    edited,
  ]);

  const draft = { id: crypto.randomUUID(), title: "Project task" };
  expect(
    (await call(tasksApi, { ...draft, projectId: project.id }, pilot)).status,
  ).toBe(409);
  const existing = Schema.decodeUnknownSync(Task)(
    await (await call(tasksApi, draft, session)).json(),
  );
  expect(existing.projectId).toBeNull();
  const update = (input: unknown, cookie = session, id = existing.id) =>
    send(taskApi(id), "PUT", cookie, input);
  const assigned = Schema.decodeUnknownSync(Task)(
    await (await update({ ...existing, projectId: project.id })).json(),
  );
  expect(assigned.projectId).toBe(project.id);
  const { projectId, ...legacyUpdate } = assigned;
  const stillAssigned = Schema.decodeUnknownSync(Task)(
    await (await update({ ...legacyUpdate, status: "in-review" })).json(),
  );
  expect(stillAssigned.projectId).toBe(projectId);
  expect(
    await (await update({ ...stillAssigned, projectId: null })).json(),
  ).toMatchObject({ projectId: null });

  const pilotTask = Schema.decodeUnknownSync(Task)(
    await (await call(tasksApi, draft, pilot)).json(),
  );
  expect(
    (await update({ ...pilotTask, projectId: project.id }, pilot, pilotTask.id))
      .status,
  ).toBe(400);
  expect(await (await send(tasksApi, "GET", pilot)).json()).toMatchObject({
    tasks: [{ id: pilotTask.id, projectId: null }],
  });
});
