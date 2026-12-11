import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { isTaskRunInterrupted, type TaskRun } from "./task-run-contract.ts";
import { type Task } from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";

vi.mock("@orumai/ui", async () => {
  const { Combobox, Dialog, Popover } = await import(
    import.meta.resolve("@foldkit/ui", import.meta.resolve("@orumai/ui"))
  );
  const rowMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const menu = {
    ...dropdown,
    create: () => ({ update: dropdown.createUpdate() }),
  };
  return {
    Dialog,
    DropdownMenu: { ...menu, SingleSelect: menu },
    ItemActionMenu: {
      ...rowMenu,
      create: () => ({ update: rowMenu.createUpdate() }),
    },
    MultiCombobox: {
      Model: Combobox.Multi.Model,
      Message: Combobox.Message,
      init: (id: string) => Combobox.Multi.init({ id }),
    },
    Popover,
    Sheet: Dialog,
    Toast: await import("../../../packages/ui/src/toast-state.ts"),
  };
});

beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
afterEach(() => vi.unstubAllGlobals());

const task: Task = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title: "Fixture",
  description: "Confirmed Markdown",
  status: "not-started",
  author: "owner",
  assignee: "owner",
  priority: null,
  dueOn: null,
  tagIds: [],
  createdAt: 1,
  updatedAt: 1,
  latestRun: null,
};
const tag = { id: crypto.randomUUID(), name: "Tag" };
const { Message, update } = Tasks;
const receive = (model: Tasks.Model, version: number, tasks: readonly Task[]) =>
  update(
    model,
    Message.ReplicaChanged({ index: { version, tasks, tags: [tag] } }),
  ).model;
const open = () =>
  receive({ ...Tasks.init("owner"), selectedId: task.id }, 1, [task]);

it("keeps the local task write visible until the replica reaches its version", () => {
  const request = crypto.randomUUID();
  const opened = open();
  const sending = {
    ...opened,
    edits: {
      [task.id]: {
        revision: task.revision,
        flight: { request, patch: { title: "Saved locally" } },
        pending: {},
        text: {},
        error: null,
      },
    },
  };
  const saved = {
    ...task,
    title: "Saved locally",
    revision: crypto.randomUUID(),
  };
  const response = Message.TaskSaved({
    request,
    task: saved,
    conflict: false,
    version: 3,
  });
  const immediate = update(sending, response).model;
  expect(Tasks.selectedTask(immediate)).toEqual(saved);
  expect(immediate.index?.version).toBe(1);

  const other = { ...task, id: crypto.randomUUID() };
  const middle = receive(immediate, 2, [other, task]);
  expect(Tasks.selectedTask(middle)).toEqual(saved);
  expect(middle.index?.tasks).toContainEqual(other);
  const remote = { ...saved, title: "Latest", revision: crypto.randomUUID() };
  const latest = receive(middle, 4, [remote, other]);
  expect(latest.writeVersions.tasks).toEqual({});
  expect(Tasks.selectedTask(latest)).toEqual(remote);
  expect(Tasks.selectedTask(receive(latest, 3, [saved]))).toEqual(remote);
  expect(
    Tasks.selectedTask(update(receive(sending, 4, [remote]), response).model),
  ).toEqual(remote);
  expect(update(Tasks.init("pilot"), response).model.index).toBeNull();
});

it("keeps unsaved text and detects a revision conflict when the draft is flushed", () => {
  const input = { id: task.id, field: "description" as const };
  const draft = update(
    open(),
    Message.EditedText({ ...input, value: "Unsaved **Markdown**" }),
  ).model;
  const remote = {
    ...task,
    description: "Remote change",
    revision: crypto.randomUUID(),
  };
  const changed = receive(draft, 2, [remote]);
  expect(Tasks.selectedTask(changed)).toEqual(remote);
  expect(changed.edits[task.id]?.text.description?.value).toBe(
    "Unsaved **Markdown**",
  );
  const blur = update(changed, Message.BlurredText(input));
  expect(blur.model.edits[task.id]?.error).toBe("conflict");
  expect(Tasks.editedTask(blur.model, remote).description).toBe(
    "Unsaved **Markdown**",
  );
  expect(blur.commands).toHaveLength(0);
});

it("distinguishes a cold failure from an empty confirmed snapshot", () => {
  const unavailable = update(
    Tasks.init("owner"),
    Message.ReplicaUnavailable(),
  ).model;
  expect(unavailable.index).toBeNull();
  expect(unavailable.error?.message).toContain("Could not load tasks");
  const empty = update(
    unavailable,
    Message.ReplicaChanged({ index: { version: 0, tasks: [], tags: [] } }),
  ).model;
  expect(empty.index?.tasks).toEqual([]);
  expect(empty.error).toBeNull();
  expect(update(empty, Message.ReplicaUnavailable()).model).toEqual(empty);
});

it("uses the newest matching lease through snapshots and marks an expired run interrupted", () => {
  const now = Date.now();
  const run: TaskRun = {
    id: crypto.randomUUID(),
    phase: "implementation",
    startedAt: now - 60_000,
    updatedAt: now - 60_000,
    expiresAt: now + 30_000,
    finishedAt: null,
    outcome: null,
    summary: null,
    reason: null,
    deploymentUrl: null,
  };
  const running = { ...task, latestRun: run };
  const newer = { ...run, id: crypto.randomUUID() };
  const finished: TaskRun = {
    ...newer,
    phase: "finished",
    expiresAt: null,
    finishedAt: now,
    outcome: "deployed",
  };
  const renew = (model: Tasks.Model, runId: string, expiresAt: number) =>
    update(
      model,
      Message.RunLeasesRenewed({
        leases: [{ taskId: task.id, runId, expiresAt }],
      }),
    ).model;
  // The reconnect read can complete before the cached collection loads.
  const renewedAt = now + 60_000;
  const warm = renew(Tasks.init("owner"), run.id, renewedAt);
  const resumed = receive(warm, 1, [running]);
  expect(Tasks.nextRunExpiry(resumed)).toBe(renewedAt);
  const delayed = renew(resumed, run.id, now + 45_000);
  expect(Tasks.nextRunExpiry(delayed)).toBe(renewedAt);
  expect(delayed.index?.version).toBe(1);
  const sameRun = receive(delayed, 2, [
    { ...running, latestRun: { ...run, phase: "deployment" } },
  ]);
  const active = Tasks.taskRunActivity(sameRun, sameRun.index!.tasks[0]!)!;
  expect(active).toMatchObject({ phase: "deployment", expiresAt: renewedAt });
  const stillActive = update(
    sameRun,
    Message.RunExpired({ at: renewedAt - 1 }),
  ).model;
  expect(isTaskRunInterrupted(active, stillActive.runActivityTime)).toBe(false);
  const expired = update(
    stillActive,
    Message.RunExpired({ at: renewedAt }),
  ).model;
  expect(isTaskRunInterrupted(active, expired.runActivityTime)).toBe(true);
  expect(Tasks.nextRunExpiry(expired)).toBeNull();

  const superseded = renew(
    receive(sameRun, 3, [{ ...task, latestRun: newer }]),
    run.id,
    now + 90_000,
  );
  expect(
    Tasks.taskRunActivity(superseded, superseded.index!.tasks[0]!),
  ).toEqual(newer);
  const done = renew(
    receive(superseded, 4, [{ ...task, latestRun: finished }]),
    newer.id,
    now + 95_000,
  );
  expect(Tasks.taskRunActivity(done, done.index!.tasks[0]!)).toEqual(finished);
  expect(Tasks.nextRunExpiry(done)).toBeNull();
});
