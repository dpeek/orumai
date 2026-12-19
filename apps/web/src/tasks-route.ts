import { workspacePath } from "@orumai/core";
import { Option, Schema } from "effect";
import { Route } from "effect/ui";
import { ItemId } from "./items-contract.ts";

export const tasksPath = `${workspacePath}/tasks`;
export const TaskList = Schema.Literals(["mine", "all"]);
export type TaskList = typeof TaskList.Type;
export const defaultTaskList = "mine";

const NativeTasks = Route.union({
  Mine: Route.make(tasksPath),
  All: Route.make(`${tasksPath}/all`),
  LegacyReview: Route.make(`${tasksPath}/in-review`),
  LegacyComplete: Route.make(`${tasksPath}/complete`),
  Task: Route.make(`${tasksPath}/:id`, { params: { id: ItemId } }),
  SavedView: Route.make(`${tasksPath}/views/:viewId`, {
    params: { viewId: ItemId },
  }),
  SavedViewTask: Route.make(`${tasksPath}/views/:viewId/:id`, {
    params: { viewId: ItemId, id: ItemId },
  }),
  Project: Route.make(`${tasksPath}/projects/:projectId`, {
    params: { projectId: ItemId },
  }),
  ProjectTask: Route.make(`${tasksPath}/projects/:projectId/:id`, {
    params: { projectId: ItemId, id: ItemId },
  }),
});

export const taskListPath = (list: TaskList) =>
  list === "mine" ? NativeTasks.Mine.href() : NativeTasks.All.href();
export const taskPath = (id: string) =>
  NativeTasks.Task.href({ params: { id } });
export const taskViewPath = (viewId: string, id?: string) =>
  id
    ? NativeTasks.SavedViewTask.href({ params: { viewId, id } })
    : NativeTasks.SavedView.href({ params: { viewId } });
export const taskProjectPath = (projectId: string, id?: string) =>
  id
    ? NativeTasks.ProjectTask.href({ params: { projectId, id } })
    : NativeTasks.Project.href({ params: { projectId } });

export const TaskRoute = Schema.Struct({
  id: Schema.NullOr(ItemId),
  list: Schema.NullOr(TaskList),
  viewId: Schema.optionalKey(ItemId),
  projectId: Schema.optionalKey(ItemId),
});

export const taskRouteFor = (
  pathname: string,
): typeof TaskRoute.Type | null => {
  const route = NativeTasks.parse(pathname.replace(/\/$/u, ""));
  if (Option.isNone(route)) return null;
  switch (route.value._tag) {
    case "Mine":
      return { id: null, list: "mine" };
    case "All":
    case "LegacyReview":
    case "LegacyComplete":
      return { id: null, list: "all" };
    default:
      return { id: null, list: null, ...route.value.params };
  }
};
