import { afterEach, expect, it } from "@effect/vitest";
import { Dialog } from "@orumai/ui";
import { Effect } from "effect";
import { vi } from "vitest";
import { itemDependencyApi } from "./item-relations-contract.ts";
import { dependencyEdge } from "./item-relationships.ts";
import { refreshItems } from "./item-replica.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import { searchLimit } from "./search-contract.ts";
import {
  pickerId,
  primaryPrerequisite,
  choices,
  init,
  linkedTasks,
  Message,
  type Model,
  removeButtonId,
  toDialog,
  update,
} from "./task-dependencies.ts";
import type { Task } from "./tasks-contract.ts";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  return { Dialog };
});
vi.mock("./item-replica.ts", () => ({ refreshItems: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const task = (
  title: string,
  updatedAt = 2,
  status: Task["status"] = "not-started",
): Task => ({
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title,
  status,
  updatedAt,
  description: "",
  assignee: "owner",
  author: "owner",
  priority: null,
  dueOn: null,
  tagIds: [],
  createdAt: 1,
  latestRun: null,
});
const current = task("Write specification");
const { id } = current;
const next = task("Design mockups");
const initial = () => init("owner", id);
const open = (model = initial()) => update(model, Message.Open({ id })).model;
const pick = ({ id }: Model, other: Task = next) =>
  Message.Picked({ id, otherId: other.id });
const change = ({ id }: Model, query: string) =>
  Message.ChangedQuery({ id, query });
const complete = async (pending: ReturnType<typeof update>) =>
  update(pending.model, await Effect.runPromise(pending.commands![0]!.effect));

it("excludes self, direct links and transitive cycles before limiting prerequisite choices", () => {
  const direct = task("Already linked");
  const excluded = Array.from({ length: searchLimit + 1 }, (_, i) =>
    task(`Step ${i}`),
  );
  const chain = excluded.map((row, i) =>
    dependencyEdge(excluded[i - 1]?.id ?? id, row.id, "blocks"),
  );
  const allowed = task("Later work", 1);
  const edges = [
    ...chain,
    dependencyEdge(id, direct.id, "dependsOn"),
    dependencyEdge(direct.id, allowed.id, "dependsOn"),
  ];
  const tasks = [current, ...excluded, direct, next, allowed];
  expect(choices(tasks, edges, id, "")).toEqual([next, allowed]);
  expect(choices(tasks, edges, id, "WORK later")).toEqual([allowed]);
  expect(linkedTasks(tasks, edges, id)).toEqual([direct]);
});

it("keeps canceled and completed tasks visible with their latest status and title", () => {
  const done = task("Released", 1, "completed");
  const canceled = task("Abandoned", 3, "canceled");
  const edges = [done, canceled].map((other) =>
    dependencyEdge(id, other.id, "dependsOn"),
  );
  expect(linkedTasks([done, canceled], edges, id)).toEqual([canceled, done]);
  const changed = { ...done, title: "Renamed", status: "in-progress" as const };
  expect(linkedTasks([changed], edges, id)).toEqual([changed]);
  expect(linkedTasks([done, canceled], [], id)).toEqual([]);
});

it("writes prerequisites in the correct direction and keeps the picker open after removal", async () => {
  const request = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", request);
  const url = itemDependencyApi(id, next.id);
  const opened = open();
  const pending = update(opened, pick(opened));
  expect(update(pending.model, pick(opened)).model).toBe(pending.model);
  expect(
    update(pending.model, toDialog(Dialog.Message.RequestedClose(), id)).model
      .dialog.isOpen,
  ).toBe(true);
  const saved = await complete(pending);
  expect(saved.model.dialog.isOpen).toBe(false);
  expect(saved.model.write).toBeNull();
  expect(request).toHaveBeenCalledWith(
    url,
    expect.objectContaining({
      method: "PUT",
      headers: { [itemsAccountHeader]: "owner", "x-effect-auth-csrf": "1" },
    }),
  );
  const removed = await complete(
    update(open(saved.model), Message.Remove({ id, otherId: next.id })),
  );
  expect(removed.model.dialog.isOpen).toBe(true);
  expect(request).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ method: "DELETE" }),
  );
  expect(refreshItems).toHaveBeenCalledTimes(2);
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);

  const focus = vi.fn();
  const getElementById = vi.fn(() => ({ focus }));
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frame());
  vi.stubGlobal("document", {
    activeElement: { id: removeButtonId(id, next.id) },
    getElementById,
  });
  await Effect.runPromise(removed.commands![0]!.effect);
  expect(getElementById).toHaveBeenCalledWith(`${pickerId(id)}-input`);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

it("prefers the first unfinished prerequisite and falls back to a completed one", () => {
  const done = task("A complete task", 1, "completed");
  const canceled = task("B canceled task", 1, "canceled");
  expect(primaryPrerequisite([done, canceled, next])).toBe(canceled);
  expect(primaryPrerequisite([done])).toBe(done);
  expect(primaryPrerequisite([])).toBeUndefined();
});

it("opens for read-only tasks and rejects changes", () => {
  const readOnly = open(
    init("owner", id, undefined, { canEdit: false, remote: true }),
  );
  expect(readOnly.dialog.isOpen).toBe(true);
  for (const message of [
    Message.Remove({ id, otherId: next.id }),
    pick(readOnly),
    change(readOnly, "Other"),
    Message.CreatedPrerequisite({ id }),
  ])
    expect(update(readOnly, message).model).toBe(readOnly);
});

it("keeps the picker open after a concurrent cycle, lets the user change the query and retry", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 409 }));
  const opened = open();
  const typed = update(opened, change(opened, "mockups")).model;
  const failed = await complete(update(typed, pick(typed)));
  expect(failed.model.dialog.isOpen).toBe(true);
  expect(failed.model.error).toMatch(/cycle/);
  expect(failed.model.query).toBe("mockups");
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);
  const retry = update(failed.model, change(failed.model, "other")).model;
  expect(retry.error).toBeNull();
  expect(update(retry, pick(retry, task("Other"))).model.write).not.toBeNull();
});

it("recovers from an unlink failure and refreshes when the other task disappeared", async () => {
  const remove = Message.Remove({ id, otherId: next.id });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 404 })),
  );
  const offline = await complete(update(open(), remove));
  expect(offline.model.error).toMatch(/could not remove/i);
  expect(offline.model.write).toBeNull();
  const missing = await complete(update(offline.model, remove));
  expect(missing.model.error).toMatch(/no longer available/);
  expect(missing.model.write).toBeNull();
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);
});

it.each([401, 403])(
  "propagates %i only for a matching request",
  async (status) => {
    vi.stubGlobal("fetch", async () => new Response(null, { status }));
    const opened = open();
    const pending = update(opened, pick(opened));
    const result = await Effect.runPromise(pending.commands![0]!.effect);
    expect(update(pending.model, result).outMessage).toBe("session-expired");
    expect(update(initial(), result).outMessage).toBeUndefined();
    expect(refreshItems).not.toHaveBeenCalled();
  },
);

it("ignores stale picker, dialog and network messages after navigation", () => {
  const opened = open();
  expect(update(opened, pick(opened, current)).model).toBe(opened);
  const pending = update(opened, pick(opened)).model;
  const switched = update(
    init("owner", next.id),
    Message.Open({ id: next.id }),
  ).model;
  for (const stale of [
    pick(opened),
    change(opened, "old query"),
    toDialog(Dialog.Message.RequestedClose(), id),
    Message.Saved({ request: pending.write!.request, error: "Old error" }),
    Message.Remove({ id, otherId: next.id }),
  ])
    expect(update(switched, stale).model).toBe(switched);
});
