import { expect, it } from "@effect/vitest";
import { linkDestinationPath, linksPath } from "@orumai/core/links";
import { Database } from "bun:sqlite";
import { Base64Url } from "effect/encoding";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  type CreationWorkspace,
  creationAudienceHeader,
  creationDestinationsApi,
  creationRequestHeader,
  privateAudience,
} from "../creation-destination.ts";
import { digestSecret, extensionAccessPath } from "@orumai/core/extension-auth";
import {
  fileDocumentsApi,
  fileNameHeader,
  filesApi,
} from "../files-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import { workspaceIdHeader } from "../workspaces-contract.ts";
import { setupMcp } from "./mcp-test-fixture.ts";

const workspaceFixture = (sqlite: Database) => {
  const initial = sqlite
    .query<{ id: string }, []>(
      "SELECT workspace_id AS id FROM account_initial_workspaces WHERE account_id = 'owner'",
    )
    .get()!.id;
  const studio = crypto.randomUUID();
  const foreign = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('member', 1, 'member')",
  );
  sqlite.run(
    "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Studio', 'owner'), (?, 'Read-only', 'member')",
    [studio, foreign],
  );
  sqlite.run("INSERT INTO team_memberships VALUES (?, 'owner', ?, 1)", [
    foreign,
    crypto.randomUUID(),
  ]);
  sqlite.run(
    "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, 'owner')",
    [foreign],
  );
  const share = (workspaceId: string) =>
    sqlite.run("INSERT INTO team_memberships VALUES (?, 'member', ?, 1)", [
      workspaceId,
      crypto.randomUUID(),
    ]);
  const locations = (id: string) =>
    sqlite
      .query<{ workspace_id: string }, [string]>(
        "SELECT workspace_id FROM workspace_items WHERE id = ?",
      )
      .all(id)
      .map(({ workspace_id }) => workspace_id);
  return { initial, studio, foreign, share, locations };
};

const fileFixture = () => {
  let beforePut: (() => void) | undefined;
  const stored = new Map<
    string,
    { bytes: Uint8Array; customMetadata?: Record<string, string> }
  >();
  const bucket = {
    put: async (
      key: string,
      bytes: ArrayBuffer | Uint8Array,
      options?: { customMetadata?: Record<string, string> },
    ) => {
      beforePut?.();
      beforePut = undefined;
      if (stored.has(key)) return null;
      const object = {
        bytes:
          bytes instanceof Uint8Array
            ? bytes.slice()
            : new Uint8Array(bytes.slice(0)),
        ...(options?.customMetadata
          ? { customMetadata: options.customMetadata }
          : {}),
      };
      stored.set(key, object);
      return object;
    },
    head: async (key: string) => stored.get(key) ?? null,
    get: async (key: string) => {
      const item = stored.get(key);
      return item ? new Response(item.bytes.slice()) : null;
    },
  } as unknown as WorkerEnv["FILE_UPLOADS"];
  return {
    bucket,
    stored,
    beforePut: (run: () => void) => {
      beforePut = run;
    },
  };
};

