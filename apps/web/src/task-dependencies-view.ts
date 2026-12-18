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
  taskIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import type { ItemEdge } from "./item-relations-contract.ts";
import { searchQueryLimit } from "./search-contract.ts";
import {
  choices,
  linkedTasks,
  Message,
  type Model,
  pickerId,
  type Prerequisite,
  primaryPrerequisite,
  removeButtonId,
  toDialog,
  triggerId,
} from "./task-dependencies.ts";
import { statusOptions } from "./task-properties-view.ts";
import { blockedTaskIds } from "./item-relationships.ts";
import { type Task, taskPath } from "./tasks-contract.ts";

export type Inputs = {
  href?: (id: string) => string;
} & (
  | {
      tasks: readonly Task[];
      edges: readonly ItemEdge[] | null;
      failed: boolean;
    }
  | { rows: readonly Prerequisite[]; pending: boolean }
);

const statusFor = (status: Prerequisite["status"]) =>
  statusOptions.find(({ value }) => value === status);

const prerequisites = (id: string, inputs: Inputs): readonly Prerequisite[] => {
  if ("rows" in inputs) return inputs.rows;
  const { edges, tasks } = inputs;
  if (!edges) return [];
  const rows = linkedTasks(tasks, edges, id);
  const blocked = rows.some(({ status }) => status === "completed")
    ? blockedTaskIds(tasks, edges)
    : null;
  return rows.map((row) => ({
    ...row,
    blocked: blocked?.has(row.id) === true,
  }));
};

const currentTasks = (
  model: Model,
  rows: readonly Prerequisite[],
  href: (id: string) => string,
  pending: boolean,
  h: HtmlBuilder<Message>,
) =>
  detailSection(
    {
      title: "Prerequisites",
      count: rows.length,
      content: [
        rows.length
          ? collection(
              {
                layout: "list",
                rows,
                key: (task) => task.id,
                row: (task) => {
                  const status = statusFor(task.status);
                  const explanation =
                    task.status === "canceled"
                      ? " · Dependency still applies"
                      : task.status === "completed" && task.blocked
                        ? " · Has unfinished prerequisites"
                        : "";
                  return {
                    href: href(task.id),
                    title: task.title,
                    media: outlineIcon(h, status?.iconPaths ?? taskIconPaths),
                    description: status
                      ? h.span([], [status.label + explanation])
                      : undefined,
                  };
                },
                action: model.canEdit
                  ? (task) =>
                      button(
                        {
                          variant: "ghost",
                          size: "icon-sm",
                          ariaLabel: `Remove dependency on ${task.title}`,
                          attributes: [
                            h.Title("Remove dependency"),
                            h.Id(removeButtonId(model.id, task.id)),
                          ],
                          disabled: pending,
                          focusableWhenDisabled: true,
                          onClick: Message.Remove({
                            id: model.id,
                            otherId: task.id,
                          }),
                          children: [outlineIcon(h, circleXIconPaths)],
                        },
                        h,
                      )
                  : undefined,
              },
              h,
            )
          : h.p([], ["No prerequisites."]),
      ],
    },
    h,
  );

