import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  fileApi,
  fileContentApi,
  FileDocument,
  fileDocumentApi,
  fileDocumentsApi,
  fileImageApi,
  fileImageKey,
  FileIndex,
  fileNameApi,
  fileNameHeader,
  filePreviewRevisionHeader,
  filesApi,
  StoredFile,
} from "../files-contract.ts";
import { filesAccountHeader, filesSyncPath } from "../files-sync-contract.ts";
import { Tag, tagsApi } from "../items-contract.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("requires ownership for uploaded files and preserves their content when renamed", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<string, ArrayBuffer>();
  const reads: string[] = [];
  const { env, request, signIn, cookies } = await setupWorker(sqlite, {
    FILE_UPLOADS: {
      put: async (key: string, bytes: ArrayBuffer) => {
        objects.set(key, bytes);
        return { size: bytes.byteLength };
      },
      get: async (key: string) => {
        reads.push(key);
        const bytes = objects.get(key);
        return bytes
          ? { size: bytes.byteLength, body: new Response(bytes).body }
          : null;
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const cookie = cookies(await signIn(password));
  const name = 'Résumé "draft".png';
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const upload = await request(filesApi, {
    method: "POST",
    headers: {
      cookie,
      origin: env.APP_ORIGIN,
      "x-effect-auth-csrf": "1",
      [fileNameHeader]: encodeURIComponent(name),
      "content-type": "image/png",
    },
    body: bytes,
  });
  expect(upload.status).toBe(201);
  const file = Schema.decodeUnknownSync(StoredFile)(await upload.json());
  expect(
    sqlite
      .query(
        "SELECT version, projected_version FROM file_changes WHERE account_id = 'owner'",
      )
      .get(),
  ).toEqual({
    version: 1,
    projected_version: 0,
  });
  expect(file).toMatchObject({
    name,
    size: bytes.length,
    previewType: "image/png",
  });
  expect([...objects.keys()]).toEqual([`owner/${file.id}`]);

  const foreign = crypto.randomUUID();
  sqlite
    .query(
      "INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, ?)",
    )
    .run(crypto.randomUUID());
  sqlite
    .query(
      "INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at) VALUES ('other', ?, 'file', 'private.png', ?, 1, 1)",
    )
    .run(foreign, crypto.randomUUID());
  sqlite
    .query(
      "INSERT INTO files (account_id, item_id, media_type, size, preview_type) VALUES ('other', ?, 'image/png', 8, 'image/png')",
    )
    .run(foreign);
  objects.set(`other/${foreign}`, bytes.buffer);

  for (const path of [
    fileApi(file.id),
    fileContentApi(file.id, "preview"),
    fileContentApi(file.id, "download"),
  ])
    expect((await request(path, {})).status).toBe(401);
  for (const path of [
    fileApi(foreign),
    fileContentApi(foreign, "preview"),
    fileContentApi(foreign, "download"),
  ])
    expect((await request(path, { headers: { cookie } })).status).toBe(404);
  expect(reads).toEqual([]);

  const index = await request(filesApi, { headers: { cookie } });
  expect(Schema.decodeUnknownSync(FileIndex)(await index.json()).files).toEqual(
    [file],
  );
  expect(
    (
      await request(filesApi, {
        headers: { cookie, [filesAccountHeader]: "other" },
      })
    ).status,
  ).toBe(403);
  expect(
    (await request(`${filesSyncPath}/owner`, { method: "HEAD" })).status,
  ).toBe(401);
  expect(
    (
      await request(`${filesSyncPath}/other`, {
        method: "HEAD",
        headers: { cookie },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(`${filesSyncPath}/owner`, {
        method: "HEAD",
        headers: { cookie },
      })
    ).status,
  ).toBe(204);
  const previewPath = fileContentApi(file.id, "preview");
  expect(
    (
      await request(previewPath, {
        headers: { cookie, [filesAccountHeader]: "other" },
      })
    ).status,
  ).toBe(403);
  const preview = await request(previewPath, {
    headers: { cookie, [filesAccountHeader]: "owner" },
  });
  expect(preview.headers.get(filePreviewRevisionHeader)).toBe(file.revision);
  expect(preview.headers.get("content-type")).toBe("image/png");
  expect(preview.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await preview.arrayBuffer())).toEqual(bytes);

  const rename = (
    id: string,
    name: string,
    revision: string,
    session = cookie,
  ) =>
    request(fileNameApi(id), {
      method: "PUT",
      headers: {
        cookie: session,
        origin: env.APP_ORIGIN,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ revision, name }),
    });
  expect((await rename(file.id, "new.png", file.revision, "")).status).toBe(
    401,
  );
  expect((await rename(foreign, "new.png", file.revision)).status).toBe(404);
  for (const invalid of [
    "",
    "  ",
    "folder/new.png",
    "invalid\n.png",
    "\ud800",
    "x".repeat(256),
  ])
    expect((await rename(file.id, invalid, file.revision)).status).toBe(400);
  const renamedName = 'Résumé "final".png';
  const saved = await rename(file.id, renamedName, file.revision);
  expect(saved.status).toBe(200);
  const renamed = Schema.decodeUnknownSync(StoredFile)(await saved.json());
  expect(renamed).toEqual({
    ...file,
    name: renamedName,
    revision: renamed.revision,
    updatedAt: expect.any(Number),
  });
  expect(renamed.revision).not.toBe(file.revision);
  const renamedPreview = await request(previewPath, { headers: { cookie } });
  expect(renamedPreview.headers.get(filePreviewRevisionHeader)).toBe(
    renamed.revision,
  );
  const stale = await rename(file.id, "stale.png", file.revision);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual(renamed);
  expect((await rename(file.id, renamedName, renamed.revision)).status).toBe(
    200,
  );
  const refreshed = await request(filesApi + "?since=1", {
    headers: { cookie },
  });
  expect(await refreshed.json()).toMatchObject({
    version: 2,
    files: [renamed],
  });
  expect([...objects.keys()]).toEqual([`owner/${file.id}`, `other/${foreign}`]);

  const download = await request(fileContentApi(file.id, "download"), {
    headers: { cookie },
  });
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("content-disposition")).toContain(
    "filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22.png",
  );
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
});

it("keeps document Markdown and images private and retries file object cleanup", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<
    string,
    { bytes: ArrayBuffer; httpMetadata?: { contentType: string } }
  >();
  let failDelete = false;
  const { env, request, signIn, cookies, call } = await setupWorker(sqlite, {
    FILE_UPLOADS: {
      put: async (
        key: string,
        input: Uint8Array | ArrayBuffer,
        options?: { httpMetadata?: { contentType: string } },
      ) => {
        if (objects.has(key)) return null;
        const bytes =
          input instanceof Uint8Array ? input.slice().buffer : input.slice(0);
        objects.set(key, { bytes, httpMetadata: options?.httpMetadata });
        return { size: bytes.byteLength };
      },
      get: async (key: string) => {
        const object = objects.get(key);
        return object
          ? {
              body: new Response(object.bytes).body,
              size: object.bytes.byteLength,
              httpMetadata: object.httpMetadata,
              arrayBuffer: async () => object.bytes,
            }
          : null;
      },
      delete: async (keys: string[]) => {
        if (failDelete) throw new Error("R2 temporarily unavailable");
        keys.forEach((key) => objects.delete(key));
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const cookie = cookies(await signIn(password));
  const headers = { cookie, origin: env.APP_ORIGIN, "x-effect-auth-csrf": "1" };
  const read = (path: string) => request(path, { headers });
  const write = (path: string, method: "PUT" | "DELETE", body: object) =>
    request(path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const decodeDocument = async (response: Response) =>
    Schema.decodeUnknownSync(FileDocument)(await response.json());

  const created = await call(fileDocumentsApi, {}, cookie);
  expect(created.status).toBe(201);
  const original = await decodeDocument(created);
  const { id, revision } = original.file;
  const documentUrl = fileDocumentApi(id);
  const imageUrl = fileImageApi(id, crypto.randomUUID());
  expect(original.file.authored).toBe(true);
  expect(
    (await write(fileNameApi(id), "PUT", { revision, name: "New name" }))
      .status,
  ).toBe(404);
  expect((await request(documentUrl, {})).status).toBe(401);
  const wrongAccount = { ...headers, [filesAccountHeader]: "other" };
  expect((await request(documentUrl, { headers: wrongAccount })).status).toBe(
    403,
  );
  for (const [path, method, body] of [
    [fileDocumentsApi, "POST", { title: "Wrong account" }],
    [tagsApi, "POST", { name: "Wrong account" }],
    [documentUrl, "PUT", { revision, title: "Wrong account", markdown: "" }],
    [fileApi(id), "DELETE", { revision }],
  ] as const) {
    expect(
      (
        await request(path, {
          method,
          headers: { ...wrongAccount, "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(403);
  }
  expect(await decodeDocument(await read(documentUrl))).toEqual(original);
  expect((await read(fileContentApi(id, "download"))).status).toBe(404);

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const uploadImage = (path: string, body: Uint8Array<ArrayBuffer>) =>
    request(path, { method: "POST", headers, body });
  expect((await uploadImage(imageUrl, new Uint8Array([1, 2, 3]))).status).toBe(
    415,
  );
  expect((await uploadImage(imageUrl, png)).status).toBe(201);
  expect((await request(imageUrl, {})).status).toBe(401);
  const { id: tagId } = Schema.decodeUnknownSync(Tag)(
    await (await call(tagsApi, { name: "Reference" }, cookie)).json(),
  );
  const markdown = `\uFEFF# Résumé 🐈

![Fixture](${imageUrl})`;
  const title = "Fixture notes";
  const firstSave = await write(documentUrl, "PUT", {
    revision,
    title,
    markdown,
  });
  expect(firstSave.status).toBe(200);
  const saved = await decodeDocument(firstSave);
  expect(saved.file.size).toBe(new TextEncoder().encode(markdown).byteLength);
  expect(await decodeDocument(await read(documentUrl))).toEqual(saved);
  const image = await read(imageUrl);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);

  const tagged = Schema.decodeUnknownSync(StoredFile)(
    await (
      await write(fileApi(id), "PUT", {
        revision: saved.file.revision,
        tagIds: [tagId],
      })
    ).json(),
  );
  expect(
    (await write(fileApi(id), "DELETE", { revision: saved.file.revision }))
      .status,
  ).toBe(409);
  const conflict = await write(documentUrl, "PUT", {
    revision: saved.file.revision,
    title,
    markdown: "Stale text",
  });
  expect(conflict.status).toBe(409);
  expect((await decodeDocument(conflict)).markdown).toBe(markdown);
  const unlinked = await decodeDocument(
    await write(documentUrl, "PUT", {
      revision: tagged.revision,
      title,
      markdown: "Removed image",
    }),
  );
  expect((await read(imageUrl)).status).toBe(404);
  const restored = await decodeDocument(
    await write(documentUrl, "PUT", {
      revision: unlinked.file.revision,
      title,
      markdown,
    }),
  );
  expect((await read(imageUrl)).status).toBe(200);

  const abandonedId = crypto.randomUUID();
  const abandonedUrl = fileImageApi(id, abandonedId);
  expect((await uploadImage(abandonedUrl, png)).status).toBe(201);
  const abandonedKey = fileImageKey("owner", id, abandonedId);
  sqlite
    .query("UPDATE file_objects SET expires_at = 0 WHERE key = ?")
    .run(abandonedKey);
  const { collectFileObjects } = await import("./files-store.ts");
  await collectFileObjects(env.DB, env.FILE_UPLOADS);
  expect(objects.has(abandonedKey)).toBe(false);
  expect((await read(abandonedUrl)).status).toBe(404);
  expect((await read(imageUrl)).status).toBe(200);

  const upload = await request(filesApi, {
    method: "POST",
    headers: {
      ...headers,
      [fileNameHeader]: "uploaded.png",
      "content-type": "image/png",
    },
    body: png,
  });
  const regular = Schema.decodeUnknownSync(StoredFile)(await upload.json());
  const pendingImage = fileImageApi(id, crypto.randomUUID());
  expect((await uploadImage(pendingImage, png)).status).toBe(201);
  failDelete = true;
  expect(
    (await write(fileApi(id), "DELETE", { revision: restored.file.revision }))
      .status,
  ).toBe(204);
  expect(
    (await write(fileApi(regular.id), "DELETE", { revision: regular.revision }))
      .status,
  ).toBe(204);
  expect((await read(imageUrl)).status).toBe(404);
  expect((await read(pendingImage)).status).toBe(404);
  expect((await read(documentUrl)).status).toBe(404);
  expect((await read(fileContentApi(regular.id, "download"))).status).toBe(404);
  expect(await (await read(filesApi)).json()).toMatchObject({
    files: [],
    tags: [{ id: tagId, name: "Reference" }],
  });
  expect(objects.size).toBeGreaterThan(0);
  failDelete = false;
  await collectFileObjects(env.DB, env.FILE_UPLOADS);
  expect(objects.size).toBe(0);
});
