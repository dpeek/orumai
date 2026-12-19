import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  searchSelectionFor,
  searchSelectionHash,
} from "../collection-location.ts";
import {
  ItemReference,
  sameItemReference,
  workspaceItemReference,
  type MailConversationReference,
} from "../item-reference-contract.ts";
import { catalogItemsFormat } from "../item-sync-contract.ts";
import {
  searchApi,
  searchLimit,
  type SearchResponse,
  workspaceItemApi,
  workspaceItemPath,
  workspaceSearchParams,
} from "../search-contract.ts";
import { setItemReferenceRelation } from "./item-relations-store.ts";
import {
  password,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";
import { resolveItemReference } from "./workspace-item.ts";

const mail: MailConversationReference = {
  source: "mail",
  mailboxId: "personal",
  conversationItemId: crypto.randomUUID(),
  messageId: `0-1234567890123-${crypto.randomUUID()}.eml`,
};

it("prepares scoped item detail and relationship reads at D1's expression-depth limit", async () => {
  using sqlite = new Database(":memory:");
  const { env, cookies, signIn } = await setupWorker(sqlite);
  cookies(await signIn(password));
  const actor = workspaceActorFixture(sqlite, "owner");
  const prepare = vi.spyOn(env.DB, "prepare");
  await resolveItemReference(
    env.DB,
    actor,
    workspaceItemReference({
      workspaceId: crypto.randomUUID(),
      id: crypto.randomUUID(),
    }),
    "a".repeat(32),
    catalogItemsFormat,
  );

  const directory = await mkdtemp(join(tmpdir(), "workspace-item-depth-"));
  try {
    const path = join(directory, "fixture.sqlite");
    await Bun.write(path, sqlite.serialize());
    const statements = prepare.mock.calls.map(([sql]: [string]) => sql);
    expect(statements.length).toBeGreaterThan(0);
    const result = Bun.spawnSync(
      ["sqlite3", "-batch", "-bail", "-readonly", "-init", "/dev/null", path],
      {
        // SQLite applies expression limits when it prepares each statement.
        stdin: new TextEncoder().encode(
          `.limit expr_depth 100\n${statements.join(";\n")};\n`,
        ),
      },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps Mail conversation identity independent of the selected message and supports existing links", () => {
  const other = {
    ...mail,
    messageId: `0-9876543210123-${crypto.randomUUID()}`,
  };
  expect(Schema.is(ItemReference)(other)).toBe(true);
  expect(sameItemReference(mail, other)).toBe(true);
  expect(sameItemReference(mail, { ...other, mailboxId: "other" })).toBe(false);
  expect(Schema.is(ItemReference)({ ...mail, messageId: "bad/path" })).toBe(
    false,
  );
  expect(Schema.is(ItemReference)({ ...mail, mailboxId: "bad/path" })).toBe(
    false,
  );
  expect(
    Schema.is(ItemReference)({ ...mail, conversationItemId: mail.messageId }),
  ).toBe(false);
  const selection = { mailboxId: mail.mailboxId, id: mail.messageId! };
  expect(searchSelectionFor(searchSelectionHash(selection).slice(1))).toEqual(
    selection,
  );
});

it("resolves and edits only exact workspace references under a current grant", async () => {
  using sqlite = new Database(":memory:");
  const { env, cookies, signIn } = await setupWorker(sqlite);
  cookies(await signIn(password));
  const actor = workspaceActorFixture(sqlite, "owner");
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const id = crypto.randomUUID();
  const targetId = crypto.randomUUID();
  for (const [workspace, title] of [
    [first, "First"],
    [second, "Second"],
  ] as const) {
    sqlite.run(
      "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', ?)",
      [workspace, title],
    );
    for (const key of [id, targetId]) {
      sqlite.run(
        "INSERT INTO workspace_items VALUES (?, ?, 'task', ?, 'rev', 1, 1)",
        [workspace, key, title],
      );
    }
  }
  const ref = (workspaceId: string, itemId: string = id) =>
    workspaceItemReference({ workspaceId, id: itemId });
  const resolve = (input: unknown, revision?: string) =>
    resolveItemReference(env.DB, actor, input, revision);
  const grant = (workspace: string) =>
    sqlite
      .query<{ revision: string }, [string]>(
        "SELECT revision FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
      )
      .get(workspace)!.revision;
  const oldRevision = grant(first);
  const endpoints = { source: ref(first), target: ref(first, targetId) };
  const link = (source: unknown, target: unknown, revision: string) =>
    setItemReferenceRelation(
      env.DB,
      actor,
      { source, target },
      "related",
      true,
      revision,
    );

  expect(await resolve(ref(second))).toMatchObject({
    href: workspaceItemPath(second, id),
    detail: { item: { id, title: "Second" } },
  });
  const secondRevision = grant(second);
  sqlite.run(
    "DELETE FROM workspace_item_readers WHERE workspace_id = ? AND account_id = 'owner'",
    [second],
  );
  expect(
    await Promise.all(
      [
        ref(first),
        ref(second),
        ref(first, crypto.randomUUID()),
        ref(first, "malformed"),
        mail,
        { ...ref(first), source: "unimplemented" },
      ].map((input) => resolve(input)),
    ),
  ).toEqual([
    expect.objectContaining({
      href: workspaceItemPath(first, id),
      detail: expect.objectContaining({
        canEdit: true,
        item: expect.objectContaining({
          id,
          workspaceId: first,
          title: "First",
        }),
      }),
    }),
    null,
    null,
    null,
    null,
    null,
  ]);
  expect(
    await link(ref(second), ref(second, targetId), secondRevision),
  ).toBeNull();
  for (const unavailable of [
    ref(second),
    ref(first, "malformed"),
    ref(first, crypto.randomUUID()),
    mail,
  ]) {
    expect(await link(endpoints.source, unavailable, oldRevision)).toBeNull();
    expect(await link(unavailable, endpoints.target, oldRevision)).toBeNull();
  }
  const newRevision = "a".repeat(32);
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = ? WHERE workspace_id = ? AND account_id = 'owner'",
    [newRevision, first],
  );
  expect(await resolve(endpoints.source, oldRevision)).toBeNull();
  expect(
    await link(endpoints.source, endpoints.target, oldRevision),
  ).toBeNull();
  expect(await link(endpoints.source, endpoints.target, newRevision)).toBe(
    true,
  );
  expect((await resolve(endpoints.source))?.detail.related).toMatchObject([
    { id: targetId, title: "First", workspaceId: first },
  ]);
});

it("omits unreadable endpoints before Related counts, first pages and picker results", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const workspace = crypto.randomUUID();
  const hiddenWorkspace = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', 'Readable'), (?, 'owner', 'Hidden')",
    [workspace, hiddenWorkspace],
  );
  const putItem = (scope: string, id: string, title: string, kind = "task") => {
    sqlite.run("INSERT INTO workspace_items VALUES (?, ?, ?, ?, 'rev', 1, 1)", [
      scope,
      id,
      kind,
      title,
    ]);
    if (kind === "task")
      sqlite.run(
        "INSERT INTO workspace_tasks (workspace_id, item_id, status) VALUES (?, ?, 'not-started')",
        [scope, id],
      );
  };
  const source = crypto.randomUUID();
  const unlinked = crypto.randomUUID();
  const hidden = ["malformed", crypto.randomUUID()];
  putItem(workspace, source, "Source");
  putItem(workspace, unlinked, "Picker source");
  putItem(workspace, hidden[0]!, "A malformed item");
  putItem(workspace, hidden[1]!, "A view without a definition", "view");
  putItem(hiddenWorkspace, source, "Hidden source with the same ID");
  sqlite.run("DELETE FROM workspace_item_readers WHERE workspace_id = ?", [
    hiddenWorkspace,
  ]);
  const related = Array.from({ length: searchLimit + 1 }, (_, index) => {
    const id = crypto.randomUUID();
    putItem(workspace, id, `Visible ${String(index).padStart(2, "0")}`);
    return id;
  });
  for (const id of [...related, ...hidden])
    sqlite.run("INSERT INTO workspace_item_relations VALUES (?, ?, ?)", [
      workspace,
      ...[source, id].sort(),
    ]);

  const lookup = async (
    workspaceId: string,
    id: string,
    picker = false,
    offset = 0,
  ) => {
    const params = workspaceSearchParams(
      {
        query: "",
        type: "items",
        tagIds: [],
        sort: "title",
        workspaceIds: [workspaceId],
        ...(picker ? {} : { workspaceRelated: { workspaceId, id } }),
      },
      offset,
    );
    if (picker) params.set("linkFrom", id);
    const response = await call(`${searchApi}?${params}`, undefined, cookie);
    expect(response.status).toBe(200);
    return (await response.json()) as typeof SearchResponse.Type;
  };
  const first = await lookup(workspace, source);
  expect(first).toMatchObject({
    total: related.length,
    nextOffset: searchLimit,
    groups: [{ workspaceId: workspace, count: related.length }],
  });
  expect(first.results.map(({ id }) => id)).toEqual(
    related.slice(0, searchLimit),
  );
  expect(
    (await lookup(workspace, source, false, searchLimit)).results.map(
      ({ id }) => id,
    ),
  ).toEqual(related.slice(searchLimit));
  const detail = await call(
    workspaceItemApi(workspace, source),
    undefined,
    cookie,
  );
  expect(
    (await detail.json()).related.map(({ id }: { id: string }) => id),
  ).toEqual(related);

  const picker = await lookup(workspace, unlinked, true);
  expect(picker.total).toBe(related.length + 1);
  expect(picker.results.map(({ id }) => id)).toEqual(
    [source, ...related].slice(0, searchLimit),
  );
  for (const pick of [false, true]) {
    const missing = await lookup(workspace, crypto.randomUUID(), pick);
    expect(missing).toMatchObject({
      results: [],
      total: 0,
      groups: [],
      nextOffset: null,
    });
    expect(await lookup(hiddenWorkspace, source, pick)).toEqual(missing);
    expect(await lookup(workspace, hidden[1]!, pick)).toEqual(missing);
  }
});