it("creates tasks, linked prerequisites, documents and uploads only in the chosen workspace and fences changed audience and access", async () => {
  using sqlite = new Database(":memory:");
  const storage = fileFixture();
  const { request, session, origin } = await setupMcp(sqlite, {
    FILE_UPLOADS: storage.bucket,
  });
  const { initial, studio, foreign, share, locations } =
    workspaceFixture(sqlite);
  const auth = { cookie: session, origin, "x-effect-auth-csrf": "1" };
  const catalog = async () =>
    (await (
      await request(creationDestinationsApi, { headers: auth })
    ).json()) as CreationWorkspace[];
  expect((await catalog()).map(({ id }) => id).sort()).toEqual(
    [initial, studio].sort(),
  );
  const post = (
    path: string,
    body: object,
    workspaceId?: string,
    audience = privateAudience,
  ) =>
    request(path, {
      method: "POST",
      headers: {
        ...auth,
        "content-type": "application/json",
        ...(workspaceId
          ? {
              [workspaceIdHeader]: workspaceId,
              [creationAudienceHeader]: audience,
            }
          : {}),
      },
      body: JSON.stringify(body),
    });

  const initialTask = crypto.randomUUID();
  expect(
    (await post(tasksApi, { id: initialTask, title: "Legacy task" })).status,
  ).toBe(201);
  expect(locations(initialTask)).toEqual([initial]);
  const project = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at) VALUES (?, ?, 'project', 'Studio project', ?, 1, 1)",
    [studio, project, crypto.randomUUID()],
  );
  sqlite.run(
    "INSERT INTO workspace_task_projects VALUES (?, ?, 'Studio project', '', 'main', 1, '')",
    [studio, project],
  );
  const source = crypto.randomUUID();
  expect(
    (
      await post(
        tasksApi,
        { id: source, title: "Studio task", projectId: project },
        studio,
      )
    ).status,
  ).toBe(201);
  expect(locations(source)).toEqual([studio]);

  const rejected = crypto.randomUUID();
  for (const [workspaceId, fields] of [
    [initial, { projectId: project }],
    [studio, { projectId: project, prerequisiteFor: initialTask }],
    [studio, { prerequisiteFor: crypto.randomUUID() }],
    [foreign, {}],
    [studio, { tagIds: [crypto.randomUUID()] }],
  ] as const) {
    expect(
      (
        await post(
          tasksApi,
          { id: rejected, title: "Rejected", ...fields },
          workspaceId,
        )
      ).status,
    ).toBe(422);
    expect(locations(rejected)).toEqual([]);
  }

  const prerequisite = crypto.randomUUID();
  const createPrerequisite = () =>
    post(
      tasksApi,
      { id: prerequisite, title: "Prerequisite", prerequisiteFor: source },
      studio,
    );
  expect((await createPrerequisite()).status).toBe(201);
  expect((await createPrerequisite()).status).toBe(201);
  expect(locations(prerequisite)).toEqual([studio]);
  expect(
    sqlite
      .query(
        "SELECT workspace_id FROM workspace_item_edges WHERE source_id = ? AND target_id = ?",
      )
      .all(source, prerequisite),
  ).toEqual([{ workspace_id: studio }]);

  const document = crypto.randomUUID();
  expect(
    (
      await post(
        fileDocumentsApi,
        { id: document, title: "Scoped document" },
        studio,
      )
    ).status,
  ).toBe(201);
  expect(locations(document)).toEqual([studio]);

  const id = crypto.randomUUID();
  const upload = (audience = privateAudience) =>
    request(filesApi, {
      method: "POST",
      headers: {
        ...auth,
        [workspaceIdHeader]: studio,
        [creationAudienceHeader]: audience,
        [creationRequestHeader]: id,
        [fileNameHeader]: "fixture.txt",
        "content-type": "text/plain",
      },
      body: "workspace fixture",
    });
  storage.beforePut(() => share(studio));
  expect((await upload()).status).toBe(422);
  expect(locations(id)).toEqual([]);
  const audience = (await catalog()).find(({ id }) => id === studio)!.audience;
  expect(audience).not.toBe(privateAudience);
  expect((await upload()).status).toBe(422);
  const saved = await upload(audience);
  expect(saved.status, await saved.clone().text()).toBe(201);
  expect((await upload(audience)).status).toBe(201);
  expect(locations(id)).toEqual([studio]);
  expect(
    [...storage.stored.keys()].some(
      (key) => key === `workspace-content/${studio}/${id}`,
    ),
  ).toBe(true);

  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
    [studio],
  );
  expect((await upload(audience)).status).toBe(422);
  expect(locations(id)).toEqual([studio]);
});

it("keeps extension capture and MCP creation in the granted private workspace and rejects a formerly private default", async () => {
  using sqlite = new Database(":memory:");
  const { connect, useTool, request, call, session } = await setupMcp(sqlite);
  const { initial, studio, share, locations } = workspaceFixture(sqlite);
  const secret = `one_ext_${Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)))}`;
  expect(
    (
      await call(
        extensionAccessPath,
        {
          id: crypto.randomUUID(),
          digest: await digestSecret(secret),
          scope: "links",
        },
        session,
      )
    ).status,
  ).toBe(204);
  const extension = (path: string, body?: object) =>
    request(path, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  expect(await (await extension(linkDestinationPath)).json()).toEqual({
    workspaceId: initial,
  });
  const requestId = crypto.randomUUID();
  const capture = (workspaceId: string) =>
    extension(linksPath, {
      url: "https://example.net/saved",
      workspaceId,
      requestId,
    });
  expect((await capture(studio)).status).toBe(422);
  expect((await capture(initial)).status).toBe(201);
  expect((await capture(initial)).status).toBe(201);
  expect(locations(requestId)).toEqual([initial]);

  const { access_token: token } = await connect();
  const task = crypto.randomUUID();
  expect(
    (
      await useTool(token, "create_task", {
        title: "MCP capture",
        workspaceId: studio,
        requestId: task,
      })
    ).result?.isError,
  ).toBe(true);
  expect(locations(task)).toEqual([]);
  expect(
    (
      await useTool(token, "create_task", {
        title: "MCP capture",
        workspaceId: initial,
        requestId: task,
      })
    ).result?.structuredContent,
  ).toBeTruthy();
  expect(locations(task)).toEqual([initial]);

  // Model a later rollout in the fixture. Production still rejects initial-workspace memberships.
  sqlite.run("DROP TRIGGER protect_initial_workspace_membership");
  share(initial);
  expect((await extension(linkDestinationPath)).status).toBe(422);
  expect((await capture(initial)).status).toBe(422);
  const afterSharing = crypto.randomUUID();
  expect(
    (
      await useTool(token, "create_task", {
        title: "MCP capture",
        requestId: afterSharing,
      })
    ).result?.isError,
  ).toBe(true);
  expect(locations(afterSharing)).toEqual([]);
});
