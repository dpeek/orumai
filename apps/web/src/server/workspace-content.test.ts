import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { auditWorkspaceSnapshot } from "../../../../scripts/audit-soup.ts";
import {
  seedSoupWorkspaceFixture,
  soupFixture,
  upgradeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import { workspaceFileContentApi } from "../search-contract.ts";
import { fileImageApi } from "../files-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { deleteAccount } from "./account-deletion.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import {
  collectFileObjects,
  createDocument,
  createDocumentImage,
  createFile,
  deleteFile,
  getUploadedFile,
  readDocument,
  readDocumentImage,
  renameFile,
  updateDocument,
} from "./files-store.ts";
import {
  readLinks,
  recordLinkDelete,
  recordLinkInsert,
} from "./links-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const fileBucket = () => {
  const objects = new Map<string, Uint8Array>();
  const putHook: { run?: (key: string) => void } = {};
  const bucket = {
    put: async (key: string, bytes: ArrayBuffer | Uint8Array) => {
      if (objects.has(key)) return null;
      objects.set(
        key,
        bytes instanceof Uint8Array
          ? bytes.slice()
          : new Uint8Array(bytes.slice(0)),
      );
      putHook.run?.(key);
      return {};
    },
    get: async (key: string) => {
      const bytes = objects.get(key);
      return bytes ? new Response(bytes.slice()) : null;
    },
    delete: async (keys: string[]) => {
      for (const key of keys) objects.delete(key);
    },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
  } as unknown as WorkerEnv["FILE_UPLOADS"];
  return { bucket, objects, putHook };
};

it("reads upgraded legacy sources at their original keys and audits missing rows in both directions", async () => {
  using sqlite = new Database(":memory:");
  await seedSoupWorkspaceFixture(sqlite);
  await upgradeSoupWorkspaceFixture(sqlite);
  const db = testD1Database(sqlite);
  const { bucket, objects } = fileBucket();
  const { owner, teammate, file, authored, legacyLink, link } = soupFixture;
  const key = new Uint8Array(32);
  expect((await readLinks(db, teammate)).links).toEqual([
    {
      id: legacyLink,
      url: "https://example.invalid/private/legacy",
      savedAt: 1,
    },
  ]);
  sqlite.run("UPDATE links SET url = 'https://example.net/' WHERE id = ?", [
    link,
  ]);
  expect((await readLinks(db, owner)).links).toEqual([
    { id: link, url: "https://example.net", savedAt: 1 },
  ]);
  expect(await getUploadedFile(db, owner, file)).toMatchObject({
    key: `${owner}/${file}`,
    file: { name: "Fixture file", size: 7, createdAt: 1, updatedAt: 1 },
  });
  const existing = sqlite
    .query<{ key: string; kind: string; imageId: string }, [string]>(
      "SELECT key, kind, image_id AS imageId FROM workspace_file_objects WHERE item_id = ?",
    )
    .all(authored);
  const markdown = "# Legacy document";
  const body = existing.find((row) => row.kind === "body")!;
  const image = existing.find((row) => row.kind === "image")!;
  objects.set(body.key, new TextEncoder().encode(markdown));
  objects.set(image.key, new Uint8Array([1, 2, 3]));
  expect(await readDocument(db, bucket, owner, authored)).toMatchObject({
    markdown,
  });
  const rendered = await readDocumentImage(
    db,
    bucket,
    owner,
    authored,
    image.imageId,
  );
  expect(new Uint8Array(await rendered!.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3]),
  );
  expect(
    await readDocumentImage(db, bucket, teammate, authored, image.imageId),
  ).toBeNull();

  sqlite.run("UPDATE workspace_files SET document_key = ? WHERE item_id = ?", [
    image.key,
    authored,
  ]);
  await expect(readDocument(db, bucket, owner, authored)).rejects.toThrow(
    "unavailable",
  );
  expect(
    auditWorkspaceSnapshot(sqlite, key).issues.workspaceObjectReferenceGaps,
  ).toBe(1);
  sqlite.run("UPDATE workspace_files SET document_key = ? WHERE item_id = ?", [
    body.key,
    authored,
  ]);

  sqlite.run("DELETE FROM workspace_links WHERE id = ?", [link]);
  sqlite.run("DELETE FROM workspace_files WHERE item_id = ?", [file]);
  sqlite.run("UPDATE workspace_items SET kind = 'task' WHERE id = ?", [
    authored,
  ]);
  sqlite.run(
    "INSERT INTO workspace_links SELECT workspace_id, ?, 'https://example.net', 1 FROM account_initial_workspaces WHERE account_id = ?",
    [crypto.randomUUID(), owner],
  );
  expect(auditWorkspaceSnapshot(sqlite, key).issues).toMatchObject({
    missingLinkItems: 1,
    orphanLinkItems: 1,
    missingFileItems: 1,
    orphanFileItems: 1,
  });
  sqlite.run("UPDATE workspace_items SET kind = 'task' WHERE id = ?", [link]);
  // The legacy link writer's physical table remains usable if the projection drifts.
  sqlite.run("INSERT INTO links VALUES (?, ?, 'https://example.net/', 2)", [
    crypto.randomUUID(),
    owner,
  ]);
  expect((await readLinks(db, owner)).links).toHaveLength(2);
});

