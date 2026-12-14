import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { fileNameHeader } from "../files-contract.ts";
import { Tag, tagApi, tagsApi } from "../items-contract.ts";
import { tasksReadScope, tasksWriteScope } from "../mcp-access-contract.ts";
import {
  McpTaskPage,
  McpTaskReceipt,
  McpTaskResult,
} from "../mcp-tasks-contract.ts";
import {
  TaskAttachment,
  taskAttachmentApi,
  taskAttachmentLimit,
  taskAttachmentsApi,
} from "../task-attachment-contract.ts";
import { Project, taskProjectsApi } from "../task-projects-contract.ts";
import { Task, taskApi, TaskIndex, tasksApi } from "../tasks-contract.ts";
import { setTaskDependency } from "./item-relations-store.ts";
import { setupMcp } from "./mcp-test-fixture.ts";
import {
  invitePilot,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
} from "./worker-test-fixture.ts";

const ownerActor = { kind: "owner", label: "Workspace owner" };
const oruActor = { kind: "oru", label: "Oru" };

it("uses scoped MCP tools to read and edit the same tasks and tags as the web app", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<string, ArrayBuffer>();
  const {
    call,
    request,
    session,
    origin,
    connect,
    names,
    useTool,
    listGrants,
  } = await setupMcp(sqlite, {
    FILE_UPLOADS: {
      put: async (key: string, bytes: ArrayBuffer) => {
        objects.set(key, bytes);
        return { size: bytes.byteLength };
      },
      get: async (key: string) => {
        const bytes = objects.get(key);
        return bytes
          ? {
              size: bytes.byteLength,
              body: new Response(bytes).body,
              arrayBuffer: async () => bytes,
            }
          : null;
      },
      delete: async (key: string) => {
        objects.delete(key);
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const defaults = (await connect()).access_token;
  expect(await names(defaults)).toEqual([
    "create_tag",
    "create_task",
    "delete_link",
    "delete_task",
    "get_task",
    "get_task_attachment",
    "list_links",
    "list_projects",
    "list_tags",
    "list_tasks",
    "save_link",
    "update_task",
    "upload_task_screenshot",
  ]);
  const read = (await connect([tasksReadScope])).access_token;
  const write = (await connect([tasksWriteScope])).access_token;
  expect(await names(read)).toEqual([
    "get_task",
    "get_task_attachment",
    "list_projects",
    "list_tags",
    "list_tasks",
  ]);
  expect(await names(write)).toEqual([
    "create_tag",
    "create_task",
    "delete_task",
    "update_task",
    "upload_task_screenshot",
  ]);
  expect(
    (await useTool(read, "create_task", { title: "Restricted" })).error,
  ).toBeDefined();
  expect((await useTool(write, "list_tasks")).error).toBeDefined();
  expect((await useTool(write, "list_projects")).error).toBeDefined();
  expect(await listGrants()).toHaveLength(3);

  const receipts = Schema.decodeUnknownSync(Tag)(
    await (await call(tagsApi, { name: "Receipts" }, session)).json(),
  );
  const createTag = async (name: string) => {
    const reply = await useTool(write, "create_tag", { name });
    return Schema.decodeUnknownSync(Schema.Struct({ tag: Tag }))(
      reply.result?.structuredContent,
    ).tag;
  };
  expect(await createTag("ｒｅｃｅｉｐｔｓ")).toEqual(receipts);
  const review = await createTag("Review");
  const finance = await createTag("Finance");
  expect(
    (await useTool(read, "list_tags", { query: "RECEIP" })).result
      ?.structuredContent,
  ).toEqual({ tags: [receipts], nextOffset: null });

  const requestId = crypto.randomUUID();
  const description = "# Receipt\n" + "a".repeat(19_990);
  const creation = {
    requestId,
    title: "Check receipts",
    description,
    status: "in-review",
    priority: "urgent",
    dueOn: "2028-02-29",
    tagIds: [receipts.id, review.id],
  };
  const task = await useTool(write, "create_task", creation);
  const receipt = task.result?.structuredContent as {
    id: string;
    revision: string;
    url: string;
  };
  expect(receipt).toEqual({
    id: requestId,
    revision: expect.any(String),
    assignee: ownerActor,
    url: `${origin}/app/tasks/${requestId}`,
  });
  const getTask = async () => {
    const reply = await useTool(read, "get_task", { id: requestId });
    return Schema.decodeUnknownSync(McpTaskResult)(
      reply.result?.structuredContent,
    ).task;
  };
  expect(await getTask()).toMatchObject({
    description,
    author: ownerActor,
    assignee: ownerActor,
    revision: receipt.revision,
    dueOn: creation.dueOn,
  });
  expect(
    (await useTool(write, "get_task", { id: requestId })).error,
  ).toBeDefined();

  const completed = await useTool(write, "create_task", {
    title: "Filed receipts",
    status: "completed",
  });
  const completedId = (completed.result?.structuredContent as { id: string })
    .id;
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAwsAAAAASUVORK5CYII=",
  );
  const headers = { cookie: session, origin, "x-effect-auth-csrf": "1" };
  const upload = await request(taskAttachmentsApi(requestId), {
    method: "POST",
    headers: {
      ...headers,
      [fileNameHeader]: "receipt.png",
      "content-type": "application/octet-stream",
    },
    body: png,
  });
  expect(upload.status).toBe(201);
  const attachment = Schema.decodeUnknownSync(TaskAttachment)(
    await upload.json(),
  );
  expect(attachment).toMatchObject({
    name: "receipt.png",
    mediaType: "image/png",
    size: png.byteLength,
  });
  expect(
    (await useTool(read, "get_task", { id: requestId })).result
      ?.structuredContent,
  ).toMatchObject({ task: { attachments: [attachment] } });
  expect(
    (await useTool(read, "list_tasks", { query: creation.title })).result
      ?.structuredContent,
  ).toMatchObject({ tasks: [{ attachments: [attachment] }] });
  const screenshot = { taskId: requestId, attachmentId: attachment.id };
  expect(
    (await useTool(read, "get_task_attachment", screenshot)).result?.content,
  ).toEqual([{ type: "image", mimeType: "image/png", data: png.toBase64() }]);
  expect(
    (await useTool(write, "get_task_attachment", screenshot)).error,
  ).toBeDefined();
  expect(
    (
      await useTool(read, "get_task_attachment", {
        ...screenshot,
        taskId: completedId,
      })
    ).result?.isError,
  ).toBe(true);
  const preview = taskAttachmentApi(requestId, attachment.id);
  expect((await request(preview, { method: "DELETE", headers })).status).toBe(
    204,
  );
  expect((await request(preview, { headers })).status).toBe(404);
  expect(
    (await useTool(read, "get_task_attachment", screenshot)).result?.isError,
  ).toBe(true);
  const page = (
    await useTool(read, "list_tasks", {
      query: "CHECK",
      status: "in-review",
      priority: "urgent",
      assignee: "owner",
      tagId: receipts.id,
      dueOnOrAfter: "2028-02-28",
      dueOnOrBefore: "2028-02-29",
    })
  ).result?.structuredContent as {
    tasks: Record<string, unknown>[];
    nextOffset: number | null;
  };
  expect(page).toMatchObject({ tasks: [receipt], nextOffset: null });
  expect(page.tasks[0]).not.toHaveProperty("description");
  expect(
    (await useTool(read, "list_tasks")).result?.structuredContent,
  ).toMatchObject({ tasks: [{ id: requestId }], nextOffset: null });
  expect(
    (await useTool(read, "list_tasks", { status: "all", limit: 1 })).result
      ?.structuredContent,
  ).toMatchObject({ tasks: [{ id: completedId }], nextOffset: 1 });
  expect(
    (await useTool(read, "list_tasks", { status: "all", limit: 1, offset: 1 }))
      .result?.structuredContent,
  ).toMatchObject({ tasks: [{ id: requestId }], nextOffset: null });

  const invalidStatus = await useTool(write, "update_task", {
    id: requestId,
    revision: receipt.revision,
    status: null,
  });
  expect(Boolean(invalidStatus.error || invalidStatus.result?.isError)).toBe(
    true,
  );
  const edited = await useTool(write, "update_task", {
    id: requestId,
    revision: receipt.revision,
    status: "not-started",
    priority: null,
    dueOn: null,
    assignee: "oru",
    addTagIds: [finance.id],
    removeTagIds: [receipts.id],
  });
  const persisted = await getTask();
  expect(edited.result?.structuredContent).toMatchObject({
    id: requestId,
    revision: persisted.revision,
    assignee: oruActor,
  });
  expect(persisted).toMatchObject({
    title: creation.title,
    description,
    status: "not-started",
    priority: null,
    dueOn: null,
    author: ownerActor,
    assignee: oruActor,
    project: null,
  });
  expect(persisted.tags).toEqual(expect.arrayContaining([review, finance]));
  expect(persisted.tags).toHaveLength(2);
  expect(
    (await useTool(write, "create_task", creation)).result?.structuredContent,
  ).toEqual(edited.result?.structuredContent);
  const browserIndex = Schema.decodeUnknownSync(TaskIndex)(
    await (await call(tasksApi, undefined, session)).json(),
  );
  const browserTask = browserIndex.tasks.find(({ id }) => id === requestId)!;
  expect(browserTask).toMatchObject({
    revision: persisted.revision,
    author: persisted.author?.kind,
    assignee: persisted.assignee?.kind,
    tagIds: persisted.tags.map(({ id }) => id),
  });

  const { assignee: _assignee, ...currentFields } = browserTask;
  const savedInBrowser = await request(taskApi(requestId), {
    method: "PUT",
    headers: {
      cookie: session,
      origin,
      "content-type": "application/json",
      "x-effect-auth-csrf": "1",
    },
    body: JSON.stringify({ ...currentFields, title: "Renamed in the browser" }),
  });
  expect(savedInBrowser.status).toBe(200);
  const stale = await useTool(write, "update_task", {
    id: requestId,
    revision: persisted.revision,
    title: "Stale title",
  });
  expect(stale.result).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("latest revision") }],
  });
  const renamed = await getTask();
  expect(renamed).toMatchObject({
    title: "Renamed in the browser",
    assignee: oruActor,
  });
  const clear = await useTool(write, "update_task", {
    id: requestId,
    revision: renamed.revision,
    assignee: null,
  });
  expect(clear.result?.structuredContent).toMatchObject({ assignee: null });
  expect(
    (await useTool(read, "list_tasks", { assignee: null })).result
      ?.structuredContent,
  ).toMatchObject({
    tasks: [{ id: requestId, assignee: null, author: ownerActor }],
  });
  expect(
    await (
      await call(`${tasksApi}?assignee=unassigned`, undefined, session)
    ).json(),
  ).toMatchObject({
    tasks: [{ id: requestId, assignee: null, author: "owner" }],
  });
  expect(
    await (await call(`${tasksApi}?assignee=oru`, undefined, session)).json(),
  ).toMatchObject({ tasks: [] });
  expect(
    (await call(`${tasksApi}?assignee=unknown`, undefined, session)).status,
  ).toBe(400);

  const invalid = await useTool(write, "create_task", {
    title: "Bad date",
    dueOn: "2027-02-29",
  });
  expect(Boolean(invalid.error || invalid.result?.isError)).toBe(true);
  const unknownTag = await useTool(write, "create_task", {
    title: "Bad tag",
    tagIds: [crypto.randomUUID()],
  });
  expect(unknownTag.result?.isError).toBe(true);
  expect(
    sqlite.query("SELECT id FROM items WHERE kind = 'task'").all(),
  ).toHaveLength(2);
});

