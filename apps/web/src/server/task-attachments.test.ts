import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  taskAttachmentApi,
  taskAttachmentObjectKey,
} from "../task-attachment-contract.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import {
  collectTaskAttachments,
  createTaskAttachment,
  listTaskAttachments,
  purgeTaskAttachment,
  readTaskAttachment,
  removeTaskAttachment,
  stageTaskScreenshot,
} from "./task-attachments-store.ts";
import { createTask, deleteTask, getTask, updateTask } from "./tasks-store.ts";

const migrate = async (sqlite: Database) => {
  sqlite.exec("PRAGMA foreign_keys = ON");
  const path = new URL("../../drizzle/", import.meta.url).pathname;
  for (const file of Array.from(
    new Bun.Glob("*/migration.sql").scanSync(path),
  ).sort())
    sqlite.exec(await Bun.file(path + file).text());
  sqlite.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('other', 1, '1')",
  );
  return testD1Database(sqlite);
};

it("keeps screenshots private by task and retries cleanup after revoking access", async () => {
  using sqlite = new Database(":memory:");
  const db = await migrate(sqlite);
  const task = crypto.randomUUID();
  const elsewhere = crypto.randomUUID();
  const owner = { accountId: "owner", kind: "owner" } as const;
  const created = await createTask(
    db,
    owner,
    { id: task, title: "Screenshot task" },
    1,
  );
  const otherTask = await createTask(
    db,
    owner,
    { id: elsewhere, title: "Different task" },
    1,
  );
  await createTask(
    db,
    { ...owner, accountId: "other" },
    { id: task, title: "Different account" },
    1,
  );

  const blobs = new Map<string, ArrayBuffer>();
  let losePutResponse = false;
  let failDelete = false;
  const bucket = {
    put: async (key: string, bytes: ArrayBuffer) => {
      if (blobs.has(key)) return null;
      blobs.set(key, bytes);
      if (losePutResponse) throw new Error("Lost upload response");
      return { key };
    },
    get: async (key: string) => blobs.get(key) ?? null,
    delete: async (keys: string | string[]) => {
      if (failDelete) throw new Error("Blob store unavailable");
      for (const key of [keys].flat()) blobs.delete(key);
    },
  } as unknown as R2Bucket;
  const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10).buffer;
  const metadata = { name: "screenshot.png", mediaType: "image/png" } as const;
  const saved = await createTaskAttachment(
    db,
    bucket,
    "owner",
    task,
    metadata,
    bytes,
    2,
  );
  expect(saved).toMatchObject({
    ...metadata,
    size: bytes.byteLength,
    createdAt: 2,
  });
  const id = saved!.id;
  const key = taskAttachmentObjectKey("owner", task, id);
  expect(await listTaskAttachments(db, "owner", task)).toEqual([saved]);
  expect(await readTaskAttachment(db, bucket, "owner", task, id)).toMatchObject(
    { attachment: saved },
  );
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, id),
  ).toBeNull();
  expect(await readTaskAttachment(db, bucket, "other", task, id)).toBeNull();
  expect(await removeTaskAttachment(db, "other", task, id)).toBeNull();
  expect(await removeTaskAttachment(db, "owner", elsewhere, id)).toBeNull();
  expect(await removeTaskAttachment(db, "owner", task, id)).toEqual({ id });
  failDelete = true;
  await expect(
    purgeTaskAttachment(db, bucket, "owner", task, id),
  ).rejects.toThrow("Blob store unavailable");
  expect(blobs.has(key)).toBe(true);
  expect(await readTaskAttachment(db, bucket, "owner", task, id)).toBeNull();
  expect(await listTaskAttachments(db, "owner", task)).toEqual([]);

  losePutResponse = true;
  await expect(
    createTaskAttachment(db, bucket, "owner", task, metadata, bytes, 3),
  ).rejects.toThrow("Lost upload response");
  const pending = sqlite
    .query<{ id: string }, []>(
      "SELECT id FROM task_attachments WHERE state = 'pending'",
    )
    .get()!;
  expect(
    await readTaskAttachment(db, bucket, "owner", task, pending.id),
  ).toBeNull();
  failDelete = false;
  await collectTaskAttachments(db, bucket, 4);
  expect(blobs.has(key)).toBe(false);
  expect(blobs.has(taskAttachmentObjectKey("owner", task, pending.id))).toBe(
    true,
  );
  await collectTaskAttachments(db, bucket, 3_600_004);
  expect(blobs.size).toBe(0);
  expect(sqlite.query("SELECT * FROM task_attachments").all()).toEqual([]);

  losePutResponse = false;
  const ready = await createTaskAttachment(
    db,
    bucket,
    "owner",
    task,
    metadata,
    bytes,
    3_600_005,
  );
  losePutResponse = true;
  await expect(
    createTaskAttachment(db, bucket, "owner", task, metadata, bytes, 3_600_006),
  ).rejects.toThrow("Lost upload response");
  expect(
    (await deleteTask(db, "owner", task, created.task!.revision)).status,
  ).toBe("deleted");
  expect(
    await readTaskAttachment(db, bucket, "owner", task, ready!.id),
  ).toBeNull();
  expect(sqlite.query("SELECT * FROM task_attachments").all()).toEqual([]);
  failDelete = true;
  await expect(collectTaskAttachments(db, bucket, 3_600_007)).rejects.toThrow(
    "Blob store unavailable",
  );
  expect(blobs.size).toBe(2);
  failDelete = false;
  await collectTaskAttachments(db, bucket, 3_600_007);
  expect(blobs.has(taskAttachmentObjectKey("owner", task, ready!.id))).toBe(
    false,
  );
  expect(blobs.size).toBe(1);
  await collectTaskAttachments(db, bucket, 7_200_006);
  expect(blobs.size).toBe(0);
  expect(sqlite.query("SELECT * FROM deleted_task_attachments").all()).toEqual(
    [],
  );

  const retryId = crypto.randomUUID();
  const upload = (at: number) =>
    createTaskAttachment(
      db,
      bucket,
      "owner",
      elsewhere,
      metadata,
      bytes,
      at,
      retryId,
    );
  await expect(upload(7_200_007)).rejects.toThrow("Lost upload response");
  expect(await listTaskAttachments(db, "owner", elsewhere)).toEqual([]);
  losePutResponse = false;
  const retried = await Promise.all([upload(7_200_008), upload(7_200_009)]);
  expect(retried).toEqual([
    expect.objectContaining({ id: retryId, createdAt: 7_200_007 }),
    expect.objectContaining({ id: retryId, createdAt: 7_200_007 }),
  ]);
  expect(await upload(7_200_010)).toEqual(retried[0]);
  expect(await listTaskAttachments(db, "owner", elsewhere)).toEqual([
    retried[0],
  ]);
  expect(blobs.size).toBe(1);

  const inlineId = crypto.randomUUID();
  const inlineKey = taskAttachmentObjectKey("owner", elsewhere, inlineId);
  const reference = `![Screenshot](${taskAttachmentApi(elsewhere, inlineId)})`;
  await createTaskAttachment(
    db,
    bucket,
    "owner",
    elsewhere,
    metadata,
    bytes,
    7_300_000,
    inlineId,
    true,
  );
  expect(
    (await listTaskAttachments(db, "owner", elsewhere)).map(({ id }) => id),
  ).not.toContain(inlineId);
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, inlineId),
  ).not.toBeNull();

  let current = otherTask.task!;
  const save = async (description: string, now: number) => {
    const result = await updateTask(
      db,
      "owner",
      elsewhere,
      { ...current, description },
      now,
    );
    expect(result.status).toBe("updated");
    if (result.status === "updated") current = result.task;
  };
  await save(`${reference}\n\n${reference}`, 7_300_001);
  expect(
    (await listTaskAttachments(db, "owner", elsewhere)).map(({ id }) => id),
  ).toContain(inlineId);
  await save(reference, 7_300_002);
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, inlineId),
  ).not.toBeNull();

  const conflict = await updateTask(
    db,
    "owner",
    elsewhere,
    {
      ...current,
      revision: otherTask.task!.revision,
      description: "",
    },
    7_300_003,
  );
  expect(conflict).toMatchObject({ status: "stale", task: current });
  expect(
    await updateTask(
      db,
      "other",
      elsewhere,
      { ...current, description: "" },
      7_300_003,
    ),
  ).toEqual({ status: "missing" });
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, inlineId),
  ).not.toBeNull();

  await save("", 7_300_004);
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, inlineId),
  ).toBeNull();
  expect(blobs.has(inlineKey)).toBe(true);
  await save(reference, 7_300_005);
  expect(
    await readTaskAttachment(db, bucket, "owner", elsewhere, inlineId),
  ).not.toBeNull();
  await save("", 7_300_006);
  await collectTaskAttachments(db, bucket, 10_900_006);
  expect(blobs.has(inlineKey)).toBe(false);
  const tooLate = await updateTask(
    db,
    "owner",
    elsewhere,
    { ...current, description: reference },
    10_900_007,
  );
  expect(tooLate).toEqual({ status: "unavailable" });
  expect(await getTask(db, "owner", elsewhere)).toEqual(current);
});

