import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it, vi } from "@effect/vitest";
import { taskRunnerMcpPath, taskRunnerScope } from "@orumai/core/cli-auth";
import { Database } from "bun:sqlite";
import { TaskQueue } from "../../../../scripts/task-runner/queue.ts";
import { usersPath } from "../account-invitation-contract.ts";
import { itemDependencyApi } from "../item-relations-contract.ts";
import { tagsApi } from "../items-contract.ts";
import {
  taskAttachmentApi,
  taskAttachmentObjectKey,
} from "../task-attachment-contract.ts";
import { taskScreenshotMarkdown } from "../task-image-markdown.ts";
import { taskProjectsApi } from "../task-projects-contract.ts";
import { taskRunLeasesPath } from "../task-run-contract.ts";
import { taskApi, tasksApi, type Task } from "../tasks-contract.ts";
import {
  transferWorkspaceApi,
  workspaceIdHeader,
} from "../workspaces-contract.ts";
import { getTaskDependencies } from "./item-relations-store.ts";
import { probeItemScope, readProbeItemPage } from "./item-sync.ts";
import { mcpRequest } from "./mcp-test-fixture.ts";
import { listProjectChannels } from "./project-chat-store.ts";
import { collectTaskAttachments } from "./task-attachments-store.ts";
import { claimTaskRun } from "./task-runs-store.ts";
import { getTask, listTasks } from "./tasks-store.ts";
import {
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("upgrades an active runner, indirect dependencies, Chat references and screenshots in place", async () => {
  using sqlite = new Database(":memory:");
  const screenshot = new Uint8Array([137, 80, 78, 71]);
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    get: async (key: string) =>
      objects.has(key) ? new Response(new Uint8Array(objects.get(key)!)) : null,
    delete: async (keys: string[]) => {
      for (const key of keys) objects.delete(key);
    },
  } as unknown as R2Bucket;
  const fixture = await setupWorker(
    sqlite,
    { FILE_UPLOADS: bucket },
    "workspace_tasks",
  );
  const {
    call,
    request,
    signIn,
    cookies,
    env: { DB: db },
  } = fixture;
  const project = {
    id: crypto.randomUUID(),
    name: "Original Orumai project",
    repositoryUrl: "https://github.com/example/orumai",
    baseBranch: "main",
  };
  const running = crypto.randomUUID();
  const middle = crypto.randomUUID();
  const blocked = crypto.randomUUID();
  const attachment = crypto.randomUUID();
  const draft = crypto.randomUUID();
  const image = crypto.randomUUID();
  const receipt = crypto.randomUUID();
  const tag = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const claim = crypto.randomUUID();
  const assignment = crypto.randomUUID();
  const chat = crypto.randomUUID();
  const taskIds = [running, middle, blocked];
  const blockedRevision = crypto.randomUUID();
  const revisions = [claim, crypto.randomUUID(), blockedRevision];
  const now = Date.now();
  sqlite.run("INSERT INTO task_projects VALUES (?, 'owner', ?, ?, ?, ?, '')", [
    project.id,
    project.name,
    project.repositoryUrl,
    project.baseBranch,
    now,
  ]);
  sqlite.run("INSERT INTO project_chat_sessions VALUES (?, ?, ?, ?)", [
    project.id,
    chat,
    project.repositoryUrl,
    project.baseBranch,
  ]);
  for (const [index, id] of taskIds.entries()) {
    sqlite.run("INSERT INTO items VALUES ('owner', ?, 'task', ?, ?, ?, ?)", [
      id,
      ["Running", "Reviewed", "Blocked"][index]!,
      revisions[index]!,
      now + index,
      now + index,
    ]);
    sqlite.run(
      "INSERT INTO tasks (account_id,item_id,status,author,assignee,project_id) VALUES ('owner', ?, ?, ?, 'oru', ?)",
      [
        id,
        ["in-progress", "completed", "not-started"][index]!,
        index === 0 ? "owner" : "oru",
        project.id,
      ],
    );
  }
  sqlite.run(
    "INSERT INTO item_edges VALUES ('owner','dependency',?,?),('owner','dependency',?,?)",
    [blocked, middle, middle, running],
  );
  sqlite.run("INSERT INTO tags VALUES ('owner', ?, 'Ready', 'ready')", [tag]);
  sqlite.run("INSERT INTO item_tags VALUES ('owner', ?, ?)", [blocked, tag]);
  sqlite.run(
    `INSERT INTO task_runs
      (account_id,task_id,id,claim_revision,assignment_request_revision,phase,started_at,updated_at,expires_at)
      VALUES ('owner',?,?,?,?,'setup',?,?,?)`,
    [running, runId, claim, assignment, now, now, now + 90_000],
  );
  sqlite.run(
    `INSERT INTO task_attachments (account_id,task_id,id,name,media_type,size,created_at,state)
      VALUES ('owner',?,?,'old.png','image/png',4,?,'ready')`,
    [running, attachment, now],
  );
  sqlite.run(
    `INSERT INTO task_attachment_drafts
      (account_id,task_id,id,name,media_type,size,created_at,state,object_id,sha256,author)
      VALUES ('owner',?,?,'draft.png','image/png',4,?,'staged',?,'fixture','owner')`,
    [draft, attachment, now, image],
  );
  sqlite.run("INSERT INTO deleted_task_attachments VALUES ('owner',?,?,?)", [
    running,
    receipt,
    now,
  ]);
  const oldKey = taskAttachmentObjectKey("owner", running, attachment);
  const draftKey = taskAttachmentObjectKey("owner", draft, image);
  const deletedKey = taskAttachmentObjectKey("owner", running, receipt);
  for (const key of [oldKey, draftKey, deletedKey])
    objects.set(key, screenshot);

  const secret = `one_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)),
  ).toHex();
  sqlite.run(
    "INSERT INTO cli_tokens (id,owner_id,label,digest,created_at,scopes) VALUES (?, 'owner','Fixture',?,?,?)",
    [crypto.randomUUID(), digest, now, JSON.stringify([taskRunnerScope])],
  );

  await fixture.applyRemainingMigrations();
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(await listProjectChannels(db, "owner")).toEqual([
    { id: project.id, name: project.name, role: "project" },
  ]);
  expect(
    sqlite.query("SELECT session_id FROM project_chat_sessions").get(),
  ).toEqual({ session_id: chat });
  expect(await getTaskDependencies(db, "owner", middle)).toMatchObject({
    dependsOn: [{ id: running }],
    blocks: [{ id: blocked }],
  });
  const cookie = cookies(await signIn(password));
  const leases = await request(taskRunLeasesPath, { headers: { cookie } });
  expect(await leases.json()).toMatchObject([
    { taskId: running, runId, expiresAt: now + 90_000 },
  ]);

  using listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (incoming) =>
      request(new URL(incoming.url).pathname, {
        method: incoming.method,
        headers: incoming.headers,
        body: incoming.body ? await incoming.arrayBuffer() : undefined,
      }),
  });
  const queue = new TaskQueue(
    listener.url.origin,
    secret,
    AbortSignal.timeout(15_000),
    project,
  );
  try {
    await queue.connect();
    expect(await queue.listProjects()).toEqual([project]);
    expect(await queue.next()).toBeUndefined();
    expect(
      await queue.claim(blocked, blockedRevision, crypto.randomUUID()),
    ).toBeUndefined();
    const active = await queue.get(running);
    expect(active).toMatchObject({
      revision: claim,
      author: { kind: "owner" },
      latestRun: { id: runId, phase: "setup" },
      attachments: [{ id: attachment }],
    });
    expect(await queue.screenshot(running, active.attachments[0]!)).toEqual(
      Buffer.from(screenshot),
    );
    const legacy = await mcpRequest(
      request,
      taskRunnerMcpPath,
      secret,
      "tools/call",
      {
        name: "claim_task_run",
        arguments: {
          taskId: running,
          runId,
          revision: assignment,
          projectId: project.id,
          source: "assignment",
        },
      },
    );
    expect(legacy.result?.structuredContent).toEqual({ revision: claim });
    expect(
      await queue.report(running, runId, { phase: "implementation" }),
    ).toBe("updated");
    expect(await queue.complete(running, claim)).toBe("completed");
    expect(
      await queue.report(running, runId, {
        phase: "finished",
        outcome: "published",
        reviewUrl: "https://github.com/example/orumai/pull/1",
      }),
    ).toBe("updated");
    expect(await queue.next()).toMatchObject({
      id: blocked,
      source: "ready-tag",
    });
    const staleProject = new TaskQueue(
      listener.url.origin,
      secret,
      AbortSignal.timeout(15_000),
      {
        ...project,
        baseBranch: "other",
      },
    );
    try {
      await staleProject.connect();
      expect(
        await staleProject.claim(blocked, blockedRevision, crypto.randomUUID()),
      ).toBeUndefined();
    } finally {
      await staleProject.close();
    }
    expect(
      await queue.claim(blocked, blockedRevision, crypto.randomUUID()),
    ).toBeTruthy();

    const input = {
      id: draft,
      title: "Retry with draft",
      description: taskScreenshotMarkdown(
        draft,
        attachment,
        "Migrated screenshot",
      ),
    };
    const created = await call(tasksApi, input, cookie);
    expect(created.status).toBe(201);
    const retry = await call(tasksApi, input, cookie);
    expect(await retry.json()).toEqual(await created.json());
    const read = await request(taskAttachmentApi(draft, attachment), {
      headers: { cookie },
    });
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(screenshot);
    await collectTaskAttachments(db, bucket, now + 1);
    expect(objects.has(deletedKey)).toBe(false);
    expect(objects.has(draftKey)).toBe(true);
  } finally {
    await queue.close();
  }
});

it("keeps member writes, tags, dependencies and screenshots outside the original execution scope", async () => {
  using sqlite = new Database(":memory:");
  const {
    call,
    request,
    origin,
    signIn,
    cookies,
    env: { DB: db },
  } = await setupWorker(sqlite);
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
  const workspace = crypto.randomUUID();
  const memberId = sqlite
    .query<{ id: string }, []>("SELECT id FROM accounts WHERE id <> 'owner'")
    .get()!.id;
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Shared', 'owner')",
    [workspace],
  );
  sqlite.run(
    "INSERT INTO team_memberships (team_id, account_id, accepted_at, invitation_id) VALUES (?,?,1,?)",
    [workspace, memberId, crypto.randomUUID()],
  );
  const projectId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const gate = crypto.randomUUID();
  const attachment = crypto.randomUUID();
  const project = {
    id: projectId,
    name: "Original",
    repositoryUrl: "https://github.com/example/orumai",
    baseBranch: "main",
  };
  expect((await call(taskProjectsApi, project, owner)).status).toBe(201);
  expect(
    (await call(tasksApi, { id, title: "Original", projectId }, owner)).status,
  ).toBe(201);
  const original = (await getTask(db, "owner", id))!;
  expect(
    (await call(tasksApi, { id: gate, title: "Original prerequisite" }, owner))
      .status,
  ).toBe(201);
  sqlite.run(
    `INSERT INTO task_attachments (account_id,task_id,id,name,media_type,size,created_at,state)
    VALUES ('owner',?,?,'private.png','image/png',4,1,'ready')`,
    [id, attachment],
  );

  const createTag = await call(tagsApi, { name: "Ready" }, member);
  expect(createTag.status).toBe(200);
  const ready = ((await createTag.json()) as { id: string }).id;
  expect(
    (
      await call(
        tasksApi,
        {
          id,
          title: "Foreign project",
          projectId,
          assignee: "oru",
          tagIds: [ready],
        },
        member,
      )
    ).status,
  ).toBe(409);
  const created = await call(
    tasksApi,
    { id, title: "Private work", assignee: "oru", tagIds: [ready] },
    member,
  );
  expect(created.status).toBe(201);
  const privateTask = (await created.json()) as Task;
  const mutatingHeaders = {
    cookie: member,
    origin,
    "content-type": "application/json",
    "x-effect-auth-csrf": "1",
  };
  const modify = (
    path: string,
    body: object,
    headers: HeadersInit = mutatingHeaders,
  ) => request(path, { method: "PUT", headers, body: JSON.stringify(body) });
  expect(
    (
      await modify(taskApi(id), {
        ...privateTask,
        projectId,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await modify(
        taskApi(id),
        {
          ...original,
          title: "Replace executable input",
          tagIds: [ready],
          assignee: "oru",
        },
        { ...mutatingHeaders, [workspaceIdHeader]: workspace },
      )
    ).status,
  ).toBe(400);
  expect((await modify(itemDependencyApi(id, gate), {})).status).toBe(404);
  expect(
    (
      await request(taskAttachmentApi(id, attachment), {
        headers: { cookie: member },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await modify(taskApi(id), {
        ...privateTask,
        description: taskScreenshotMarkdown(
          id,
          attachment,
          "Cross-workspace image",
        ),
      })
    ).status,
  ).toBe(400);
  expect(
    (await modify(taskProjectsApi, { ...project, baseBranch: "other" })).status,
  ).toBe(404);
  for (const filters of [{ tagId: ready }, { assignee: "oru" as const }]) {
    expect(
      await listTasks(db, "owner", {
        runnerQueue: true,
        status: "not-started",
        projectId,
        limit: 1,
        offset: 0,
        ...filters,
      }),
    ).toEqual([]);
  }
  expect(
    await claimTaskRun(
      db,
      { accountId: memberId, kind: "oru" },
      {
        taskId: id,
        projectId,
        revision: privateTask.revision,
        runId: crypto.randomUUID(),
        source: "assignment",
      },
      Date.now(),
    ),
  ).toBeNull();
  expect(await getTask(db, "owner", id)).toEqual(original);

  expect(() =>
    sqlite.run(
      `UPDATE teams SET owner_id = ? WHERE id =
    (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = 'owner')`,
      [memberId],
    ),
  ).toThrow("Initial workspace ownership is immutable");
  expect(await getTask(db, "owner", id)).toEqual(original);

  // Transferring a shared workspace changes the role of an existing author.
  sqlite.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Shared task', ?, 1, 1)",
    [workspace, id, original.revision],
  );
  sqlite.run(
    `INSERT INTO workspace_tasks (workspace_id, item_id, author, author_account_id)
    VALUES (?, ?, 'owner', 'owner')`,
    [workspace, id],
  );
  expect(
    (
      await call(
        transferWorkspaceApi(workspace),
        {
          accountId: memberId,
          email: pilotEmail,
          revision: 0,
          confirmSharedContent: true,
        },
        owner,
      )
    ).status,
  ).toBe(204);
  const scope = await probeItemScope(db, memberId, workspace);
  expect(scope).not.toBeNull();
  expect(await readProbeItemPage(db, memberId, scope!, 0)).toMatchObject({
    changes: expect.arrayContaining([
      expect.objectContaining({
        id,
        value: expect.objectContaining({
          task: expect.objectContaining({ author: "contributor" }),
        }),
      }),
    ]),
  });
  expect(
    sqlite
      .query(
        "SELECT author_account_id FROM workspace_tasks WHERE workspace_id = ? AND item_id = ?",
      )
      .get(workspace, id),
  ).toEqual({ author_account_id: "owner" });
});
