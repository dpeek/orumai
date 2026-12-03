import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  defaultTaskSort,
  taskViewsApi,
  type TaskView,
  type TaskViewWrite,
} from "../task-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { listTaskViews, writeTaskView } from "./task-views-store.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

it("persists task views per account and restores only the matching deletion", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn, env } = await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const id = crypto.randomUUID();
  const list = () => call(taskViewsApi, undefined, session);
  const write = (input: TaskViewWrite) => call(taskViewsApi, input, session);

  expect((await call(taskViewsApi)).status).toBe(401);
  expect((await call(taskViewsApi, { _tag: "Create", id })).status).toBe(401);
  expect(
    (
      await call(
        taskViewsApi,
        { _tag: "Create", id },
        session,
        "https://other.example",
      )
    ).status,
  ).toBe(403);
  expect(await (await list()).json()).toEqual([]);
  const created = await write({ _tag: "Create", id });
  expect(created.status).toBe(200);
  const view: TaskView = await created.json();
  expect(view).toMatchObject({
    id,
    name: "Untitled View",
    filters: emptyFilters,
    sort: defaultTaskSort,
  });
  expect(await listTaskViews(env.DB, "another-account")).toEqual([]);
  expect(
    await writeTaskView(
      env.DB,
      "another-account",
      { _tag: "Rename", id, name: "Other" },
      0,
    ),
  ).toBeNull();

  const options = {
    filters: { ...emptyFilters, statuses: ["completed"], priorities: [null] },
    sort: "due",
  } as const;
  expect((await write({ _tag: "Save", id, ...options })).status).toBe(200);
  expect((await write({ _tag: "Rename", id, name: "   " })).status).toBe(400);
  expect(
    (await write({ _tag: "Rename", id, name: "Completed by due date" })).status,
  ).toBe(200);
  const renamed = { ...view, ...options, name: "Completed by due date" };
  expect(await (await list()).json()).toEqual([renamed]);

  const receipt = crypto.randomUUID();
  expect((await write({ _tag: "Delete", id, receipt })).status).toBe(200);
  expect(await (await list()).json()).toEqual([]);
  expect((await write({ _tag: "Save", id, ...options })).status).toBe(404);
  expect((await write({ _tag: "Restore", id, receipt })).status).toBe(200);
  expect(await (await list()).json()).toEqual([renamed]);

  const newReceipt = crypto.randomUUID();
  expect(
    (await write({ _tag: "Delete", id, receipt: newReceipt })).status,
  ).toBe(200);
  expect((await write({ _tag: "Restore", id, receipt })).status).toBe(404);
  expect(await (await list()).json()).toEqual([]);
  expect(
    (await write({ _tag: "Restore", id, receipt: newReceipt })).status,
  ).toBe(200);
  expect(await (await list()).json()).toEqual([renamed]);
});
