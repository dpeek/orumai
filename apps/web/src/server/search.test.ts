import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import { filesAccountHeader } from "../files-sync-contract.ts";
import { tagsApi } from "../items-contract.ts";
import {
  rankSearchResults,
  searchApi,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  searchFileIndex,
  searchLimit,
  searchTaskSnapshot,
  type SearchFilters,
  type SearchResponse,
} from "../search-contract.ts";
import { tasksApi, taskStatuses } from "../tasks-contract.ts";
import { fileIndex } from "./files-store.ts";
import { createTag } from "./items-store.ts";
import { createTask, taskIndex } from "./tasks-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("searches scoped titles and the newest matching message per owned conversation", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, env, messages, request, signIn } =
    await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  expect(owner).toBeTruthy();
  const pilotEmail = "search-pilot@example.net";
  const pilotPassword = "search fixture private passphrase";
  const invitation = await call(invitationsPath, { email: pilotEmail }, owner);
  expect(invitation.status).toBe(201);
  const { accountId } = (await invitation.json()) as { accountId: string };
  const link = new URL(messages.at(-1)!.text.match(/https:\/\/\S+/u)![0]);
  vi.stubGlobal("fetch", async () => new Response(""));
  try {
    const activation = await call(redeemInvitationPath, {
      secret: link.hash.slice(1),
      newPassword: pilotPassword,
    });
    expect(activation.status).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = cookies(await signIn(pilotPassword, pilotEmail));
  expect(pilot).toBeTruthy();
  const tag = async (name: string) => {
    const response = await call(tagsApi, { name }, owner);
    expect(response.status).toBe(200);
    return ((await response.json()) as { id: string }).id;
  };
  const [red, blue] = [await tag("Red"), await tag("Blue")];
  const task = async (
    title: string,
    status: "completed" | "canceled",
    tagIds: string[],
    cookie: string,
  ) => {
    const id = crypto.randomUUID();
    const response = await call(
      tasksApi,
      { id, title, status, tagIds, description: "Body only" },
      cookie,
    );
    expect(response.status).toBe(201);
    return id;
  };
  const completed = await task(
    "Project Atlas complete",
    "completed",
    [red],
    owner,
  );
  const canceled = await task("Atlas Project canceled", "canceled", [], owner);
  const pilotTask = await task("Pilot Atlas Project", "completed", [], pilot);
  sqlite.query("UPDATE items SET updated_at = 70 WHERE id = ?").run(completed);
  sqlite.query("UPDATE items SET updated_at = 10 WHERE id = ?").run(canceled);
  const addFile =
    sqlite.query(`INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
    VALUES (?, ?, 'file', ?, ?, 1, ?)`);
  const filename = crypto.randomUUID();
  const doc = crypto.randomUUID();
  const pilotFile = crypto.randomUUID();
  addFile.run("owner", filename, "Atlas Project.pdf", crypto.randomUUID(), 50);
  addFile.run("owner", doc, "Project notes", crypto.randomUUID(), 80);
  addFile.run(
    accountId,
    pilotFile,
    "Pilot Atlas Project.pdf",
    crypto.randomUUID(),
    40,
  );
  sqlite
    .query(
      "INSERT INTO item_tags (account_id, item_id, tag_id) VALUES ('owner', ?, ?), ('owner', ?, ?)",
    )
    .run(filename, blue, doc, blue);

  sqlite
    .query(
      "INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('work', 'owner', 'Work'), ('private', ?, 'Private')",
    )
    .run(accountId);
  sqlite.exec("INSERT INTO mailbox_grants VALUES ('owner', 'work', 1, 0, 0)");
  sqlite.exec(`INSERT INTO mail_index_scans (mailbox_id, folder, scanned_at, ready)
    VALUES ('personal', 'inbox:list-mail', 1, 1), ('personal', 'sent:people', 1, 1), ('work', 'sent:people', 1, 1)`);
  const addMail = sqlite.query(`INSERT INTO mail_index_messages
    (mailbox_id, id, thread_id, folder, sender, recipient, subject, timestamp, deleted, archived)
    VALUES (?, ?, 'thread', ?, '', '', ?, ?, ?, ?)`);
  const messageId = (n: number) =>
    `0-0000000000001-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  addMail.run(
    "personal",
    messageId(1) + ".eml",
    "inbox",
    "Atlas Project",
    20,
    0,
    1,
  );
  addMail.run("personal", messageId(2), "sent", "Re: Atlas Project", 60, 0, 0);
  addMail.run("personal", messageId(3), "sent", "Unrelated subject", 80, 0, 0);
  addMail.run(
    "personal",
    messageId(4),
    "sent",
    "Deleted Atlas Project",
    100,
    1,
    0,
  );
  addMail.run("work", messageId(2), "sent", "Fwd: Atlas Project", 30, 0, 0);
  addMail.run(
    "private",
    messageId(5),
    "sent",
    "Private Atlas Project",
    90,
    0,
    0,
  );

  const search = async (parameters: string, cookie = owner) => {
    const response = await call(
      `${searchApi}?${parameters}`,
      undefined,
      cookie,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as typeof SearchResponse.Type;
  };
  const ids = (response: typeof SearchResponse.Type) =>
    response.results.map(({ id }) => id);
  expect((await call(`${searchApi}?q=atlas`)).status).toBe(401);
  expect(
    (await call(`${searchApi}?tag=invalid`, undefined, owner)).status,
  ).toBe(400);
  const all = await search("q=atlas+PROJECT");
  expect(ids(all)).toEqual([
    completed,
    messageId(2),
    filename,
    messageId(2),
    canceled,
  ]);
  expect(all.results.filter(({ kind }) => kind === "mail")).toMatchObject([
    { mailboxId: "personal", title: "Re: Atlas Project" },
    { mailboxId: "work", title: "Fwd: Atlas Project" },
  ]);
  expect(all.mailIncomplete).toBe(true);
  const excludeFiles = `${searchExcludeFilesParam}=1`;
  expect(await search(`q=atlas+PROJECT&${excludeFiles}`)).toEqual({
    ...all,
    results: all.results.filter(({ kind }) => kind !== "file"),
  });
  expect(ids(await search(`q=atlas&type=files&${excludeFiles}`))).toEqual([
    filename,
  ]);
  const excludeTasks = `${searchExcludeTasksParam}=1`;
  expect(await search(`q=atlas+PROJECT&${excludeTasks}`)).toEqual({
    ...all,
    results: all.results.filter(({ kind }) => kind !== "task"),
  });
  expect(
    await search(`q=atlas+PROJECT&${excludeFiles}&${excludeTasks}`),
  ).toEqual({
    ...all,
    results: all.results.filter(({ kind }) => kind === "mail"),
  });
  expect(ids(await search(`q=atlas&type=tasks&${excludeTasks}`))).toEqual([
    completed,
    canceled,
  ]);
  sqlite.exec(
    "INSERT INTO mail_index_scans (mailbox_id, folder, scanned_at, ready) VALUES ('work', 'inbox:list-mail', 1, 1)",
  );
  expect((await search("q=atlas&type=mail")).mailIncomplete).toBe(false);
  expect(await search(`tag=${red}&tag=${blue}`)).toMatchObject({
    results: [{ id: doc }, { id: completed }, { id: filename }],
    mailIncomplete: false,
  });
  expect(await search(`tag=${red}&tag=${blue}&${excludeFiles}`)).toMatchObject({
    results: [{ id: completed }],
    mailIncomplete: false,
  });
  expect(await search(`tag=${red}&tag=${blue}&${excludeTasks}`)).toMatchObject({
    results: [{ id: doc }, { id: filename }],
    mailIncomplete: false,
  });
  expect(
    ids(await search(`q=atlas&type=files&tag=${red}&tag=${blue}`)),
  ).toEqual([filename]);
  expect(ids(await search(`q=project&type=tasks&tag=${blue}`))).toEqual([]);
  expect(ids(await search(`q=project&type=mail&tag=${red}`))).toEqual([]);
  expect(ids(await search("q=body+only"))).toEqual([]);
  expect(ids(await search("q=atlas&mailbox=private", pilot))).toEqual([
    pilotTask,
    pilotFile,
  ]);
  expect(
    searchTaskSnapshot(await taskIndex(env.DB, accountId), {
      query: "atlas",
      type: "tasks",
      tagIds: [],
    }),
  ).toEqual(await search("q=atlas&type=tasks", pilot));
  expect(ids(await search(`tag=${red}`, pilot))).toEqual([]);
  expect(await search("q=atlas&type=mail", pilot)).toEqual({
    results: [],
    mailIncomplete: false,
  });

  expect(ids(await search(`q=atlas&${excludeFiles}`, pilot))).toEqual([
    pilotTask,
  ]);
  expect(ids(await search(`q=atlas&${excludeTasks}`, pilot))).toEqual([
    pilotFile,
  ]);
  expect(
    await search(`q=atlas&${excludeFiles}&${excludeTasks}`, pilot),
  ).toEqual({
    results: [],
    mailIncomplete: false,
  });

  for (const path of [
    `${searchApi}?q=atlas&${excludeFiles}&${excludeTasks}`,
    `${searchApi}?q=atlas&type=files`,
    tagsApi,
  ]) {
    const mismatched = await request(path, {
      headers: { cookie: pilot, [filesAccountHeader]: "owner" },
    });
    expect(mismatched.status).toBe(403);
  }

  for (let i = 0; i < searchLimit + 2; i++)
    addFile.run(
      "owner",
      crypto.randomUUID(),
      `Atlas extra ${i}`,
      crypto.randomUUID(),
      200 + i,
    );
  const bounded = await search("q=atlas");
  expect(bounded.results).toHaveLength(searchLimit);
  expect(bounded.results.at(-1)?.title).toBe("Atlas extra 2");

  // Give the fixture items file projections with a different creation order.
  // Updated-time ties must use the same ID ordering in D1 and the replica.
  const tie = crypto.randomUUID();
  const unicode = crypto.randomUUID();
  addFile.run("owner", tie, "ATLAS Project revised", crypto.randomUUID(), 50);
  addFile.run("owner", unicode, "RÉSUMÉ %_ Atlas", crypto.randomUUID(), 12);
  sqlite.exec(`
    INSERT INTO files (account_id, item_id, media_type, size)
    SELECT account_id, id, 'text/plain', 0 FROM items WHERE kind = 'file'
  `);
  sqlite.query("UPDATE items SET created_at = 9 WHERE id = ?").run(filename);
  const ownerIndex = await fileIndex(env.DB, "owner");
  expect(ownerIndex.files[0]).toMatchObject({ id: filename, updatedAt: 50 });
  const compareFiles = async (
    filters: Pick<SearchFilters, "query" | "tagIds">,
    index = ownerIndex,
    cookie = owner,
  ) => {
    const parameters = new URLSearchParams({ q: filters.query, type: "files" });
    for (const tagId of filters.tagIds) parameters.append("tag", tagId);
    const server = await search(parameters.toString(), cookie);
    expect(searchFileIndex(index, { ...filters, type: "files" })).toEqual(
      server,
    );
    return server;
  };
  expect(
    ids(await compareFiles({ query: " pRoJeCt\tATLAS  ", tagIds: [] })),
  ).toEqual([filename, tie].sort().reverse());
  expect(ids(await compareFiles({ query: "", tagIds: [red, blue] }))).toEqual([
    doc,
    filename,
  ]);
  expect(ids(await compareFiles({ query: "rÉsumÉ %_", tagIds: [] }))).toEqual([
    unicode,
  ]);
  expect(ids(await compareFiles({ query: "résumé %_", tagIds: [] }))).toEqual(
    [],
  );
  expect(
    (await compareFiles({ query: "Atlas", tagIds: [] })).results,
  ).toHaveLength(searchLimit);
  expect(
    ids(
      await compareFiles(
        { query: "Atlas", tagIds: [] },
        await fileIndex(env.DB, accountId),
        pilot,
      ),
    ),
  ).toEqual([pilotFile]);

  sqlite.query("UPDATE items SET updated_at = 50 WHERE id = ?").run(completed);
  sqlite.query("UPDATE items SET updated_at = 220 WHERE id = ?").run(canceled);
  sqlite
    .query(
      "UPDATE mail_index_messages SET timestamp = 50 WHERE mailbox_id = 'work'",
    )
    .run();
  const mixedIndex = await fileIndex(env.DB, "owner");
  const mixedTasks = await taskIndex(env.DB, "owner");
  for (const query of ["Atlas Project", "Atlas"]) {
    const params = new URLSearchParams({ q: query });
    const combined = await search(params.toString());
    const filters = { query, type: "all", tagIds: [] } as const;
    for (const [warmFiles, warmTasks] of [
      [true, false],
      [false, true],
      [true, true],
    ]) {
      const remote = await search(
        `${params}${warmFiles ? "&" + excludeFiles : ""}${warmTasks ? "&" + excludeTasks : ""}`,
      );
      const files = warmFiles
        ? searchFileIndex(mixedIndex, filters).results
        : remote.results.filter(({ kind }) => kind === "file");
      const tasks = warmTasks
        ? searchTaskSnapshot(mixedTasks, filters).results
        : remote.results.filter(({ kind }) => kind === "task");
      expect(
        rankSearchResults([
          ...files,
          ...tasks,
          ...remote.results.filter(({ kind }) => kind === "mail"),
        ]),
      ).toEqual(combined.results);
      expect(remote.mailIncomplete).toBe(combined.mailIncomplete);
    }
    if (query === "Atlas Project") {
      expect(ids(combined)).toEqual([
        canceled,
        messageId(2),
        ...[filename, tie].sort().reverse(),
        completed,
        messageId(2),
      ]);
    } else {
      expect(combined.results).toHaveLength(searchLimit);
      expect(ids(combined)).toContain(canceled);
    }
  }
});

it("matches Tasks replica results against SQLite across statuses, tags and the result limit", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, env, signIn } = await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  const compare = async (
    snapshot: Awaited<ReturnType<typeof taskIndex>>,
    query: string,
    tagIds: readonly string[] = [],
  ) => {
    const filters = { query, type: "tasks", tagIds } as const;
    const params = new URLSearchParams({ q: query, type: filters.type });
    for (const id of tagIds) params.append("tag", id);
    const response = await call(`${searchApi}?${params}`, undefined, owner);
    expect(response.status).toBe(200);
    const local = searchTaskSnapshot(snapshot, filters);
    expect(local).toEqual(await response.json());
    return local.results.map(({ id }) => id);
  };

  expect(await compare(await taskIndex(env.DB, "owner"), "December")).toEqual(
    [],
  );
  const addTag = async (name: string) =>
    (await createTag(env.DB, "owner", name))!.tag.id;
  const red = await addTag("Red");
  const blue = await addTag("Blue");
  const empty = await addTag("Unused");
  const actor = { accountId: "owner", kind: "owner" } as const;
  const ids = Array.from({ length: searchLimit + 5 }, () =>
    crypto.randomUUID(),
  );
  for (const [i, id] of ids.entries()) {
    await createTask(
      env.DB,
      actor,
      {
        id,
        title: "December RÉSUMÉ %_ reading list",
        description: "Description only",
        status: taskStatuses[i % taskStatuses.length]!,
        tagIds: i === 0 ? [red] : i === 1 ? [blue] : [],
      },
      i < 2 ? 1 : i === 2 ? 3 : 2,
    );
  }
  const snapshot = await taskIndex(env.DB, "owner");
  const tagged = ids.slice(0, 2).sort().reverse();
  expect(await compare(snapshot, "  list\tDECEMBER ", [red, blue])).toEqual(
    tagged,
  );
  expect(await compare(snapshot, "", [red, blue])).toEqual(tagged);
  expect(await compare(snapshot, "", [empty])).toEqual([]);
  expect(await compare(snapshot, "December", [crypto.randomUUID()])).toEqual(
    [],
  );
  for (const query of [" ", "description only", "December wrong", "résumé %_"])
    expect(await compare(snapshot, query)).toEqual([]);
  expect(await compare(snapshot, "rÉsumÉ %_")).toEqual([
    ids[2],
    ...ids
      .slice(3)
      .sort()
      .reverse()
      .slice(0, searchLimit - 1),
  ]);
});
