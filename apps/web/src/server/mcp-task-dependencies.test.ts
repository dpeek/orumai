import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { taskDependenciesChanged } from "../item-relations-contract.ts";
import { tasksReadScope, tasksWriteScope } from "../mcp-access-contract.ts";
import type {
  McpTaskPage,
  McpTaskReceipt,
  McpTaskResult,
} from "../mcp-tasks-contract.ts";
import { tasksChanged } from "../tasks-contract.ts";
import { setupMcp } from "./mcp-test-fixture.ts";

type Receipt = typeof McpTaskReceipt.Type;
const edit = ({ id, revision }: Receipt, patch: object) => ({
  id,
  revision,
  ...patch,
});

const setup = async (sqlite: Database) => {
  const publish = vi.fn(async () => {});
  const { connect, useTool } = await setupMcp(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({ publish }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const token = (await connect([tasksReadScope, tasksWriteScope])).access_token;
  const tool = async <A>(name: string, args: object) => {
    const { result, error } = await useTool(token, name, args);
    expect(error).toBeUndefined();
    expect(result?.isError, JSON.stringify(result?.content)).toBeFalsy();
    return result!.structuredContent as A;
  };
  return {
    publish,
    create: (title: string, status = "not-started") =>
      tool<Receipt>("create_task", { title, status }),
    get: async ({ id }: Receipt) =>
      (await tool<typeof McpTaskResult.Type>("get_task", { id })).task,
    list: async (unblockedOnly = false) =>
      (
        await tool<typeof McpTaskPage.Type>("list_tasks", {
          status: "not-started",
          unblockedOnly,
        })
      ).tasks,
    update: (task: Receipt, patch: object) =>
      tool<Receipt>("update_task", edit(task, patch)),
    reject: async (task: Receipt, patch: object) => {
      const reply = await useTool(token, "update_task", edit(task, patch));
      expect(reply.result?.isError, JSON.stringify(patch)).toBe(true);
      return reply.result?.content;
    },
  };
};

it("shows direct edges only in task details and wakes the runner once per change", async () => {
  using sqlite = new Database(":memory:");
  const { create, get, list, update, publish } = await setup(sqlite);
  const deploy = await create("Deploy");
  const build = await create("Build", "completed");
  const review = await create("Review", "canceled");
  const before = await get(build);
  expect(before).toMatchObject({ dependsOn: [], blocks: [] });
  publish.mockClear();
  const add = { addDependencyIds: [build.id, build.id] };
  expect(await update(deploy, add)).toEqual(deploy);
  expect(await update(deploy, add)).toEqual(deploy);
  expect(
    await update(build, {
      addDependencyIds: [review.id],
      removeDependencyIds: [deploy.id],
    }),
  ).toEqual(build);
  expect(publish.mock.calls).toEqual([
    [taskDependenciesChanged, "owner"],
    [taskDependenciesChanged, "owner"],
  ]);
  expect(await get(build)).toEqual({
    ...before,
    dependsOn: [
      { id: review.id, title: "Review", status: "canceled", url: review.url },
    ],
    blocks: [
      {
        id: deploy.id,
        title: "Deploy",
        status: "not-started",
        url: deploy.url,
      },
    ],
  });
  const summary = {
    id: build.id,
    title: "Build",
    status: "completed",
    url: build.url,
  };
  expect((await get(deploy)).dependsOn).toEqual([summary]);
  expect((await get(review)).blocks).toEqual([summary]);
  const tasks = await list();
  expect(tasks).toMatchObject([{ id: deploy.id, revision: deploy.revision }]);
  expect(tasks[0]).not.toHaveProperty("dependsOn");
  expect(tasks[0]).not.toHaveProperty("blocks");
  expect(await list(true)).toEqual([]);

  publish.mockClear();
  const remove = { removeDependencyIds: [review.id, review.id] };
  expect(await update(build, remove)).toEqual(build);
  expect(await update(build, remove)).toEqual(build);
  expect(publish.mock.calls).toEqual([[taskDependenciesChanged, "owner"]]);
  expect((await get(review)).blocks).toEqual([]);
  expect(await list(true)).toEqual(tasks);
});

it("commits task edits and prerequisite replacements together and rejects stale revisions", async () => {
  using sqlite = new Database(":memory:");
  const { create, get, update, reject, publish } = await setup(sqlite);
  const task = await create("Deliver");
  const first = await create("Draft");
  const next = await create("Approve");
  const check = await create("Check");
  await update(task, { addDependencyIds: [first.id] });
  publish.mockClear();
  const saved = await update(task, {
    title: "Deliver today",
    removeDependencyIds: [first.id],
    addDependencyIds: [next.id, check.id, next.id],
  });
  expect(publish.mock.calls).toEqual([
    [tasksChanged, "owner"],
    [taskDependenciesChanged, "owner"],
  ]);
  expect(saved.revision).not.toBe(task.revision);
  const detail = await get(task);
  expect(detail).toMatchObject({
    revision: saved.revision,
    title: "Deliver today",
  });
  expect(detail.dependsOn.map(({ id }) => id).sort()).toEqual(
    [next.id, check.id].sort(),
  );
  expect((await get(first)).blocks).toEqual([]);
  expect((await get(next)).blocks).toMatchObject([
    { id: task.id, title: detail.title },
  ]);
  publish.mockClear();
  expect(await reject(task, { removeDependencyIds: [next.id] })).toMatchObject([
    { text: expect.stringContaining("latest revision") },
  ]);
  expect(await get(task)).toEqual(detail);
  expect(publish).not.toHaveBeenCalled();
});

it("rolls back all fields and edges on cycles, conflicting edits and inaccessible targets", async () => {
  using sqlite = new Database(":memory:");
  const { create, get, update, reject, publish } = await setup(sqlite);
  const start = await create("Start");
  const middle = await create("Middle");
  const end = await create("End");
  const old = await create("Original prerequisite");
  const valid = await create("Possible prerequisite");
  await update(start, { addDependencyIds: [middle.id] });
  await update(middle, { addDependencyIds: [end.id] });
  await update(end, { addDependencyIds: [old.id] });
  const foreign = crypto.randomUUID();
  const tag = crypto.randomUUID();
  sqlite.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('other', 1, '1');
    INSERT INTO items VALUES ('other','${foreign}','task','Private','${crypto.randomUUID()}',1,1);
    INSERT INTO tasks (account_id,item_id) VALUES ('other','${foreign}');
    INSERT INTO tags VALUES ('owner','${tag}','Tag','tag');
  `);
  const before = await get(end);
  expect(before).toMatchObject({
    blocks: [{ id: middle.id }],
    dependsOn: [{ id: old.id }],
  });
  publish.mockClear();
  const cycle = await reject(end, {
    removeDependencyIds: [old.id],
    addDependencyIds: [valid.id, start.id],
  });
  expect(cycle).toMatchObject([{ text: expect.stringContaining("cycle") }]);
  expect(await get(end)).toEqual(before);
  for (const invalid of [
    start.id,
    end.id,
    old.id,
    tag,
    foreign,
    crypto.randomUUID(),
  ]) {
    await reject(end, {
      title: "Must not persist",
      removeDependencyIds: [old.id],
      addDependencyIds: [valid.id, invalid],
    });
    expect(await get(end)).toEqual(before);
  }
  await reject(end, {
    addTagIds: [crypto.randomUUID()],
    addDependencyIds: [valid.id],
  });
  expect(await get(end)).toEqual(before);
  expect((await get(valid)).blocks).toEqual([]);
  expect(publish).not.toHaveBeenCalled();
});
