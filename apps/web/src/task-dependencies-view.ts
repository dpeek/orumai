import {
  alert,
  button,
  circleXIconPaths,
  collection,
  commandMenu,
  detailSection,
  Dialog,
  outlineIcon,
  plusIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import type { ItemEdge } from "./item-relations-contract.ts";
import { relationships } from "./item-relationships.ts";
import { searchQueryLimit } from "./search-contract.ts";
import {
  addButtonId,
  choices,
  linkedTasks,
  Message,
  type Model,
  removeButtonId,
  type Side,
  toDialog,
} from "./task-dependencies.ts";
import { statusOptions } from "./task-properties-view.ts";
import { blockedTaskIds } from "./tasks-filters.ts";
import { type Task, taskPath } from "./tasks-contract.ts";

type Inputs = {
  href?: (id: string) => string;
  tasks: readonly Task[];
  edges: readonly ItemEdge[] | null;
  failed: boolean;
};

const labels = {
  dependsOn: {
    title: relationships.dependency.forward,
    add: "Add dependency",
    list: "Tasks this task can depend on",
  },
  blocks: {
    title: relationships.dependency.reverse,
    add: "Add blocked task",
    list: "Tasks this task can block",
  },
};
const statusFor = (task: Task) =>
  statusOptions.find(({ value }) => value === task.status)!;

const pickerDialog = (
  model: Model,
  { tasks, edges, failed }: Inputs,
  h: HtmlBuilder<Message>,
) => {
  const { id, side, query, dialog, write } = model;
  return Dialog.view(
    {
      model: dialog,
      title: labels[side].add,
      pending: write !== null,
      padded: false,
      showHeader: false,
      content: () =>
        h.div(
          [],
          [
            commandMenu(
              {
                id: `dependency-picker-${id}`,
                query,
                searchLabel: "Search tasks",
                listLabel: labels[side].list,
                maxLength: searchQueryLimit,
                readOnly: write !== null,
                emptyMessage: write
                  ? "Adding dependency…"
                  : !edges
                    ? failed
                      ? "Dependencies are unavailable."
                      : "Loading dependencies…"
                    : query.trim()
                      ? "No matching tasks."
                      : "No eligible tasks.",
                items:
                  !edges || write
                    ? []
                    : choices(tasks, edges, id, side, query).map((task) => {
                        const status = statusFor(task);
                        return {
                          value: task.id,
                          label: task.title,
                          detail: status.label,
                          iconPaths: status.iconPaths,
                        };
                      }),
                onQuery: (query) => Message.ChangedQuery({ id, side, query }),
                onPick: (otherId) => Message.Picked({ id, side, otherId }),
              },
              h,
            ),
            alert(
              {
                message: model.error,
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
          ],
        ),
      toParentMessage: (message) => toDialog(message, id),
    },
    h,
  );
};

const section = (
  model: Model,
  { tasks, edges, href }: Inputs,
  side: Side,
  h: HtmlBuilder<Message>,
) => {
  const { id, write } = model;
  const rows = edges ? linkedTasks(tasks, edges, id, side) : [];
  const prerequisites = side === "dependsOn";
  const blocked =
    prerequisites && edges && rows.some((row) => row.status === "completed")
      ? blockedTaskIds(tasks, edges)
      : null;
  return detailSection(
    {
      title: labels[side].title,
      count: edges ? rows.length : undefined,
      actions: [
        ...(prerequisites
          ? [
              button(
                {
                  variant: "ghost",
                  size: "sm",
                  onClick: Message.CreatedPrerequisite({ id }),
                  children: [plusIcon(h, "16"), "New prerequisite"],
                },
                h,
              ),
            ]
          : []),
        button(
          {
            variant: "ghost",
            size: "sm",
            attributes: [h.Id(addButtonId(id, side))],
            disabled: !edges || !!write,
            focusableWhenDisabled: true,
            dialogId: model.dialog.id,
            onClick: Message.Add({ id, side }),
            children: [plusIcon(h, "16"), labels[side].add],
          },
          h,
        ),
      ],
      content: [
        collection(
          {
            layout: "list",
            rows,
            key: (task) => task.id,
            row: (task) => {
              const status = statusFor(task);
              const detail =
                prerequisites && task.status === "canceled"
                  ? " · Dependency still applies"
                  : task.status === "completed" && blocked?.has(task.id)
                    ? " · Has unfinished prerequisites"
                    : "";
              return {
                href: href ? href(task.id) : taskPath(task.id),
                title: task.title,
                media: outlineIcon(h, status.iconPaths),
                description: h.span([], [status.label + detail]),
              };
            },
            action: (task) =>
              button(
                {
                  variant: "ghost",
                  size: "icon-sm",
                  ariaLabel:
                    side === "dependsOn"
                      ? `Remove dependency on ${task.title}`
                      : `Stop blocking ${task.title}`,
                  attributes: [
                    h.Title("Remove dependency"),
                    h.Id(removeButtonId(id, side, task.id)),
                  ],
                  disabled: !!write,
                  focusableWhenDisabled: true,
                  onClick: Message.Remove({ id, side, otherId: task.id }),
                  children: [outlineIcon(h, circleXIconPaths)],
                },
                h,
              ),
          },
          h,
        ),
      ],
    },
    h,
  );
};

export const view = Submodel.defineView<Model, Message, Inputs>(
  (model, inputs, h) =>
    h.div(
      [h.Class("related-items task-dependencies")],
      [
        section(model, inputs, "dependsOn", h),
        section(model, inputs, "blocks", h),
        !inputs.edges && !inputs.failed
          ? h.p([h.Role("status")], ["Loading dependencies…"])
          : h.empty,
        visuallyHiddenStatus(
          model.write && !model.write.adding ? "Removing dependency…" : null,
          h,
        ),
        alert(
          {
            message: model.dialog.isOpen ? null : model.error,
            severity: "error",
            announcement: "alert",
          },
          h,
        ),
        alert(
          {
            message: inputs.failed ? "Could not refresh dependencies." : null,
            severity: "error",
            announcement: "status",
            action: inputs.failed
              ? button(
                  {
                    variant: "outline",
                    size: "sm",
                    onClick: Message.Retry(),
                    children: ["Try again"],
                  },
                  h,
                )
              : undefined,
          },
          h,
        ),
        pickerDialog(model, inputs, h),
      ],
    ),
);
