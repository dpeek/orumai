import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  fileApi,
  FileDocument,
  fileDocumentApi,
  fileDocumentsApi,
  fileNameApi,
  fileNameHeader,
  filesApi,
  StoredFile,
} from "../files-contract.ts";
import { filesVersionHeader } from "../item-sync-contract.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("pairs file write responses, retries and conflicts with their own account version", async () => {
  using sqlite = new Database(":memory:");
  const objects = new Map<string, ArrayBuffer | Uint8Array>();
  const { env, request, signIn, cookies, call } = await setupWorker(sqlite, {
    FILE_UPLOADS: {
      put: async (key: string, bytes: ArrayBuffer | Uint8Array) => {
        objects.set(key, bytes);
        return { size: bytes.byteLength };
      },
      get: async (key: string) => ({
        arrayBuffer: async () => objects.get(key),
      }),
      delete: async () => {
        // Another write commits after the deletion but before R2 cleanup finishes.
        sqlite.exec(
          "UPDATE file_changes SET version = version + 1 WHERE account_id = 'owner'",
        );
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
  });
  const cookie = cookies(await signIn(password));
  const headers = { cookie, origin: env.APP_ORIGIN, "x-effect-auth-csrf": "1" };
  const write = (path: string, body: object, method = "PUT") =>
    request(path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const receipt = async (
    response: Response,
    status: number,
    version: number,
  ) => {
    expect(response.status).toBe(status);
    expect(response.headers.get(filesVersionHeader)).toBe(String(version));
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).not.toHaveProperty("version");
    return result;
  };

  const uploaded = await request(filesApi, {
    method: "POST",
    headers: { ...headers, [fileNameHeader]: "notes.txt" },
    body: "sample",
  });
  const file = Schema.decodeUnknownSync(StoredFile)(
    await receipt(uploaded, 201, 1),
  );
  const rename = (revision: string) =>
    write(fileNameApi(file.id), { name: "new.txt", revision });
  const renamed = Schema.decodeUnknownSync(StoredFile)(
    await receipt(await rename(file.revision), 200, 2),
  );
  expect(await receipt(await rename(renamed.revision), 200, 2)).toEqual(
    renamed,
  );
  expect(await receipt(await rename(file.revision), 409, 2)).toEqual(renamed);

  const id = crypto.randomUUID();
  const create = () =>
    call(fileDocumentsApi, { id, markdown: "draft" }, cookie);
  const doc = Schema.decodeUnknownSync(FileDocument)(
    await receipt(await create(), 201, 3),
  );
  expect(await receipt(await create(), 200, 3)).toEqual(doc);
  const edit = () =>
    write(fileDocumentApi(id), {
      title: "Notes",
      markdown: "edited",
      revision: doc.file.revision,
    });
  const saved = Schema.decodeUnknownSync(FileDocument)(
    await receipt(await edit(), 200, 4),
  );
  expect(await receipt(await edit(), 409, 4)).toEqual(saved);
  const tags = () =>
    write(fileApi(id), { revision: saved.file.revision, tagIds: [] });
  const tagged = Schema.decodeUnknownSync(StoredFile)(
    await receipt(await tags(), 200, 5),
  );
  expect(await receipt(await tags(), 409, 5)).toEqual(tagged);
  const remove = (revision: string) =>
    write(fileApi(id), { revision }, "DELETE");
  expect(await receipt(await remove(saved.file.revision), 409, 5)).toEqual(
    tagged,
  );
  const deleted = await remove(tagged.revision);
  expect(deleted.status).toBe(204);
  expect(deleted.headers.get(filesVersionHeader)).toBe("6");
  expect(
    sqlite
      .query("SELECT version FROM file_changes WHERE account_id = 'owner'")
      .get(),
  ).toEqual({ version: 7 });
});