export const view = Submodel.defineView<Model, Message, Inputs>(
  (model, inputs, h) => {
    const { id, query, write, canEdit } = model;
    const rows = prerequisites(id, inputs);
    const primary = primaryPrerequisite(rows);
    const status = statusFor(primary?.status);
    const remaining = rows.length - 1;
    const unavailable = "edges" in inputs && !inputs.edges;
    const failed = "failed" in inputs && inputs.failed;
    const pending = Boolean(write) || ("pending" in inputs && inputs.pending);
    const remoteFailed = model.remote && !model.choiceRequest && !model.matches;
    const label = primary
      ? `Depends on: ${status ? `${status.label}, ` : ""}${primary.title}${remaining ? ` and ${remaining} more` : ""}`
      : "Depends on";
    return h.div(
      [h.Class("task-dependency-field")],
      [
        button(
          {
            variant: "quiet",
            size: "sm",
            attributes: [
              h.Id(triggerId(id)),
              h.Title(label),
              h.AriaExpanded(model.dialog.isOpen),
              h.DataAttribute("task-dependency-trigger", ""),
            ],
            ariaLabel: label,
            dialogId: model.dialog.id,
            onClick: Message.Open({ id }),
            children: primary
              ? [
                  h.span(status ? [h.Class(status.iconClassName)] : [], [
                    outlineIcon(h, status?.iconPaths ?? taskIconPaths),
                  ]),
                  h.span([h.Class("task-property-label")], [primary.title]),
                  remaining ? h.span([], [`+${remaining}`]) : h.empty,
                ]
              : [canEdit ? plusIcon(h, "16") : h.empty, "Depends on"],
          },
          h,
        ),
        Dialog.view(
          {
            model: model.dialog,
            title: "Depends on",
            triggerId: triggerId(id),
            pending: write !== null,
            content: () =>
              h.div(
                [h.Class("task-dependency-picker")],
                [
                  canEdit
                    ? commandMenu(
                        {
                          id: pickerId(id),
                          query,
                          searchLabel: "Search tasks",
                          listLabel: "Tasks this task can depend on",
                          maxLength: searchQueryLimit,
                          readOnly: pending,
                          emptyMessage: write
                            ? write.adding
                              ? "Adding dependency…"
                              : "Removing dependency…"
                            : failed && unavailable
                              ? "Dependencies are unavailable."
                              : unavailable || model.choiceRequest
                                ? "Loading dependencies…"
                                : remoteFailed
                                  ? ""
                                  : query.trim()
                                    ? "No matching tasks."
                                    : "No eligible tasks.",
                          items: (pending
                            ? []
                            : "rows" in inputs
                              ? (model.matches ?? []).filter(
                                  (match) =>
                                    !rows.some(({ id }) => match.id === id),
                                )
                              : inputs.edges
                                ? choices(inputs.tasks, inputs.edges, id, query)
                                : []
                          ).map((task) => {
                            const status = statusFor(task.status)!;
                            return {
                              value: task.id,
                              label: task.title,
                              detail: status.label,
                              iconPaths: status.iconPaths,
                            };
                          }),
                          onQuery: (query) =>
                            Message.ChangedQuery({ id, query }),
                          onPick: (otherId) => Message.Picked({ id, otherId }),
                        },
                        h,
                      )
                    : h.empty,
                  !unavailable
                    ? currentTasks(
                        model,
                        rows,
                        inputs.href ?? taskPath,
                        pending,
                        h,
                      )
                    : h.empty,
                  canEdit
                    ? button(
                        {
                          variant: "ghost",
                          size: "sm",
                          disabled: pending,
                          onClick: Message.CreatedPrerequisite({ id }),
                          children: [plusIcon(h, "16"), "New prerequisite"],
                        },
                        h,
                      )
                    : h.empty,
                  visuallyHiddenStatus(
                    write
                      ? write.adding
                        ? "Adding dependency…"
                        : "Removing dependency…"
                      : null,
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
                  alert(
                    {
                      message: failed
                        ? "Could not refresh dependencies."
                        : remoteFailed && canEdit
                          ? "Could not search tasks."
                          : null,
                      severity: "error",
                      announcement: "status",
                      action:
                        failed || (remoteFailed && canEdit)
                          ? button(
                              {
                                variant: "outline",
                                size: "sm",
                                onClick: failed
                                  ? Message.Retry()
                                  : Message.RetryChoices({ id }),
                                children: ["Try again"],
                              },
                              h,
                            )
                          : undefined,
                    },
                    h,
                  ),
                ],
              ),
            toParentMessage: (message) => toDialog(message, id),
          },
          h,
        ),
      ],
    );
  },
);
