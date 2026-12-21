import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { linksPath } from "@orumai/core/links";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import { filesAccountHeader } from "../files-contract.ts";
import { queryItems, relatedItems, searchItemIndex } from "../item-query.ts";
import {
  itemReadHeaders,
  itemsAccountHeader,
  type ItemIndex,
} from "../item-sync-contract.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { writeTaskView } from "./task-views-store.ts";
import { tagsApi } from "../items-contract.ts";
import {
  decodeWorkspaceSearchPage,
  rankSearchResults,
  searchApi,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  searchLimit,
  type SearchFilters,
  type SearchResponse,
} from "../search-contract.ts";
import { tasksApi, taskStatuses } from "../tasks-contract.ts";
import { readItemPage } from "./item-sync.ts";
import { setItemRelation } from "./item-relations-store.ts";
import { createTag } from "./items-store.ts";
import { createTask } from "./tasks-store.ts";
import {
  expectD1ReadDepth,
  password,
  setupWorker,
} from "./worker-test-fixture.ts";

const itemIndex = async (
  db: Parameters<typeof readItemPage>[0],
  account: string,
): Promise<ItemIndex> => {
  const { version, changes, more } = await readItemPage(db, account, 0);
  expect(more).toBe(false);
  return {
    version,
    items: changes.flatMap((row) =>
      row.kind === "item" && row.value ? [row.value] : [],
    ),
    relations: changes.flatMap((row) =>
      row.kind === "related" && row.linked ? [row] : [],
    ),
  };
};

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
  sqlite.run(
    `UPDATE mail_index_messages
     SET sender = 'Mailbox owner <owner@example.test>',
       recipient = 'Sam Rivera <sam@example.test>'
     WHERE mailbox_id = 'personal' AND id = ?`,
    [messageId(2)],
  );
  sqlite.run(
    `UPDATE mail_index_messages SET folder = 'inbox', sender = 'Avery Chen <avery@example.test>'
     WHERE mailbox_id = 'work' AND id = ?`,
    [messageId(2)],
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
    {
      mailboxId: "personal",
      title: "Re: Atlas Project",
      correspondent: "Sam Rivera",
      timestamp: 60,
    },
    {
      mailboxId: "work",
      title: "Fwd: Atlas Project",
      correspondent: "Avery Chen",
      timestamp: 30,
    },
  ]);
  expect(all.mailIncomplete).toBe(true);
  const browse = await search("workspace=all");
  expect(browse.results.filter(({ kind }) => kind === "mail")).toEqual([
    {
      kind: "mail",
      mailboxId: "personal",
      id: messageId(3),
      threadId: "thread",
      title: "Unrelated subject",
      timestamp: 80,
    },
    {
      kind: "mail",
      mailboxId: "work",
      id: messageId(2),
      threadId: "thread",
      title: "Fwd: Atlas Project",
      timestamp: 30,
      correspondent: "Avery Chen",
    },
  ]);
  expect(browse.mailIncomplete).toBe(true);
  expect(await search("workspace=all&type=mail", pilot)).toMatchObject({
    total: 0,
    results: [],
    mailIncomplete: false,
  });
  expect(
    (await search("workspace=all&type=mail&q=atlas+project")).results,
  ).toEqual(all.results.filter(({ kind }) => kind === "mail"));
  await setItemRelation(env.DB, "owner", doc, completed, true);
  expect(await search(`q=atlas&relatedTo=${doc}`)).toMatchObject({
    results: [{ id: completed }],
    mailIncomplete: false,
  });
  expect(ids(await search(`q=atlas&relatedTo=${doc}`, pilot))).toEqual([]);
  expect(ids(await search(`q=atlas&relatedTo=${pilotTask}`))).toEqual([]);
  await setItemRelation(env.DB, "owner", doc, completed, false);
  expect(
    (await search("q=atlas+PROJECT&sort=title")).results.map(
      ({ title }) => title,
    ),
  ).toEqual([
    "Atlas Project canceled",
    "Atlas Project.pdf",
    "Fwd: Atlas Project",
    "Project Atlas complete",
    "Re: Atlas Project",
  ]);
  expect(
    (await call(`${searchApi}?q=atlas&sort=invalid`, undefined, owner)).status,
  ).toBe(400);
  const excludeFiles = `${searchExcludeFilesParam}=1`;
  const excludeTasks = `${searchExcludeTasksParam}=1`;
  expect(ids(await search("type=all"))).toEqual([]);
  expect(
    (await call(`${searchApi}?type=items&linkFrom=invalid`, undefined, owner))
      .status,
  ).toBe(400);
  expect(ids(await search(`type=items&linkFrom=${pilotTask}`))).toEqual([]);
  expect(ids(await search("type=tags"))).toEqual([]);
  expect(ids(await search("type=items"))).toEqual([
    doc,
    completed,
    filename,
    canceled,
  ]);
  expect(await search("type=items&q=atlas+PROJECT")).toEqual({
    results: all.results.filter(({ kind }) => kind !== "mail"),
    mailIncomplete: false,
  });
  expect(ids(await search(`type=items&${excludeFiles}`))).toEqual([
    completed,
    canceled,
  ]);
  expect(ids(await search(`type=items&${excludeTasks}`))).toEqual([
    doc,
    filename,
  ]);
  expect(ids(await search("type=items", pilot))).toEqual([
    pilotTask,
    pilotFile,
  ]);
  expect(await search(`q=atlas+PROJECT&${excludeFiles}`)).toEqual({
    ...all,
    results: all.results.filter(({ kind }) => kind !== "file"),
  });
  expect(ids(await search(`q=atlas&type=files&${excludeFiles}`))).toEqual([
    filename,
  ]);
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
    searchItemIndex(await itemIndex(env.DB, accountId), {
      query: "atlas",
      type: "tasks",
      tagIds: [],
    }),
  ).toEqual((await search("q=atlas&type=tasks", pilot)).results);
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

  const url = "https://example.org/reference?category=red";
  const save = await call(linksPath, { url }, owner);
  expect(save.status).toBe(201);
  const { id: saved } = (await save.json()) as { id: string };
  expect(ids(await search("type=links", pilot))).toEqual([]);
  expect(ids(await search(`type=items&linkFrom=${red}&linkKind=link`))).toEqual(
    [saved],
  );
  expect(ids(await search(`relatedTo=${red}`))).toEqual([]);
  expect(await setItemRelation(env.DB, "owner", red, saved, true)).toBe(true);
  const tagLinkIndex = await itemIndex(env.DB, "owner");
  for (const filters of [
    { type: "links", query: "" },
    { type: "all", query: "red" },
    { type: "links", query: "", relatedTo: red },
    { type: "tags", query: "", relatedTo: saved },
  ] as const) {
    const { type, query } = filters;
    const params = new URLSearchParams({ type, q: query });
    if (filters.relatedTo) params.set("relatedTo", filters.relatedTo);
    const remote = await search(params.toString());
    expect(ids(remote)).toEqual(type === "tags" ? [] : [saved]);
    expect(remote.results).toEqual(
      searchItemIndex(tagLinkIndex, { ...filters, tagIds: [] }),
    );
  }
  expect(ids(await search(`type=items&linkFrom=${red}&linkKind=link`))).toEqual(
    [],
  );
  expect(ids(await search(`relatedTo=${red}`, pilot))).toEqual([]);
  expect(ids(await search(`tag=${red}`))).toEqual([completed]);
  for (const path of [
    `${searchApi}?type=items`,
    `${searchApi}?q=atlas&${excludeFiles}&${excludeTasks}`,
    `${searchApi}?q=atlas&type=files`,
    tagsApi,
  ]) {
    for (const header of [filesAccountHeader, itemsAccountHeader]) {
      const mismatched = await request(path, {
        headers: { cookie: pilot, [header]: "owner" },
      });
      expect(mismatched.status).toBe(403);
    }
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
  const alphabetical = await search("q=atlas&sort=title");
  expect(alphabetical.results).toHaveLength(searchLimit);
  expect(alphabetical.results[0]?.title).toBe("Atlas extra 0");
  expect(
    searchItemIndex(await itemIndex(env.DB, "owner"), {
      type: "all",
      query: "atlas",
      tagIds: [],
      sort: "title",
    }),
  ).toEqual(alphabetical.results);

  // Updated-time ties use the same ID ordering in D1 and the item index.
  const tie = crypto.randomUUID();
  const unicode = crypto.randomUUID();
  addFile.run("owner", tie, "ATLAS Project revised", crypto.randomUUID(), 50);
  addFile.run("owner", unicode, "RÉSUMÉ %_ Atlas", crypto.randomUUID(), 12);
  const ownerIndex = await itemIndex(env.DB, "owner");
  const compareFiles = async (
    filters: Pick<SearchFilters, "query" | "tagIds">,
    index = ownerIndex,
    cookie = owner,
  ) => {
    const parameters = new URLSearchParams({ q: filters.query, type: "files" });
    for (const tagId of filters.tagIds) parameters.append("tag", tagId);
    const server = await search(parameters.toString(), cookie);
    expect(searchItemIndex(index, { ...filters, type: "files" })).toEqual(
      server.results,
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
        await itemIndex(env.DB, accountId),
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
  // Fill the first page with linked files. The picker should return the
  // next eligible items instead of discarding the entire page after ranking.
  for (const { id } of bounded.results) {
    await setItemRelation(env.DB, "owner", canceled, id, true);
  }
  const mixedIndex = await itemIndex(env.DB, "owner");
  const excludeIds = relatedItems(mixedIndex, canceled).map(({ id }) => id);
  expect(excludeIds).toHaveLength(searchLimit);
  const fetchItems = vi.fn((path: string, init: RequestInit) =>
    request(path, { ...init, headers: { ...init.headers, cookie: owner } }),
  );
  vi.stubGlobal("fetch", fetchItems);
  try {
    for (const query of [" ", "Atlas Project", "Atlas"]) {
      const args = {
        accountId: "owner",
        query,
        sourceId: canceled,
        excludeIds,
        signal: new AbortController().signal,
      };
      fetchItems.mockClear();
      const warm = await queryItems({ ...args, index: mixedIndex });
      expect(fetchItems).not.toHaveBeenCalled();
      expect(warm.map(({ id }) => id)).toContain(completed);
      expect(warm.map(({ id }) => id)).not.toContain(canceled);
      expect(await queryItems({ ...args, index: null })).toEqual(warm);
      expect(fetchItems).toHaveBeenCalledOnce();
    }
  } finally {
    vi.unstubAllGlobals();
  }
  for (const query of ["Atlas Project", "Atlas"]) {
    const params = new URLSearchParams({ q: query });
    const combined = await search(params.toString());
    const filters = { query, type: "all", tagIds: [] } as const;
    const remote = await search(`${params}&type=mail`);
    expect(
      rankSearchResults([
        ...searchItemIndex(mixedIndex, filters),
        ...remote.results,
      ]),
    ).toEqual(combined.results);
    expect(remote.mailIncomplete).toBe(combined.mailIncomplete);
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

  // Saved views can still be linked and restored through their own workflows.
  const id = crypto.randomUUID();
  const receipt = crypto.randomUUID();
  const write = (input: Parameters<typeof writeTaskView>[2], now: number) =>
    writeTaskView(env.DB, "owner", input, now);
  await write({ _tag: "Create", id }, 599);
  await write({ _tag: "Rename", id, name: "Saved roadmap" }, 600);
  const result = { id, title: "Saved roadmap", kind: "view" };
  const visible = [{ ...result, timestamp: 600 }];
  for (const params of [
    "type=views",
    "q=roadmap",
    "q=roadmap&type=items",
    "q=roadmap&itemType=views&itemType=tags",
    "workspace=all&q=roadmap",
  ])
    expect((await search(params)).results).toEqual([]);
  expect(
    (await search(`type=items&linkFrom=${completed}&q=roadmap`)).results,
  ).toEqual(visible);
  expect((await search(`type=items&linkFrom=${id}`, pilot)).results).toEqual(
    [],
  );
  expect((await search("q=roadmap&type=tasks")).results).toEqual([]);
  const viewChoices = "workspace=all&type=relation-choices&q=roadmap";
  expect(ids(await search(viewChoices))).toEqual([id]);
  expect(ids(await search(viewChoices, pilot))).toEqual([]);
  const snapshot = await itemIndex(env.DB, "owner");
  expect(
    searchItemIndex(snapshot, { type: "views", query: "", tagIds: [] }),
  ).toEqual([]);
  await setItemRelation(env.DB, "owner", id, completed, true);
  expect(ids(await search(`relatedTo=${id}`))).toEqual([completed]);
  expect((await search(`relatedTo=${completed}`)).results).toEqual([]);
  expect(
    (await search(`type=items&linkFrom=${completed}&q=roadmap`)).results,
  ).toEqual([]);
  expect(ids(await search(`type=items&linkFrom=${id}`))).not.toContain(
    completed,
  );
  await write({ _tag: "Delete", id, receipt }, 601);
  expect(ids(await search(viewChoices))).toEqual([]);
  expect((await search("type=views")).results).toEqual([]);
  expect(ids(await search(`relatedTo=${id}`))).toEqual([]);
  expect(ids(await search(`relatedTo=${completed}&type=views`))).toEqual([]);
  expect((await search(`type=items&linkFrom=${id}`)).results).toEqual([]);
  expect(
    searchItemIndex(await itemIndex(env.DB, "owner"), {
      type: "views",
      query: "",
      tagIds: [],
    }),
  ).toEqual([]);
  await write({ _tag: "Restore", id, receipt }, 602);
  expect((await search("type=views")).results).toEqual([]);
  expect(ids(await search(`relatedTo=${id}`))).toEqual([completed]);
});

it("prepares Mail and workspace searches at D1's expression-depth limit", async () => {
  using sqlite = new Database(":memory:");
  const { env, cookies, signIn, request } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const prepare = vi.spyOn(env.DB, "prepare");
  for (const filters of [
    "type=mail",
    "type=all&q=planning",
    `type=tasks&workspaceRelated=${crypto.randomUUID()}/${crypto.randomUUID()}`,
  ]) {
    const response = await request(`${searchApi}?workspace=all&${filters}`, {
      headers: { cookie, ...itemReadHeaders },
    });
    expect(response.status).toBe(200);
  }
  await expectD1ReadDepth(sqlite, prepare.mock.calls);
});

it("pages an empty search across readable mailboxes in a stable conversation order", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn } = await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  sqlite.exec(`INSERT INTO mailboxes (id, owner_account_id, name) VALUES ('work', 'owner', 'Work');
    INSERT INTO mailbox_grants VALUES ('owner', 'work', 1, 0, 0)`);
  const insert = sqlite.query(`INSERT INTO mail_index_messages
    (mailbox_id, id, thread_id, folder, sender, recipient, subject, timestamp)
    VALUES (?, ?, ?, 'sent', '', '', ?, ?)`);
  // Identical message IDs and dates in different mailboxes must remain distinct.
  const expected = [];
  for (let i = searchLimit + 1; i > 0; i--) {
    const id = `0-0000000000001-00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    for (const mailboxId of ["personal", "work"]) {
      insert.run(mailboxId, id, id, "Planning", i);
      expected.push({
        kind: "mail",
        id,
        threadId: id,
        mailboxId,
        title: "Planning",
        timestamp: i,
      });
    }
  }
  for (const filters of [
    "type=mail",
    "itemType=mail&sort=title",
    "sort=workspace",
  ]) {
    const rows = [];
    for (const offset of [0, searchLimit, searchLimit * 2]) {
      const response = await call(
        `${searchApi}?workspace=all&q=+&${filters}&offset=${offset}`,
        undefined,
        owner,
      );
      expect(response.status).toBe(200);
      const page = decodeWorkspaceSearchPage(await response.json());
      expect(page.total).toBe(expected.length);
      expect(page.groups).toEqual([
        { workspaceId: null, count: expected.length },
      ]);
      expect(page.results).toHaveLength(
        Math.min(searchLimit, expected.length - offset),
      );
      expect(page.nextOffset).toBe(
        offset + searchLimit < expected.length ? offset + searchLimit : null,
      );
      rows.push(...page.results);
    }
    expect(rows).toEqual(
      filters.includes("title")
        ? expected.toSorted((a, b) => a.id.localeCompare(b.id))
        : expected,
    );
  }
});

it("filters direct links in both directions before sorting and limiting results", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, env, signIn } = await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  const search = (params: string) =>
    call(`${searchApi}?${params}`, undefined, owner);
  const ids = async (params: string) => {
    const response = await search(params);
    expect(response.status).toBe(200);
    const { results } = (await response.json()) as typeof SearchResponse.Type;
    return results.map(({ id }) => id);
  };
  const item = sqlite.query(
    "INSERT INTO items VALUES ('owner', ?, ?, ?, 'r', 1, ?)",
  );
  const keys = Array.from({ length: searchLimit + 2 }, () =>
    crypto.randomUUID(),
  ).sort();
  const source = keys.splice(1, 1)[0]!;
  item.run(source, "task", "Plan", 1);
  for (const [i, id] of keys.entries()) {
    item.run(id, "file", `Report ${String(i).padStart(3, "0")}`, i + 1);
    await setItemRelation(env.DB, "owner", source, id, true);
  }
  const tag = (await createTag(env.DB, "owner", "Red"))!.tag.id;
  sqlite.run("INSERT INTO item_tags VALUES ('owner', ?, ?)", [keys[0]!, tag]);
  const indirect = crypto.randomUUID();
  item.run(indirect, "file", "Another report", 999);
  await setItemRelation(env.DB, "owner", indirect, keys[0]!, true);
  const linked = `relatedTo=${source}`;
  expect(await ids(linked)).toEqual(keys.toReversed().slice(0, searchLimit));
  expect(await ids(`${linked}&sort=title`)).toEqual(keys.slice(0, searchLimit));
  expect(await ids(`${linked}&type=files&tag=${tag}&q=report`)).toEqual([
    keys[0],
  ]);
  expect(await ids(`${linked}&tag=${tag}&q=another`)).toEqual([]);
  expect(await ids(`relatedTo=${keys[0]}&type=tasks`)).toEqual([source]);
  expect(await ids(`relatedTo=${crypto.randomUUID()}&q=report`)).toEqual([]);
  const snapshot = await itemIndex(env.DB, "owner");
  for (const sort of ["recent", "title"] as const) {
    const local = searchItemIndex(snapshot, {
      type: "all",
      query: "",
      tagIds: [],
      relatedTo: source,
      sort,
    });
    expect(await ids(`${linked}&sort=${sort}`)).toEqual(
      local.map(({ id }) => id),
    );
  }

  const project = {
    id: crypto.randomUUID(),
    name: "Apollo",
    repositoryUrl: "https://example.org/private-project-path",
    baseBranch: "sensitive-branch",
  };
  await createTaskProject(env.DB, "owner", project, 1200);
  expect(await ids("type=projects")).toEqual([project.id]);
  expect(await ids("q=apollo")).toEqual([project.id]);
  expect(await ids("q=private-project-path")).toEqual([]);
  expect(await ids("q=sensitive-branch")).toEqual([]);
  expect(
    await setItemRelation(env.DB, "owner", project.id, keys[0]!, true),
  ).toBe(true);
  expect(await ids(`relatedTo=${project.id}&type=files`)).toEqual([keys[0]]);
  expect(await ids(`relatedTo=${keys[0]}&type=projects`)).toEqual([project.id]);
  expect(await ids(`relatedTo=${project.id}&type=tasks`)).toEqual([]);
  const projectSnapshot = await itemIndex(env.DB, "owner");
  expect(
    searchItemIndex(projectSnapshot, {
      query: "",
      type: "files",
      tagIds: [],
      relatedTo: project.id,
    }).map((row) => row.id),
  ).toEqual([keys[0]]);
  expect(
    projectSnapshot.items.find((item) => item.id === project.id),
  ).toMatchObject({
    project: {
      repositoryUrl: project.repositoryUrl,
      baseBranch: project.baseBranch,
    },
  });
  const projects = searchItemIndex(projectSnapshot, {
    query: "",
    type: "projects",
    tagIds: [],
  });
  expect(projects).toEqual([
    {
      id: project.id,
      kind: "project",
      title: project.name,
      timestamp: 1200,
      metadata: { kind: "project", description: "" },
    },
  ]);
  expect(
    (
      (await (
        await search("type=projects")
      ).json()) as typeof SearchResponse.Type
    ).results,
  ).toEqual(projects);
  expect(
    searchItemIndex(projectSnapshot, {
      query: "private-project-path",
      type: "projects",
      tagIds: [],
    }),
  ).toEqual([]);

  // Even an existing edge must not make a mailbox record searchable.
  const mail = crypto.randomUUID();
  item.run(mail, "mail-conversation", "Hidden", 999);
  sqlite.run(
    "INSERT INTO item_relations VALUES ('owner', ?, ?)",
    [mail, source].sort(),
  );
  expect(await ids(`relatedTo=${mail}&q=plan`)).toEqual([]);
  expect(await ids(`${linked}&q=hidden`)).toEqual([]);
  const picker = `type=items&linkFrom=${source}`;
  for (let i = 0; i < searchLimit; i++)
    item.run(crypto.randomUUID(), "task", "Another report", 2000 + i);
  expect(await ids(picker)).not.toContain(indirect);
  expect(await ids(`${picker}&linkKind=file`)).toEqual([indirect]);
  expect(await ids(`${picker}&linkKind=file&q=another`)).toEqual([indirect]);
  expect(await ids(`${picker}&linkKind=project`)).toEqual([project.id]);
  for (const params of [
    "type=items&linkKind=file",
    "type=relation-choices",
    "type=relation-choices&workspace=all&itemType=mail",
    `${picker}&linkKind=mail`,
    `${picker}&linkKind=file&linkKind=task`,
    "relatedTo=",
    "relatedTo=invalid",
    `${linked}&${linked}`,
    `${linked}&linkFrom=${source}&type=items`,
    `${linked}&type=mail`,
  ])
    expect((await search(params)).status).toBe(400);
});

it("matches item index task results against SQLite across statuses, tags and the result limit", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, env, signIn } = await setupWorker(sqlite);
  const owner = cookies(await signIn(password));
  const compare = async (
    snapshot: ItemIndex,
    query: string,
    tagIds: readonly string[] = [],
  ) => {
    const filters = { query, type: "tasks", tagIds } as const;
    const params = new URLSearchParams({ q: query, type: filters.type });
    for (const id of tagIds) params.append("tag", id);
    const response = await call(`${searchApi}?${params}`, undefined, owner);
    expect(response.status).toBe(200);
    const local = {
      results: searchItemIndex(snapshot, filters),
      mailIncomplete: false,
    };
    expect(local).toEqual(await response.json());
    return local.results.map(({ id }) => id);
  };

  expect(await compare(await itemIndex(env.DB, "owner"), "December")).toEqual(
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
  const snapshot = await itemIndex(env.DB, "owner");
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
