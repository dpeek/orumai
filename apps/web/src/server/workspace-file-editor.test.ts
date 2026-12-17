import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  FileDocument,
  StoredFile,
  fileApi,
  fileContentApi,
  fileDocumentApi,
  fileImageApi,
  fileNameApi,
  filePreviewRevisionHeader,
  filesAccountHeader,
} from "../files-contract.ts";
import {
  editorHeaders,
  editorMediaUrl,
  itemsAccessChangedStatus,
} from "../item-sync-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { createDocument, createFile, readDocument } from "./files-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

const fixture = async (sqlite: Database) => {
  const changes: unknown[] = [];
  const hooks: { put?: () => void; get?: () => void } = {};
  const objects = new Map<
    string,
    { bytes: ArrayBuffer; httpMetadata?: { contentType: string } }
  >();
  const { env, request, signIn, cookies, origin } = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({
        publish: async (change: unknown) => changes.push(change),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
    FILE_UPLOADS: {
      put: async (
        key: string,
        value: Uint8Array | ArrayBuffer,
        options: { httpMetadata?: { contentType: string } },
      ) => {
        const bytes =
          value instanceof Uint8Array ? value.slice().buffer : value;
        objects.set(key, { bytes, ...options });
        hooks.put?.();
        return { size: bytes.byteLength };
      },
      get: async (key: string) => {
        const object = objects.get(key);
        if (!object) return null;
        hooks.get?.();
        return {
          body: new Response(object.bytes).body,
          arrayBuffer: async () => object.bytes,
          size: object.bytes.byteLength,
          httpMetadata: object.httpMetadata,
        };
      },
      delete: async (keys: string[]) =>
        keys.forEach((key) => objects.delete(key)),
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const cookie = cookies(await signIn(password));
  const workspaceId = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Team', 'owner')",
    [workspaceId],
  );
  const source = () => ({
    workspaceId,
    initial: false,
    writable: true,
    accessRevision: sqlite
      .query<{ revision: string }, [string]>(
        "SELECT revision FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
      )
      .get(workspaceId)!.revision,
  });
  const rotate = () =>
    sqlite.run(
      "UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16))) WHERE workspace_id = ?",
      [workspaceId],
    );
  const headers = () => ({
    cookie,
    origin,
    "x-effect-auth-csrf": "1",
    [filesAccountHeader]: "owner",
    ...editorHeaders(source()),
  });
  const write = (path: string, body: object, method = "PUT") =>
    request(path, {
      method,
      headers: { ...headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const db = env.DB;
  const bucket = env.FILE_UPLOADS;
  const scope = { workspaceId, accountId: "owner" };
  const id = crypto.randomUUID();
  const now = Date.now();
  const document = (
    await createDocument(db, bucket, scope, { id, title: "Shared" }, now)
  ).document!;
  return {
    db,
    bucket,
    scope,
    source,
    rotate,
    headers,
    write,
    request,
    cookie,
    changes,
    hooks,
    id,
    document,
    now,
  };
};

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

it("saves a workspace document, images and tags without touching the same private id", async () => {
  using sqlite = new Database(":memory:");
  const {
    db,
    bucket,
    source,
    headers,
    write,
    request,
    cookie,
    changes,
    id,
    document,
    now,
  } = await fixture(sqlite);
  const path = fileDocumentApi(id);
  const original = (
    await createDocument(db, bucket, "owner", { id, title: "Private" }, now)
  ).document!;
  expect(await (await request(path, { headers: headers() })).json()).toEqual(
    document,
  );
  const mixed = { ...headers(), [workspaceIdHeader]: crypto.randomUUID() };
  expect((await request(path, { headers: mixed })).status).toBe(
    itemsAccessChangedStatus,
  );
  const image = fileImageApi(id, crypto.randomUUID());
  expect(
    (await request(image, { method: "POST", headers: headers(), body: png }))
      .status,
  ).toBe(201);
  const update = {
    revision: document.file.revision,
    title: "Shared notes",
    markdown: `![Inline](${image})`,
  };
  const saved = await write(path, update);
  expect(saved.status).toBe(200);
  const modified = Schema.decodeUnknownSync(FileDocument)(await saved.json());
  expect(modified).toMatchObject({
    file: { name: update.title },
    markdown: update.markdown,
  });
  expect(changes).toContainEqual({
    type: "items.workspace-changed",
    workspaceId: source().workspaceId,
    accessRevision: source().accessRevision,
  });
  const conflict = await write(path, update);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual(modified);
  const readImage = (url: string) => request(url, { headers: { cookie } });
  const inline = await readImage(
    editorMediaUrl(image, source()) + "&revision=" + modified.file.revision,
  );
  expect(new Uint8Array(await inline.arrayBuffer())).toEqual(png);
  expect((await readImage(image)).status).toBe(404);
  const tag = crypto.randomUUID();
  sqlite.run("INSERT INTO workspace_tags VALUES (?, ?, 'Design', 'design')", [
    source().workspaceId,
    tag,
  ]);
  const tagged = Schema.decodeUnknownSync(StoredFile)(
    await (
      await write(fileApi(id), {
        revision: modified.file.revision,
        tagIds: [tag],
      })
    ).json(),
  );
  expect(tagged.tagIds).toEqual([tag]);
  expect(
    (await write(fileApi(id), { revision: tagged.revision }, "DELETE")).status,
  ).toBe(204);
  expect((await request(path, { headers: headers() })).status).toBe(404);
  expect(await (await request(path, { headers: { cookie } })).json()).toEqual(
    original,
  );
});

it("pins previews and download links to the selected grant and allows workspace file renames", async () => {
  using sqlite = new Database(":memory:");
  const {
    db,
    bucket,
    scope,
    source,
    rotate,
    headers,
    write,
    request,
    cookie,
    now,
  } = await fixture(sqlite);
  const file = await createFile(
    db,
    bucket,
    scope,
    { name: "diagram.png", mediaType: "image/png", previewType: "image/png" },
    png.buffer,
    now,
  );
  const name = "sketch.png";
  const saved = await write(fileNameApi(file.id), {
    revision: file.revision,
    name,
  });
  expect(saved.status).toBe(200);
  const renamed = Schema.decodeUnknownSync(StoredFile)(await saved.json());
  expect(renamed.name).toBe(name);
  const preview = await request(fileContentApi(file.id, "preview"), {
    headers: headers(),
  });
  expect(preview.headers.get(filePreviewRevisionHeader)).toBe(renamed.revision);
  expect(new Uint8Array(await preview.arrayBuffer())).toEqual(png);
  const url = editorMediaUrl(fileContentApi(file.id, "download"), source());
  const download = () => request(url, { headers: { cookie } });
  expect(new Uint8Array(await (await download()).arrayBuffer())).toEqual(png);
  const stale = headers();
  rotate();
  expect((await download()).status).toBe(itemsAccessChangedStatus);
  expect((await request(fileApi(file.id), { headers: stale })).status).toBe(
    itemsAccessChangedStatus,
  );
  expect((await request(fileApi(file.id), { headers: headers() })).status).toBe(
    200,
  );
});

it("rechecks the editor grant after object storage reads and writes", async () => {
  using sqlite = new Database(":memory:");
  const {
    db,
    bucket,
    scope,
    rotate,
    headers,
    write,
    request,
    hooks,
    id,
    document,
  } = await fixture(sqlite);
  const path = fileDocumentApi(id);
  hooks.get = rotate;
  expect((await request(path, { headers: headers() })).status).toBe(404);
  hooks.get = undefined;
  hooks.put = rotate;
  const lost = await write(path, {
    revision: document.file.revision,
    title: "No longer authorized",
    markdown: "Do not publish",
  });
  expect(lost.status).toBe(404);
  expect(await readDocument(db, bucket, scope, id)).toEqual(document);
});
