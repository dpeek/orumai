import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { usersPath } from "../account-invitation-contract.ts";
import {
  itemChangesApi,
  itemCursor,
  ItemPage,
  itemPageBytes,
  itemPageRecords,
  itemSourcesApi,
  ItemSources,
  itemsAccountHeader,
  itemsCursorHeader,
  itemsFormatHeader,
  itemsVersionHeader,
  workspaceItemsFormat,
  type ItemSource,
} from "../item-sync-contract.ts";
import {
  workspaceIdHeader,
  workspaceMemberApi,
} from "../workspaces-contract.ts";
import {
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("discovers only item readers and rechecks the member grant at every bounded page", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, cookies, signIn, origin } = await setupWorker(sqlite);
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
  const cookie = cookies(await signIn(pilotPassword, pilotEmail));
  const member = sqlite
    .query<{ id: string }, []>("SELECT id FROM accounts WHERE id <> 'owner'")
    .get()!.id;
  const session = { cookie, [itemsAccountHeader]: member };
  const list = async () => {
    const response = await request(itemSourcesApi, { headers: session });
    expect(response.status).toBe(200);
    expect(response.headers.get(itemsFormatHeader)).toBe(workspaceItemsFormat);
    return Schema.decodeUnknownSync(ItemSources)(await response.json());
  };
  const [initial] = await list();
  expect(initial).toMatchObject({ initial: true });
  const workspaceId = crypto.randomUUID();
  const pending = crypto.randomUUID();
  for (const id of [workspaceId, pending])
    sqlite.run(
      "INSERT INTO teams (id, name, owner_id) VALUES (?, 'Team', 'owner')",
      [id],
    );

  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO items VALUES (?, ?, 'task', 'Initial task', ?, 1, 1)",
    [member, id, revision],
  );
  sqlite.run("INSERT INTO tasks (account_id, item_id) VALUES (?, ?)", [
    member,
    id,
  ]);
  sqlite.run(
    "INSERT INTO workspace_items VALUES (?, ?, 'task', 'Shared task', ?, 1, 1)",
    [workspaceId, id, revision],
  );
  sqlite.run(
    "INSERT INTO workspace_tasks (workspace_id, item_id, description) VALUES (?, ?, 'Shared details')",
    [workspaceId, id],
  );
  const filler = sqlite.query("INSERT INTO workspace_tags VALUES (?, ?, ?, ?)");
  for (let n = 0; n < itemPageRecords; n++)
    filler.run(workspaceId, crypto.randomUUID(), "Tag " + n, "tag " + n);
  const tail = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO workspace_links VALUES (?, ?, 'https://example.invalid/late', 5)",
    [workspaceId, tail],
  );
  sqlite.run(
    "INSERT INTO team_memberships VALUES (?, ?, ?, 1), (?, ?, ?, NULL)",
    [
      workspaceId,
      member,
      crypto.randomUUID(),
      pending,
      member,
      crypto.randomUUID(),
    ],
  );
  const grant = (workspace: string) =>
    sqlite.run(
      "INSERT INTO workspace_item_readers (workspace_id, account_id) VALUES (?, ?)",
      [workspace, member],
    );
  grant(pending);
  expect(await list()).toEqual([initial]);
  grant(workspaceId);
  const [, shared] = await list();
  expect(shared).toMatchObject({ workspaceId, initial: false });

  const read = (
    source: ItemSource,
    version: number,
    after = itemCursor(source, version),
  ) =>
    request(`${itemChangesApi}?after=${after}`, {
      headers: {
        ...session,
        [workspaceIdHeader]: source.workspaceId,
        [itemsFormatHeader]: workspaceItemsFormat,
      },
    });
  const page = async (source: ItemSource, version: number) => {
    const response = await read(source, version);
    expect(response.status).toBe(200);
    expect(response.headers.get(workspaceIdHeader)).toBe(source.workspaceId);
    const body = await response.text();
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(
      itemPageBytes,
    );
    const value = Schema.decodeUnknownSync(ItemPage)(JSON.parse(body));
    expect(response.headers.get(itemsVersionHeader)).toBe(
      String(value.version),
    );
    expect(response.headers.get(itemsCursorHeader)).toBe(
      itemCursor(source, value.version),
    );
    return value;
  };
  const [own, first] = await Promise.all([page(initial!, 0), page(shared!, 0)]);
  expect(own.changes).toEqual([
    expect.objectContaining({
      id,
      value: expect.objectContaining({ title: "Initial task" }),
    }),
  ]);
  expect(first.changes[0]).toMatchObject({
    id,
    value: { title: "Shared task", task: { description: "Shared details" } },
  });
  expect(first.changes).toHaveLength(itemPageRecords);
  expect(first.more).toBe(true);
  expect(first.version).toBeGreaterThan(own.version);
  expect(
    (await read(initial!, 0, itemCursor(shared!, first.version))).status,
  ).toBe(409);
  expect((await read(initial!, first.version)).status).toBe(409);
  expect((await read(shared!, 0, "0")).status).toBe(400);
  const legacy = await request(itemChangesApi, { headers: session });
  expect(await legacy.text()).not.toContain("Shared task");

  expect(
    (
      await request(workspaceMemberApi(workspaceId, member), {
        method: "DELETE",
        headers: { cookie: owner, origin, "x-effect-auth-csrf": "1" },
      })
    ).status,
  ).toBe(204);
  const denied = await read(shared!, first.version);
  expect(denied.status).toBe(404);
  expect(denied.headers.has(itemsCursorHeader)).toBe(false);
  expect(await list()).toEqual([initial]);

  sqlite.run(
    "UPDATE items SET title = 'Initial edit' WHERE account_id = ? AND id = ?",
    [member, id],
  );
  const ownEdit = await page(initial!, own.version);
  expect(ownEdit.changes).toEqual([
    expect.objectContaining({
      id,
      value: expect.objectContaining({ title: "Initial edit" }),
    }),
  ]);
  sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, 1)", [
    workspaceId,
    member,
    crypto.randomUUID(),
  ]);
  expect(await list()).toEqual([initial]);
  grant(workspaceId);
  const [, rejoined] = await list();
  expect(rejoined!.accessRevision).not.toBe(shared!.accessRevision);
  expect((await read(shared!, first.version)).status).toBe(409);

  const replay = await page(rejoined!, 0);
  sqlite.run(
    "UPDATE workspace_items SET title = 'Shared edit' WHERE workspace_id = ? AND id = ?",
    [workspaceId, id],
  );
  sqlite.run("DELETE FROM workspace_links WHERE workspace_id = ? AND id = ?", [
    workspaceId,
    tail,
  ]);
  const replacement = await page(rejoined!, replay.version);
  expect(replacement).toMatchObject({
    more: false,
    linksComplete: true,
    projectsComplete: true,
  });
  expect(replacement.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id,
        value: expect.objectContaining({ title: "Shared edit" }),
      }),
      { kind: "item", id: tail, value: null },
    ]),
  );
  expect((await page(initial!, ownEdit.version)).changes).toEqual([]);
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16))) WHERE workspace_id = ? AND account_id = ?",
    [workspaceId, member],
  );
  expect((await read(rejoined!, replacement.version)).status).toBe(409);
  sqlite.run("DELETE FROM oneapp_auth_sessions WHERE subject_id = ?", [member]);
  expect((await read(rejoined!, replacement.version)).status).toBe(401);
  expect((await request(itemSourcesApi, { headers: session })).status).toBe(
    401,
  );
});