it("discovers projects and pages through task associations within the current account", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupMcp(sqlite);
  const { call, connect, origin, request, session, useTool } = fixture;
  const scopes = [tasksReadScope, tasksWriteScope];
  const token = (await connect(scopes)).access_token;
  const tool = async (name: string, args: object = {}, access = token) => {
    const { result, error } = await useTool(access, name, args);
    expect(error).toBeUndefined();
    expect(result?.isError, JSON.stringify(result?.content)).toBeFalsy();
    return result?.structuredContent;
  };
  const addProject = async (name: string, cookie = session) => {
    const response = await call(
      taskProjectsApi,
      {
        id: crypto.randomUUID(),
        name,
        repositoryUrl: "https://example.net/workspace/repo.git",
        baseBranch: "release/current",
      },
      cookie,
    );
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(Project)(await response.json());
  };
  const addTask = async (args: object, access = token) =>
    Schema.decodeUnknownSync(McpTaskReceipt)(
      await tool("create_task", args, access),
    );
  const list = async (args: object, access = token) =>
    Schema.decodeUnknownSync(McpTaskPage)(
      await tool("list_tasks", args, access),
    );
  const read = async (id: string) =>
    Schema.decodeUnknownSync(McpTaskResult)(await tool("get_task", { id }))
      .task;

  const project = await addProject("Équipe docs");
  const other = await addProject("Équipe app");
  await addProject("Operations");
  expect(await tool("list_projects", { query: "  ÉQUIPE DOCS " })).toEqual({
    projects: [project],
    nextOffset: null,
  });
  const catalog = [];
  for (const offset of [0, 1]) {
    const page = await tool("list_projects", {
      query: "éQuIpE",
      limit: 1,
      offset,
    });
    expect(page).toMatchObject({ nextOffset: offset === 0 ? 1 : null });
    catalog.push(...(page as { projects: Project[] }).projects);
  }
  expect(catalog).toHaveLength(2);
  expect(catalog).toEqual(expect.arrayContaining([project, other]));

  const tag = Schema.decodeUnknownSync(Tag)(
    await (await call(tagsApi, { name: "Workstream" }, session)).json(),
  );
  const related = { projectId: project.id, tagIds: [tag.id] };
  const first = await addTask({ title: "First match", ...related });
  const second = await addTask({ title: "Second match", ...related });
  await addTask({ title: "Completed", ...related, status: "completed" });
  await addTask({ title: "No tag", projectId: project.id });
  await addTask({ title: "Other project", ...related, projectId: other.id });
  const projectless = await addTask({ title: "Without a project" });
  sqlite.run(
    "UPDATE tasks SET author = NULL, assignee = NULL WHERE item_id = ?",
    [projectless.id],
  );
  expect(await read(projectless.id)).toMatchObject({
    project: null,
    tags: [],
    author: null,
    assignee: null,
    attachments: [],
    latestRun: null,
  });
  expect((await list({ projectId: null })).tasks.map(({ id }) => id)).toEqual([
    projectless.id,
  ]);
  expect((await list({ status: "all" })).tasks).toHaveLength(6);
  const returned = [];
  for (const offset of [0, 1]) {
    const page = await list({
      projectId: project.id,
      status: "not-started",
      tagId: tag.id,
      limit: 1,
      offset,
    });
    expect(page.nextOffset).toBe(offset === 0 ? 1 : null);
    expect(page.tasks).toHaveLength(1);
    const summary = page.tasks[0]!;
    const { description, ...detail } = await read(summary.id);
    expect(description).toBe("");
    expect(detail).toEqual(summary);
    expect(summary).toMatchObject({
      project,
      tags: [tag],
      author: ownerActor,
      assignee: ownerActor,
    });
    expect(summary).not.toHaveProperty("tagIds");
    expect(summary).not.toHaveProperty("projectId");
    returned.push(summary.id);
  }
  expect(returned.toSorted()).toEqual([first.id, second.id].toSorted());

  // Backlog reads keep blocked work visible. Filtering happens before
  // pagination, even if the prerequisite isn't in the requested project.
  await setTaskDependency(
    fixture.env.DB,
    "owner",
    second.id,
    projectless.id,
    true,
  );
  const filter = {
    projectId: project.id,
    tagId: tag.id,
    status: "not-started",
    limit: 1,
  };
  expect(await list(filter)).toMatchObject({ nextOffset: 1 });
  expect(await list({ ...filter, unblockedOnly: true })).toMatchObject({
    tasks: [{ id: first.id }],
    nextOffset: null,
  });

  const renamedProject = { ...project, name: "Documentation" };
  const renamedTag = { ...tag, name: "Docs review" };
  const rename = (path: string, body: object) =>
    request(path, {
      method: "PUT",
      headers: {
        cookie: session,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify(body),
    });
  expect((await rename(taskProjectsApi, renamedProject)).ok).toBe(true);
  expect((await rename(tagApi(tag.id), { name: renamedTag.name })).ok).toBe(
    true,
  );
  expect(await tool("list_projects", { query: "UMENT" })).toEqual({
    projects: [renamedProject],
    nextOffset: null,
  });
  expect(
    (await list({ projectId: project.id, tagId: tag.id })).tasks,
  ).toMatchObject([
    { project: renamedProject, tags: [renamedTag] },
    { project: renamedProject, tags: [renamedTag] },
  ]);
  expect(await read(first.id)).toMatchObject({
    project: renamedProject,
    tags: [renamedTag],
  });
  await tool("update_task", {
    id: first.id,
    revision: first.revision,
    projectId: null,
    removeTagIds: [tag.id],
  });
  const cleared = await read(first.id);
  expect(cleared).toMatchObject({ project: null, tags: [] });
  await tool("update_task", {
    id: first.id,
    revision: cleared.revision,
    projectId: project.id,
    addTagIds: [tag.id],
  });
  expect(await read(first.id)).toMatchObject({
    project: renamedProject,
    tags: [renamedTag],
  });

  const invitation = await invitePilot(fixture);
  screenPilotPasswords();
  try {
    expect(
      (
        await call(redeemInvitationPath, {
          secret: invitation.secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = fixture.cookies(
    await fixture.signIn(pilotPassword, pilotEmail),
  );
  const foreign = (await connect(scopes, pilot)).access_token;
  const foreignProject = await addProject(project.name, pilot);
  const foreignTask = await addTask(
    { title: "Foreign task", projectId: foreignProject.id },
    foreign,
  );
  expect(await tool("list_projects", {}, foreign)).toEqual({
    projects: [foreignProject],
    nextOffset: null,
  });
  expect(await tool("list_projects", { query: project.name })).toEqual({
    projects: [],
    nextOffset: null,
  });
  expect(await list({ projectId: project.id }, foreign)).toEqual({
    tasks: [],
    nextOffset: null,
  });
  expect(await list({ projectId: foreignProject.id })).toEqual({
    tasks: [],
    nextOffset: null,
  });
  expect(
    (await useTool(foreign, "get_task", { id: first.id })).result?.isError,
  ).toBe(true);
  for (const fields of [{ projectId: project.id }, { addTagIds: [tag.id] }]) {
    expect(
      (
        await useTool(foreign, "update_task", {
          id: foreignTask.id,
          revision: foreignTask.revision,
          ...fields,
        })
      ).result?.isError,
    ).toBe(true);
  }
  expect((await list({}, foreign)).tasks).toMatchObject([
    { id: foreignTask.id, project: foreignProject, tags: [] },
  ]);
});

it("stages and publishes inline screenshots through scoped task MCP calls", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const fixture = await setupMcp(sqlite, {
    APP_ORIGIN: "https://orumai.app",
    EMAIL_FROM: "team@orumai.app",
    FILE_UPLOADS: {
      put: async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
        if (objects.has(key)) return null;
        objects.set(key, bytes);
        return { size: bytes.byteLength };
      },
      get: async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? { arrayBuffer: async () => bytes.buffer } : null;
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const { connect, useTool } = fixture;
  const access = (await connect([tasksReadScope, tasksWriteScope]))
    .access_token;
  const read = (await connect([tasksReadScope])).access_token;
  const tool = async <A>(name: string, args: object) => {
    const { result, error } = await useTool(access, name, args);
    expect(error).toBeUndefined();
    expect(result?.isError, JSON.stringify(result?.content)).toBeFalsy();
    return result!.structuredContent as A;
  };
  const fails = async (name: string, args: object, message: string) => {
    expect((await useTool(access, name, args)).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining(message) }],
    });
  };
  const get = async (id: string) =>
    (await tool<typeof McpTaskResult.Type>("get_task", { id })).task;
  const save = (args: { revision: string } & Record<string, unknown>) =>
    tool<Pick<Task, "id" | "revision">>("update_task", args);
  const png = Uint8Array.fromBase64(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAwsAAAAASUVORK5CYII=",
  );
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const requestId = crypto.randomUUID();
  const first = {
    target: { mode: "new", requestId },
    attachmentId: crypto.randomUUID(),
    filename: "capture.png",
    altText: "Panel [open] & settings",
    base64: png.toBase64(),
  };
  const upload = (args: object) =>
    tool<{ attachment: TaskAttachment; markdown: string; expiresAt: number }>(
      "upload_task_screenshot",
      args,
    );
  expect(
    (await useTool(read, "upload_task_screenshot", first)).error,
  ).toBeDefined();
  const existingTarget = { mode: "existing", taskId: requestId };
  await fails(
    "upload_task_screenshot",
    { ...first, target: existingTarget },
    "Task not found",
  );
  expect(objects.size).toBe(0);
  await fails(
    "upload_task_screenshot",
    { ...first, base64: "data:image/png;base64,AAAA" },
    "padded standard base64",
  );
  await fails(
    "upload_task_screenshot",
    { ...first, base64: "AAAA" },
    "PNG or JPEG",
  );
  const oversized = new Uint8Array(taskAttachmentLimit + 1);
  oversized.set(png);
  await fails(
    "upload_task_screenshot",
    { ...first, base64: oversized.toBase64() },
    "5 MiB",
  );
  const tooLarge = await fixture.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${access}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    body: " ".repeat(7 * 1024 * 1024),
  });
  expect(tooLarge.status).toBe(413);
  expect(objects.size).toBe(0);

  const one = await upload(first);
  expect(one).toMatchObject({
    attachment: {
      id: first.attachmentId,
      mediaType: "image/png",
      size: png.byteLength,
    },
    expiresAt: one.attachment.createdAt + 3_600_000,
  });
  expect(await upload(first)).toEqual(one);
  const changed = png.slice();
  changed[changed.length - 1] = changed.at(-1)! ^ 1;
  await fails(
    "upload_task_screenshot",
    { ...first, base64: changed.toBase64() },
    "different bytes",
  );
  const two = await upload({
    ...first,
    attachmentId: crypto.randomUUID(),
    filename: "result.jpg",
    altText: "Checklist result",
    base64: jpeg.toBase64(),
  });
  expect(objects.size).toBe(2);
  await fails("get_task", { id: requestId }, "Task not found");
  await fails(
    "get_task_attachment",
    { taskId: requestId, attachmentId: one.attachment.id },
    "Screenshot not found",
  );

  const otherId = crypto.randomUUID();
  const other = await tool<Pick<Task, "id" | "revision">>("create_task", {
    requestId: otherId,
    title: "Other",
  });
  await fails(
    "update_task",
    { id: otherId, revision: other.revision, description: one.markdown },
    "staged for this task",
  );
  await fails(
    "create_task",
    { requestId: otherId, title: "Other", description: one.markdown },
    "staged for this task",
  );
  expect(await get(otherId)).toMatchObject({
    description: "",
    revision: other.revision,
    attachments: [],
  });

  const invitation = await invitePilot(fixture);
  screenPilotPasswords();
  try {
    expect(
      (
        await fixture.call(redeemInvitationPath, {
          secret: invitation.secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = fixture.cookies(
    await fixture.signIn(pilotPassword, pilotEmail),
  );
  const foreign = (await connect([tasksReadScope, tasksWriteScope], pilot))
    .access_token;
  const foreignCall = (name: string, args: object) =>
    useTool(foreign, name, args);
  expect(
    (
      await foreignCall("create_task", {
        requestId,
        title: "Cannot claim foreign screenshots",
        description: one.markdown,
      })
    ).result?.isError,
  ).toBe(true);

  const description = [
    "Before",
    one.markdown,
    "After",
    "- [x] Checked",
    two.markdown,
  ].join("\n\n");
  const creation = {
    title: "Inline screenshot proposal",
    requestId,
    description,
    status: "in-review",
  };
  const receipt = await tool("create_task", creation);
  expect(await tool("create_task", creation)).toEqual(receipt);
  expect(await upload(first)).toEqual(one);
  const original = await get(requestId);
  expect(original).toMatchObject({
    description,
    status: "in-review",
    assignee: ownerActor,
  });
  expect(original.attachments).toEqual(
    expect.arrayContaining([one.attachment, two.attachment]),
  );
  expect(original.attachments).toHaveLength(2);
  expect(
    await tool("list_tasks", { query: creation.title, status: "not-started" }),
  ).toMatchObject({ tasks: [] });
  for (const [attachment, bytes] of [
    [one.attachment, png],
    [two.attachment, jpeg],
  ] as const) {
    const image = await useTool(access, "get_task_attachment", {
      taskId: requestId,
      attachmentId: attachment.id,
    });
    expect(image.result?.content).toEqual([
      { type: "image", mimeType: attachment.mediaType, data: bytes.toBase64() },
    ]);
  }
  expect(
    (
      await foreignCall("upload_task_screenshot", {
        ...first,
        target: existingTarget,
        attachmentId: crypto.randomUUID(),
      })
    ).result?.isError,
  ).toBe(true);
  expect(
    (
      await foreignCall("update_task", {
        id: requestId,
        revision: original.revision,
        description: "Foreign edit",
      })
    ).result?.isError,
  ).toBe(true);
  expect(await get(requestId)).toEqual(original);
  expect(objects.size).toBe(2);

  const existing = {
    ...first,
    target: existingTarget,
    attachmentId: crypto.randomUUID(),
  };
  const three = await upload(existing);
  expect((await get(requestId)).attachments).toEqual(original.attachments);
  const review = await save({
    id: requestId,
    revision: original.revision,
    description: description + "\n\nReviewer text",
  });
  const newDescription = description + "\n\n" + three.markdown;
  await fails(
    "update_task",
    { id: requestId, revision: original.revision, description: newDescription },
    "latest revision",
  );
  const latest = await get(requestId);
  expect(latest.revision).toBe(review.revision);
  await save({
    id: requestId,
    revision: latest.revision,
    description: latest.description + "\n\n" + three.markdown,
  });
  expect(await upload(existing)).toEqual(three);
  const merged = await get(requestId);
  expect(merged).toMatchObject({
    description: latest.description + "\n\n" + three.markdown,
    assignee: original.assignee,
    status: "in-review",
    attachments: expect.arrayContaining([
      one.attachment,
      two.attachment,
      three.attachment,
    ]),
  });

  const four = await upload({ ...existing, attachmentId: crypto.randomUUID() });
  const progress = await save({
    id: requestId,
    revision: merged.revision,
    status: "in-progress",
  });
  await fails(
    "update_task",
    {
      id: requestId,
      revision: progress.revision,
      description: merged.description + "\n\n" + four.markdown,
    },
    "Not started and In review",
  );
  await fails(
    "upload_task_screenshot",
    { ...existing, attachmentId: crypto.randomUUID() },
    "unavailable for staging",
  );
  expect(await get(requestId)).toMatchObject({
    ...merged,
    revision: progress.revision,
    status: "in-progress",
    updatedAt: expect.any(Number),
  });
});
