import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import {
  defaultTaskSort,
  revisionedTaskViewsApi,
  taskViewsApi,
  type TaskView,
  type TaskViewWrite,
} from "../task-views-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import type { SavedView } from "../saved-views-contract.ts";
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

it("checks current task edits against the revision they opened and keeps receipt-based undo", async () => {
  using sqlite = new Database(":memory:");
  const { call, cookies, signIn, request, env } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const id = crypto.randomUUID();
  const access = (body?: object) =>
    request(revisionedTaskViewsApi, {
      method: body ? "POST" : "GET",
      headers: {
        cookie,
        origin: env.APP_ORIGIN,
        [itemsAccountHeader]: "owner",
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  expect(
    (await call(taskViewsApi, { _tag: "Create", id }, cookie)).status,
  ).toBe(200);
  const [tabA]: SavedView[] = await (await access()).json();
  const [tabB]: SavedView[] = await (await access()).json();
  const save = { _tag: "Save", id, sort: "priority", filters: emptyFilters };
  expect((await access(save)).status).toBe(400);
  const renamed: SavedView = await (
    await access({
      _tag: "Rename",
      id,
      name: "Renamed",
      revision: tabA!.revision,
    })
  ).json();
  expect(renamed.definition).toEqual(tabA!.definition);
  expect(renamed.revision).not.toBe(tabA!.revision);
  const receipt = crypto.randomUUID();
  const hide = { _tag: "Delete", id, receipt, revision: tabB!.revision };
  expect((await access({ ...save, revision: tabB!.revision })).status).toBe(
    409,
  );
  expect((await access(hide)).status).toBe(409);
  const saved: SavedView = await (
    await access({ ...save, revision: renamed.revision })
  ).json();
  expect(saved).toMatchObject({
    name: renamed.name,
    definition: { sort: "priority" },
  });
  expect((await access({ ...hide, revision: saved.revision })).status).toBe(
    200,
  );
  expect(await (await access()).json()).toEqual([]);
  expect((await access({ ...save, revision: saved.revision })).status).toBe(
    409,
  );
  expect(
    (await access({ _tag: "Restore", id, receipt: crypto.randomUUID() }))
      .status,
  ).toBe(404);
  const restored: SavedView = await (
    await access({ _tag: "Restore", id, receipt })
  ).json();
  expect(restored).toMatchObject({
    id,
    createdAt: tabA!.createdAt,
    name: renamed.name,
    definition: saved.definition,
  });
  expect(restored.revision).not.toBe(saved.revision);
  expect(await (await access()).json()).toEqual([restored]);
});