it("isolates links and content across workspaces and keeps bytes after the uploader departs", async () => {
  using sqlite = new Database(":memory:");
  const { bucket, objects, putHook } = fileBucket();
  const { env, request, signIn, cookies } = await setupWorker(sqlite, {
    FILE_UPLOADS: bucket,
  });
  const db = env.DB;
  const owner = "uploader";
  sqlite.run(
    "INSERT INTO accounts (id, active, security_revision) VALUES (?, 1, 'r')",
    [owner],
  );
  const first = { workspaceId: crypto.randomUUID(), accountId: owner };
  const second = { workspaceId: crypto.randomUUID(), accountId: "owner" };
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'First', ?), (?, 'Second', ?)",
    [first.workspaceId, first.accountId, second.workspaceId, second.accountId],
  );
  const transfer = () =>
    sqlite.run("UPDATE teams SET owner_id = 'owner' WHERE id = ?", [
      first.workspaceId,
    ]);
  const transferred = { ...first, accountId: "owner" };
  const cookie = cookies(await signIn(password));
  const headers = { cookie, [workspaceIdHeader]: second.workspaceId };
  expect((await request("/api/files", { headers })).status).toBe(400);
  expect((await request("/api/links", { headers })).status).toBe(400);

  const link = {
    id: crypto.randomUUID(),
    url: "https://example.net",
    savedAt: 17,
  };
  expect((await recordLinkInsert(db, first, link)).itemVersion).toBe(1);
  expect((await recordLinkInsert(db, second, link)).itemVersion).toBe(1);
  expect(await readLinks(db, first)).toMatchObject({ links: [link] });
  expect(await readLinks(db, second)).toMatchObject({ links: [link] });
  expect((await readLinks(db, "owner")).links).toEqual([]);
  await expect(readLinks(db, transferred)).rejects.toThrow(
    "Workspace unavailable",
  );

  const now = Date.now();
  const id = crypto.randomUUID();
  const image = crypto.randomUUID();
  const title = "Same title";
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const create = (scope: typeof first) =>
    createDocument(
      db,
      bucket,
      scope,
      { id, title, markdown: `# ${title}` },
      now,
    );
  const one = (await create(first)).document!;
  await create(second);
  expect(
    await createDocumentImage(
      db,
      bucket,
      first,
      id,
      image,
      "image/png",
      bytes,
      now,
    ),
  ).toBe(true);
  expect(await readDocumentImage(db, bucket, second, id, image)).toBeNull();
  const markdown = `![Fixture](${fileImageApi(id, image)})`;
  const edit = (scope: typeof first, revision: string) =>
    updateDocument(db, bucket, scope, id, { markdown, title, revision }, now);
  const download = (scope: typeof first) =>
    request(workspaceFileContentApi(scope.workspaceId, id), {
      headers: { cookie },
    });
  const privateDocument = await download(first);
  expect(privateDocument.status).toBe(404);
  const ownedDocument = await download(second);
  expect(ownedDocument.status).toBe(200);
  expect(ownedDocument.headers.get("content-disposition")).toContain(".md");
  expect(await ownedDocument.text()).toContain(title);
  const other = (await readDocument(db, bucket, second, id))!;
  expect(await edit(second, other.file.revision)).toBe("image_unavailable");
  const saved = await edit(first, one.file.revision);
  expect(saved).toMatchObject({ markdown });

  const metadata = {
    name: "same.png",
    mediaType: "image/png",
    previewType: "image/png" as const,
  };
  const upload = (scope: typeof first, time: number) =>
    createFile(db, bucket, scope, metadata, bytes, time);
  const firstUpload = await upload(first, now);
  const secondUpload = await upload(second, now);
  expect(await getUploadedFile(db, second, firstUpload.id)).toBeNull();

  // Lose the put response before publication. A retry reserves a new key.
  let failed = "";
  putHook.run = (key) => {
    failed = key;
    throw new Error("Interrupted upload");
  };
  const expired = now - 61 * 60_000;
  await expect(upload(second, expired)).rejects.toThrow("Interrupted upload");
  putHook.run = undefined;
  const retried = await upload(second, now);
  await collectFileObjects(db, bucket);
  expect(objects.has(failed)).toBe(false);
  expect(await getUploadedFile(db, second, retried.id)).toMatchObject({
    file: { name: metadata.name },
  });

  let staged = "";
  putHook.run = (key) => {
    staged = key;
    transfer();
  };
  await expect(upload(first, expired)).rejects.toThrow("unavailable");
  putHook.run = undefined;
  expect(objects.has(staged)).toBe(true);
  expect(
    await getUploadedFile(db, transferred, staged.split("/").at(-1)!),
  ).toBeNull();
  await expect(readDocument(db, bucket, first, id)).rejects.toThrow(
    "Workspace unavailable",
  );
  expect(await readDocument(db, bucket, transferred, id)).toMatchObject({
    markdown,
  });
  expect(await readLinks(db, transferred)).toMatchObject({ links: [link] });

  // Rehearse a surviving registered object with a legacy uploader prefix.
  const originalKey = (await getUploadedFile(db, transferred, firstUpload.id))!
    .key;
  const retainedKey = `${owner}/${firstUpload.id}`;
  sqlite.run("UPDATE workspace_files SET upload_key = ? WHERE upload_key = ?", [
    retainedKey,
    originalKey,
  ]);
  sqlite.run("UPDATE workspace_file_objects SET key = ? WHERE key = ?", [
    retainedKey,
    originalKey,
  ]);
  objects.set(retainedKey, objects.get(originalKey)!);
  objects.delete(originalKey);
  const erase = { getByName: () => ({ eraseAccount: async () => {} }) };
  Object.assign(env, {
    SAVED_LINKS: erase,
    FILES_INDEX: erase,
    TASKS_REPLICA: erase,
    INBOX_UPDATES: { getByName: () => ({ disconnectAccount: async () => {} }) },
  });
  await deleteAccount(env, owner);
  expect(
    sqlite.query("SELECT 1 FROM accounts WHERE id = ?").get(owner),
  ).toBeNull();
  expect(objects.has(retainedKey)).toBe(true);
  expect(
    await readDocumentImage(db, bucket, transferred, id, image),
  ).not.toBeNull();
  await collectFileObjects(db, bucket);
  expect(objects.has(staged)).toBe(false);

  const renamed = await renameFile(
    db,
    transferred,
    firstUpload.id,
    {
      revision: firstUpload.revision,
      name: "renamed.png",
    },
    now + 1,
  );
  expect(renamed.file).toMatchObject({ name: "renamed.png", createdAt: now });
  expect(
    await deleteFile(
      db,
      bucket,
      transferred,
      firstUpload.id,
      renamed.file!.revision,
      now + 1,
    ),
  ).toBe("deleted");
  expect(objects.has(retainedKey)).toBe(false);
  expect(await getUploadedFile(db, second, secondUpload.id)).not.toBeNull();
  expect((await recordLinkDelete(db, transferred, link.id)).removed).toBe(true);
  expect(await readLinks(db, second)).toMatchObject({ links: [link] });
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
});
