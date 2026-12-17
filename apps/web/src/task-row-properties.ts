import {
  circleDashedIconPaths,
  outlineIcon,
  userCheckIconPaths,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemIcons } from "./item-detail.ts";
import type { Tag } from "./items-contract.ts";
import {
  assigneeOptions,
  priorityOptions,
  statusOptions,
  taskProperty,
  type ViewInputs,
} from "./task-properties-view.ts";
import type { Task } from "./tasks-contract.ts";
import type { Message, Model } from "./tasks.ts";

export type SharedRowField = "status" | "priority" | "assignee" | "tagIds";

const editableProperty = Submodel.defineView<
  Model,
  Message,
  {
    task: Task;
    field: SharedRowField;
    tags: readonly Tag[];
    inputs: ViewInputs;
  }
>((model, { task, field, tags, inputs }, h) =>
  taskProperty(model, task, field, "row", tags, inputs, h),
);

const readOnlyValue = (
  task: Task,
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
        label:
          task.assignee === "owner"
            ? "Workspace owner"
            : assigneeOptions.find(
                ({ value }) => value === (task.assignee ?? ""),
              )!.label,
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

export const sharedRowProperty = <ParentMessage>(
  model: Model,
  task: Task,
  field: SharedRowField,
  tags: readonly Tag[],
  inputs: ViewInputs,
  h: HtmlBuilder<ParentMessage>,
  toParentMessage: (message: Message) => ParentMessage,
): Html => {
  const source = model.source;
  if (source?.writable !== true) {
    const value = readOnlyValue(task, field, tags);
    return h.div(
      [
        h.Class(`task-row-value task-property-${field}`),
        h.Title(value.title ?? value.label),
      ],
      [
        h.span(
          [h.Class(value.iconClassName ?? "task-property-icon")],
          [outlineIcon(h, value.iconPaths)],
        ),
        h.span([h.Class("task-property-label")], [value.label]),
      ],
    );
  }
  return h.submodel({
    slotId: `task-row-${source.workspaceId}-${source.accessRevision}-${task.id}-${field}`,
    model,
    view: editableProperty,
    viewInputs: {
      task,
      field,
      tags,
      inputs: { owner: inputs.owner, ownerEmail: inputs.ownerEmail },
    },
    toParentMessage,
  });
};
