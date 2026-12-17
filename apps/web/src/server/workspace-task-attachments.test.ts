import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { creationHeaders, privateAudience } from "../creation-destination.ts";
import { fileNameHeader } from "../files-contract.ts";
import {
  editorHeaders,
  editorMediaUrl,
  itemsAccessChangedStatus,
} from "../item-sync-contract.ts";
import {
  taskAttachmentApi,
  taskAttachmentIdHeader,
  taskAttachmentsApi,
  taskInlineImageHeader,
} from "../task-attachment-contract.ts";
import {
  taskApi,
  tasksApi,
  tasksAccountHeader,
  type Task,
} from "../tasks-contract.ts";
import { collectTaskAttachments } from "./task-attachments-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("keeps inline images with their task's workspace across uploads, edits and cleanup", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<string, ArrayBuffer>();
  let afterPut: (() => void) | undefined;
  let afterGet: (() => void) | undefined;
  const bucket = {
    put: async (key: string, bytes: ArrayBuffer) => {
      if (objects.has(key)) return null;
      objects.set(key, bytes);
      afterPut?.();
      return { key };
    },
    get: async (key: string) => {
      const bytes = objects.get(key);
      afterGet?.();
      return bytes
        ? { body: new Response(bytes).body, size: bytes.byteLength }
        : null;
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) objects.delete(key);
    },
  } as unknown as R2Bucket;
  const { request, cookies, signIn, env, origin, awaitDeliveries } =
    await setupWorker(sqlite, {
      FILE_UPLOADS: bucket,
    });
  const cookie = cookies(await signIn(password));
  const workspaceId = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Studio', 'owner')",
    [workspaceId],
  );
  const accountId = "owner";
  const sources = sqlite.query<
    { workspaceId: string; accessRevision: string },
    [number]
  >(
    `SELECT r.workspace_id AS workspaceId, r.revision AS accessRevision
     FROM workspace_item_readers r LEFT JOIN account_initial_workspaces a USING (workspace_id)
     WHERE r.account_id = 'owner' AND (a.workspace_id IS NOT NULL) = ?`,
  );
  const source = () => ({ initial: false, ...sources.get(0)! });
  const initial = { initial: true, ...sources.get(1)! };
  const revoke = () =>
    sqlite.run(
      "UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16))) WHERE workspace_id = ?",
      [workspaceId],
    );
  const task = { id: crypto.randomUUID(), title: "Same id" };
  const id = crypto.randomUUID();
  const headers = {
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [tasksAccountHeader]: accountId,
  };
  const create = async (target: typeof initial) => {
    const response = await request(tasksApi, {
      method: "POST",
      headers: {
        ...headers,
        ...creationHeaders({ ...target, audience: privateAudience }),
        "content-type": "application/json",
      },
      body: JSON.stringify(task),
    });
    expect(response.status).toBe(201);
    return response.json() as Promise<Task>;
  };
  const personal = await create(initial);
  const created = await create(source());
  const creation = {
    ...headers,
    ...editorHeaders(initial),
    ...creationHeaders({ ...initial, audience: privateAudience }),
  };
  const scoped = { ...headers, ...editorHeaders(source()) };
  const path = taskAttachmentApi(task.id, id);
  const media = editorMediaUrl(path, source());
  const upload = (shared: boolean, imageId: string) =>
    request(taskAttachmentsApi(task.id), {
      method: "POST",
      headers: {
        ...(shared ? scoped : creation),
        "content-type": "application/octet-stream",
        [fileNameHeader]: "note.png",
        [taskAttachmentIdHeader]: imageId,
        [taskInlineImageHeader]: "1",
      },
      body: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, shared ? 1 : 0),
    });
  expect((await upload(false, id)).status).toBe(201);
  expect((await upload(true, id)).status).toBe(201);
  expect((await upload(true, id)).status).toBe(201);
  expect(objects.size).toBe(2);
  const image = async (url: string, requestHeaders = { cookie }) => {
    const response = await request(url, { headers: requestHeaders });
    expect(response.status).toBe(200);
    return new Uint8Array(await response.arrayBuffer()).at(-1);
  };
  expect(await image(path)).toBe(0);
  expect(await image(media)).toBe(1);
  expect(await image(path, scoped)).toBe(1);
  // Download URLs must never authorize destructive operations.
  expect((await request(media, { method: "DELETE", headers })).status).toBe(
    itemsAccessChangedStatus,
  );
  expect(
    (await request(path, { method: "DELETE", headers: scoped })).status,
  ).toBe(204);
  await awaitDeliveries();
  expect((await request(media, { headers })).status).toBe(404);
  expect(await image(path)).toBe(0);
  expect(objects.size).toBe(1);
  expect((await upload(true, id)).status).toBe(201);
  const list = async (requestHeaders: Record<string, string>) =>
    (
      await request(taskAttachmentsApi(task.id), { headers: requestHeaders })
    ).json();
  expect(await list(scoped)).toEqual({ attachments: [] });
  const attach = async (target: Task, scope: Record<string, string>) => {
    const update = await request(taskApi(task.id), {
      method: "PUT",
      headers: { ...scope, "content-type": "application/json" },
      body: JSON.stringify({
        ...target,
        description: `![Workspace](${path})`,
      }),
    });
    expect(update.status).toBe(200);
    return update.json() as Promise<Task>;
  };
  const { revision } = await attach(created, scoped);
  expect(await list(headers)).toEqual({ attachments: [] });
  await attach(personal, { ...headers, ...editorHeaders(initial) });
  expect(await list(scoped)).toMatchObject({ attachments: [{ id }] });
  expect(await list(headers)).toMatchObject({ attachments: [{ id }] });

  expect((await upload(true, crypto.randomUUID())).status).toBe(201);
  await collectTaskAttachments(env.DB, bucket, Date.now() + 3_600_001);
  expect(objects.size).toBe(2);
  expect(await image(media)).toBe(1);

  // A previously valid editor grant must still be current when the put
  // completes and when the response body would be exposed to the browser.
  afterPut = revoke;
  const abandoned = crypto.randomUUID();
  expect((await upload(true, abandoned)).ok).toBe(false);
  expect((await request(media, { headers })).status).toBe(
    itemsAccessChangedStatus,
  );
  afterGet = revoke;
  const pending = editorMediaUrl(path, source());
  expect((await request(pending, { headers })).ok).toBe(false);
  afterGet = undefined;
  expect(await image(editorMediaUrl(path, source()))).toBe(1);
  expect(
    (
      await request(taskApi(task.id), {
        method: "DELETE",
        headers: {
          ...headers,
          ...editorHeaders(source()),
          "content-type": "application/json",
        },
        body: JSON.stringify({ revision }),
      })
    ).status,
  ).toBe(204);
  await collectTaskAttachments(env.DB, bucket, Date.now() + 3_600_001);
  expect(objects.size).toBe(1);
  expect(await image(path)).toBe(0);
});
