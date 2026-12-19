import { circleDashedIconPaths, userCheckIconPaths } from "@orumai/ui";
import { itemIcons } from "./item-detail.ts";
import type { Tag } from "./items-contract.ts";
import {
  taskAssigneeLabel,
  priorityOptions,
  statusOptions,
} from "./task-properties-view.ts";
import type { Task } from "./tasks-contract.ts";

export const rowPropertyFields = [
  "status",
  "priority",
  "assignee",
  "tagIds",
] as const;
export type SharedRowField = (typeof rowPropertyFields)[number];

export const readOnlyValue = (
  task: Pick<Task, SharedRowField>,
  field: SharedRowField,
  tags: readonly Tag[],
): {
  label: string;
  title?: string;
  iconPaths: readonly string[];
  iconClassName?: string;
} => {
  switch (field) {
    case "status":
      return statusOptions.find(({ value }) => value === task.status)!;
    case "priority":
      return priorityOptions.find(
        ({ value }) => value === (task.priority ?? ""),
      )!;
    case "assignee":
      return {
        label: taskAssigneeLabel(task.assignee, true),
        iconPaths: task.assignee ? userCheckIconPaths : circleDashedIconPaths,
      };
    case "tagIds": {
      const names = tags
        .filter(({ id }) => task.tagIds.includes(id))
        .map(({ name }) => name);
      return {
        label:
          names.length > 1 ? `${names.length} tags` : (names[0] ?? "No tags"),
        title: names.join(", ") || "No tags",
        iconPaths: itemIcons.tag,
      };
    }
  }
};
