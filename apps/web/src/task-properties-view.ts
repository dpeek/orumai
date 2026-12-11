import { Temporal } from "@js-temporal/polyfill";
import {
  calendarIconPaths,
  calendarPicker,
  circleCheckIconPaths,
  circleDashedIconPaths,
  circleDotDashedIconPaths,
  circleXIconPaths,
  clockIconPaths,
  DropdownMenu,
  filesIconPaths,
  flameIconPaths,
  MultiCombobox,
  outlineIcon,
  Popover,
  signalHighIconPaths,
  signalLowIconPaths,
  signalMediumIconPaths,
  userCheckIconPaths,
} from "@orumai/ui";
import type { Html, HtmlBuilder } from "foldkit/html";
import type { Tag } from "./items-contract.ts";
import { tagProperty } from "./tag-picker-view.ts";
import { profileInitials } from "./people.ts";
import { selfProfilePhotoPath, type SelfProfile } from "./people-contract.ts";
import {
  calendarChoice,
  clearChoice,
  dueChoices,
  type DropdownTarget,
  pickerId,
  type PickerTarget,
  propertyLabels,
} from "./task-properties.ts";
import { type Task, taskPriorities, taskStatuses } from "./tasks-contract.ts";
import { creationFieldsLocked, Message, type Model } from "./tasks.ts";

export type ViewInputs = { owner: SelfProfile | null; ownerEmail: string };
export type TaskRowValue = { label: string; icon: readonly string[] };

const statusDisplay = {
  "not-started": { label: "Not started", icon: circleDotDashedIconPaths },
  "in-progress": { label: "In progress", icon: clockIconPaths },
  "in-review": { label: "In review", icon: userCheckIconPaths },
  completed: { label: "Complete", icon: circleCheckIconPaths },
  canceled: { label: "Cancelled", icon: circleXIconPaths },
} satisfies Record<Task["status"], TaskRowValue>;
const priorityDisplay = {
  "": { label: "No priority", icon: circleDashedIconPaths },
  low: { label: "Low", icon: signalLowIconPaths },
  medium: { label: "Medium", icon: signalMediumIconPaths },
  high: { label: "High", icon: signalHighIconPaths },
  urgent: { label: "Urgent", icon: flameIconPaths },
} satisfies Record<NonNullable<Task["priority"]> | "", TaskRowValue>;
const assigneeLabels = { owner: "Me", oru: "Oru", "": "Unassigned" };

export const statusOptions = taskStatuses.map((value) => ({
  value,
  label: statusDisplay[value].label,
  iconPaths: statusDisplay[value].icon,
  iconClassName: `task-property-icon task-status-${value}`,
}));
export const priorityOptions = (["", ...taskPriorities] as const).map(
  (value) => ({
    value,
    label: priorityDisplay[value].label,
    iconPaths: priorityDisplay[value].icon,
    iconClassName:
      value === "urgent"
        ? "task-property-icon task-priority-urgent"
        : "task-property-icon",
  }),
);
export const assigneeOptions = (["owner", "oru", ""] as const).map((value) => ({
  value,
  label: assigneeLabels[value],
}));

type PropertyOption = Pick<
  DropdownMenu.Item<string>,
  "label" | "iconPaths" | "iconClassName" | "avatar"
> & { value: string };

const dropdownOptions = (
  field: DropdownTarget["field"],
  projects: Model["projects"]["projects"],
  { owner, ownerEmail }: ViewInputs,
): readonly PropertyOption[] => {
  switch (field) {
    case "status":
      return statusOptions;
    case "priority":
      return priorityOptions;
    case "assignee":
      return assigneeOptions.map((option) => ({
        ...option,
        avatar:
          option.value === "owner"
            ? {
                fallback: profileInitials(owner?.name ?? "", ownerEmail),
                src: owner?.photo ? selfProfilePhotoPath(owner.photo) : null,
                className: "task-assignee-avatar",
              }
            : {
                fallback: "",
                src: null,
                className:
                  option.value === "oru"
                    ? "task-assignee-avatar task-assignee-oru"
                    : "task-assignee-avatar task-assignee-unassigned",
              },
      }));
    case "projectId":
      return [
        { value: "", label: "No project" },
        ...(projects ?? []).map(({ id, name }) => ({ value: id, label: name })),
      ];
  }
};

const dropdownPlurals = {
  status: "statuses",
  priority: "priorities",
  assignee: "assignees",
  projectId: "projects",
} satisfies Record<DropdownTarget["field"], string>;

const chevron = ["m7 10 5 5 5-5"];

export const taskDueDateLabel = (date: string) => {
  const day = Temporal.PlainDate.from(date);
  const year =
    day.year === Temporal.Now.plainDateISO().year ? undefined : "numeric";
  return day.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year,
  });
};

