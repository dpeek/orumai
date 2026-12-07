import { expect, it } from "@effect/vitest";
import {
  taskListPath,
  taskPath,
  taskProjectPath,
  taskRouteFor,
  tasksPath,
  taskViewPath,
} from "./tasks-contract.ts";

const id = "00000000-0000-4000-8000-000000000000";

it("routes named task lists and preserves task permalinks", () => {
  expect(tasksPath).toBe("/app/tasks");
  for (const [list, path] of [
    ["mine", "/app/tasks"],
    ["all", "/app/tasks/all"],
  ] as const) {
    expect(taskListPath(list)).toBe(path);
    expect(taskRouteFor(path)).toEqual({ id: null, list });
    expect(taskRouteFor(`${path}/`)).toEqual({ id: null, list });
  }
  const detail = taskPath(id);
  expect(detail).toBe(`/app/tasks/${id}`);
  expect(taskRouteFor(detail)).toEqual({ id, list: null });
  expect(taskRouteFor(`${detail}/`)).toEqual({ id, list: null });
  expect(taskRouteFor(`${tasksPath}/invalid`)).toBeNull();
  expect(taskRouteFor(`${detail}/invalid`)).toBeNull();
  expect(taskRouteFor("/app/tasks-other")).toBeNull();
  expect(taskRouteFor("/tasks")).toBeNull();
  expect(taskRouteFor(`/tasks/${id}`)).toBeNull();
});

it("opens bookmarks for retired task lists in All tasks", () => {
  for (const list of ["in-review", "complete"]) {
    expect(taskRouteFor(`${tasksPath}/${list}`)).toEqual({
      id: null,
      list: "all",
    });
  }
});

it("routes saved views and task details within a saved view", () => {
  const viewId = "00000000-0000-4000-8000-000000000001";
  const view = taskViewPath(viewId);
  expect(view).toBe(`/app/tasks/views/${viewId}`);
  expect(taskRouteFor(view)).toEqual({ id: null, list: null, viewId });
  expect(taskRouteFor(taskViewPath(viewId, id))).toEqual({
    id,
    list: null,
    viewId,
  });
  expect(taskRouteFor(`${view}/invalid`)).toBeNull();
  expect(taskRouteFor(`${view}/${id}/extra`)).toBeNull();
});

it("reopens a project or task detail using stable IDs", () => {
  const projectId = "00000000-0000-4000-8000-000000000001";
  const project = taskProjectPath(projectId);
  expect(project).toBe(`/app/tasks/projects/${projectId}`);
  expect(taskRouteFor(`${project}/`)).toEqual({
    id: null,
    list: null,
    projectId,
  });
  expect(taskRouteFor(taskProjectPath(projectId, id))).toEqual({
    id,
    list: null,
    projectId,
  });
  expect(taskRouteFor(`${project}/invalid`)).toBeNull();
  expect(taskRouteFor(`${project}/${id}/extra`)).toBeNull();
});