it("rolls back draft screenshot publication and collects abandoned objects", async () => {
  using sqlite = new Database(":memory:");
  const db = await migrate(sqlite);
  const owner = { accountId: "owner", kind: "owner" } as const;
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  let losePut = true;
  let failDelete = false;
  const bucket = {
    put: async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
      if (objects.has(key)) return null;
      objects.set(key, bytes);
      if (losePut) throw new Error("Lost upload response");
      return { key };
    },
    get: async (key: string) => objects.get(key) ?? null,
    delete: async (keys: string[]) => {
      if (failDelete) throw new Error("Blob store unavailable");
      for (const key of keys) objects.delete(key);
    },
  } as unknown as R2Bucket;
  const requestId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const upload = (now: number, input = bytes, attachmentId = id) =>
    stageTaskScreenshot(
      db,
      bucket,
      owner,
      { mode: "new", requestId },
      { id: attachmentId, name: "draft.png", mediaType: "image/png" },
      input,
      now,
    );
  const input = {
    id: requestId,
    title: "Draft with image",
    description: `![Screenshot][preview]\n\n[preview]: ${taskAttachmentApi(requestId, id)}`,
    status: "in-review",
  } as const;
  await expect(upload(1)).rejects.toThrow("Lost upload response");
  expect(await createTask(db, owner, input, 2)).toEqual({
    task: null,
    changed: false,
    version: 0,
  });
  const changed = bytes.slice();
  changed[changed.length - 1] = changed.at(-1)! ^ 1;
  expect(await upload(2, changed)).toEqual({ status: "conflict" });
  losePut = false;
  const receipt = await upload(3);
  expect(receipt).toMatchObject({ status: "staged", expiresAt: 3_600_001 });
  expect(objects.size).toBe(1);
  expect(await listTaskAttachments(db, "owner", requestId)).toEqual([]);
  expect(
    await readTaskAttachment(db, bucket, "owner", requestId, id),
  ).toBeNull();

  sqlite.exec(`CREATE TRIGGER fail_draft_commit BEFORE DELETE ON task_attachment_drafts
    BEGIN SELECT RAISE(ABORT, 'Draft commit failed'); END;`);
  await expect(createTask(db, owner, input, 4)).rejects.toThrow(
    "Draft commit failed",
  );
  expect(await getTask(db, "owner", requestId)).toBeNull();
  expect(sqlite.query("SELECT * FROM task_attachments").all()).toEqual([]);
  expect(
    sqlite.query("SELECT account_id, version FROM task_changes").all(),
  ).toEqual([]);
  expect(await upload(5)).toEqual(receipt);
  sqlite.exec("DROP TRIGGER fail_draft_commit");
  const abandonedId = crypto.randomUUID();
  expect(await upload(6, bytes, abandonedId)).toMatchObject({
    status: "staged",
  });
  const created = await createTask(db, owner, input, 7);
  expect(created).toMatchObject({
    changed: true,
    task: { description: input.description },
  });
  expect(await createTask(db, owner, input, 8)).toEqual({
    ...created,
    changed: false,
  });
  expect(await upload(9)).toEqual(receipt);
  expect(await listTaskAttachments(db, "owner", requestId)).toEqual([
    expect.objectContaining({ id }),
  ]);
  expect(
    await readTaskAttachment(db, bucket, "owner", requestId, id),
  ).toMatchObject({ object: bytes });

  const savedTask = created.task!;
  const lateId = crypto.randomUUID();
  expect(
    await stageTaskScreenshot(
      db,
      bucket,
      owner,
      { mode: "existing", taskId: requestId },
      { id: lateId, name: "late.png", mediaType: "image/png" },
      bytes,
      8,
    ),
  ).toMatchObject({ status: "staged" });
  expect(
    await updateTask(
      db,
      "owner",
      requestId,
      {
        ...savedTask,
        description:
          savedTask.description +
          `\n\n![Late](${taskAttachmentApi(requestId, lateId)})`,
      },
      3_600_008,
    ),
  ).toEqual({ status: "unavailable" });
  expect(await getTask(db, "owner", requestId)).toEqual(savedTask);

  const expiredTaskId = crypto.randomUUID();
  const expiredId = crypto.randomUUID();
  const expired = await stageTaskScreenshot(
    db,
    bucket,
    owner,
    {
      mode: "new",
      requestId: expiredTaskId,
    },
    { id: expiredId, name: "expired.png", mediaType: "image/png" },
    bytes,
    10,
  );
  expect(expired.status).toBe("staged");
  expect(
    await createTask(
      db,
      owner,
      {
        ...input,
        id: expiredTaskId,
        description: `![Expired](${taskAttachmentApi(expiredTaskId, expiredId)})`,
      },
      3_600_010,
    ),
  ).toEqual({ task: null, changed: false, version: 0 });
  expect(
    await createTask(
      db,
      owner,
      {
        ...input,
        id: expiredTaskId,
        description: "Submitted as text",
      },
      3_600_010,
    ),
  ).toMatchObject({ changed: true });
  expect(await upload(3_600_010, bytes, abandonedId)).toEqual({
    status: "expired",
  });
  failDelete = true;
  await expect(collectTaskAttachments(db, bucket, 3_600_010)).rejects.toThrow(
    "Blob store unavailable",
  );
  expect(objects.size).toBe(4);
  failDelete = false;
  await collectTaskAttachments(db, bucket, 3_600_010);
  expect(objects.size).toBe(1);
  expect(sqlite.query("SELECT * FROM task_attachment_drafts").all()).toEqual(
    [],
  );
  expect(
    (await deleteTask(db, "owner", requestId, created.task!.revision)).status,
  ).toBe("deleted");
  await collectTaskAttachments(db, bucket, 3_600_011);
  expect(objects.size).toBe(0);
});