export const taskProperty = (
  model: Model,
  task: Pick<Task, "id" | PickerTarget["field"]>,
  field: PickerTarget["field"],
  surface: PickerTarget["surface"],
  tags: readonly Tag[],
  inputs: ViewInputs,
  h: HtmlBuilder<Message>,
) => {
  const id = pickerId({ id: task.id, field, surface });
  if (field !== "tagIds" && field !== "dueOn") {
    const value = task[field] ?? "";
    const choices = dropdownOptions(field, model.projects.projects, inputs);
    const selected =
      choices.find((choice) => choice.value === value) ?? choices[0]!;
    const label = propertyLabels[field];
    const plural = dropdownPlurals[field];
    const triggerLabel = `${label}: ${selected.label}`;
    return DropdownMenu.actionMenu(
      {
        id,
        label,
        searchLabel: `Search ${plural}`,
        emptyMessage: `No matching ${plural}.`,
        disabled:
          (surface === "creation" && creationFieldsLocked(model)) ||
          (field === "projectId" && model.projects.projects === null),
        options: { modal: false, autoHighlight: true },
        triggers: [
          {
            label: triggerLabel,
            title: triggerLabel,
            text: selected.label,
            textClassName: "task-property-label",
            avatar: selected.avatar,
            iconPaths:
              field === "projectId" ? filesIconPaths : selected.iconPaths,
            iconClassName: selected.iconClassName,
            chevron: surface !== "row",
            variant: surface === "row" ? "quiet" : "ghost",
            className: `task-property-trigger task-property-${field}`,
          },
        ],
        groups: [{ id: field, radio: true }],
        items: choices.map(({ value: action, ...option }) => ({
          ...option,
          action,
          group: field,
          selection: "radio",
          checked: action === value,
          closeOnClick: true,
        })),
        onPick: (value) =>
          Message.PickedPropertyOption({
            target: { id: task.id, field, surface },
            value,
          }),
      },
      h,
    );
  }
  const target = { id: task.id, field, surface };
  const picker =
    model.picker && pickerId(model.picker) === id ? model.picker : null;
  if (field === "tagIds")
    return tagProperty(
      {
        id,
        picker,
        tags,
        tagIds: task.tagIds,
        item: "task",
        row: surface === "row",
        disabled:
          surface === "creation" &&
          (creationFieldsLocked(model) || !model.index),
        creatingDisabled: model.request !== null,
        error: model.tagPickerError,
        toPopoverMessage: (message) =>
          Message.GotPropertyPopover({ target, message }),
        toSearchMessage: (message) =>
          Message.GotPropertySearch({ target, message }),
      },
      h,
    );
  const open = picker?.popover.isOpen ?? false;
  const label = propertyLabels.dueOn;
  const displayed = task.dueOn ? taskDueDateLabel(task.dueOn) : "Set due date";
  const trigger = h.span(
    [h.Class("task-row-value"), h.DataAttribute("due-on", task.dueOn ?? "")],
    [
      outlineIcon(h, calendarIconPaths),
      h.span([h.Class("task-property-label")], [displayed]),
    ],
  );
  const dates = picker && open ? dueChoices(picker.today) : [];
  const selectedValues = [
    dates.find(({ date }) => date === task.dueOn)?.id ?? "",
  ];
  const options: Array<{ id: string; name: string; content?: Html }> =
    dates.map(({ id, name, date }) => ({
      id,
      name,
      content: h.span(
        [h.Class("task-date-choice")],
        [h.span([], [name]), h.span([], [taskDueDateLabel(date)])],
      ),
    }));
  options.push({ id: calendarChoice, name: "Pick from calendar…" });
  if (task.dueOn) options.push({ id: clearChoice, name: "Clear date" });
  const content =
    !picker || !open
      ? h.empty
      : picker.calendarOpen
        ? calendarPicker(
            {
              id: `${id}-calendar`,
              selectedDate: task.dueOn,
              today: picker.today,
              visibleWeekStart: null,
              onPick: (date) => Message.PickedPropertyDate({ target, date }),
              ...(picker.calendarFocusing
                ? {
                    onInitialFocus: () =>
                      Message.FocusedPropertyCalendar({ target }),
                  }
                : {}),
            },
            h,
          )
        : h.div(
            [],
            [
              MultiCombobox.view(
                {
                  model: picker.search,
                  items: options,
                  selectedValues,
                  single: true,
                  searchable: false,
                  label,
                  placeholder: "",
                  emptyMessage: "No matching options.",
                  toParentMessage: (message) =>
                    Message.GotPropertySearch({ target, message }),
                },
                h,
              ),
            ],
          );
  return Popover.view(
    {
      model: picker?.popover ?? Popover.init({ id }),
      label,
      triggerLabel: `${label}: ${displayed}`,
      disabled: surface === "creation" && creationFieldsLocked(model),
      triggerButton: {
        variant: surface === "row" ? "quiet" : "ghost",
        size: "sm",
      },
      triggerClassName: `task-property-trigger task-property-${field}`,
      triggerAttributes: [h.Title(`${label}: ${displayed}`)],
      trigger: h.span(
        [h.Class("task-property-content")],
        [
          trigger,
          h.span([h.Class("task-property-chevron")], [outlineIcon(h, chevron)]),
        ],
      ),
      placement: "bottom-start",
      portal: true,
      panelClassName: "task-property-panel",
      focusSelector: `#${id}-panel [role="listbox"]`,
      content,
      toParentMessage: (message) =>
        Message.GotPropertyPopover({ target, message }),
    },
    h,
  );
};
