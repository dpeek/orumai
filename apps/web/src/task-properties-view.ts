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
  Popover,
  signalHighIconPaths,
  signalLowIconPaths,
  signalMediumIconPaths,
  userCheckIconPaths,
} from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import {
  canPickTaskProperties,
  type Draft,
  projectRequired,
  selected as selectedWorkspace,
} from "./creation-draft.ts";
import type { Tag } from "./items-contract.ts";
import { tagCombobox } from "./tag-picker-view.ts";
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
import { workspaceSourceLabel } from "./workspace.ts";

export type ViewInputs = {
  owner: SelfProfile | null;
  ownerEmail: string;
  sharedDestination?: boolean;
};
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

export const taskAssigneeLabel = (
  value: Task["assignee"] | "",
  shared = false,
) =>
  shared && value === "owner" ? "Workspace owner" : assigneeLabels[value ?? ""];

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
  label: taskAssigneeLabel(value),
}));

type PropertyOption = Pick<
  DropdownMenu.Item<string>,
  "label" | "iconPaths" | "iconClassName" | "avatar"
> & { value: string };

export const dropdownOptions = (
  field: DropdownTarget["field"],
  projects: Model["projects"]["projects"],
  { owner, ownerEmail, sharedDestination }: ViewInputs,
): readonly PropertyOption[] => {
  switch (field) {
    case "status":
      return statusOptions;
    case "priority":
      return priorityOptions;
    case "assignee":
      return assigneeOptions.map((option) =>
        sharedDestination && option.value === "owner"
          ? {
              value: option.value,
              label: taskAssigneeLabel(option.value, sharedDestination),
              iconPaths: userCheckIconPaths,
            }
          : {
              ...option,
              avatar:
                option.value === "owner"
                  ? {
                      fallback: profileInitials(owner?.name ?? "", ownerEmail),
                      src: owner?.photo
                        ? selfProfilePhotoPath(owner.photo)
                        : null,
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
            },
      );
    case "projectId":
      return [
        { value: "", label: "No project" },
        ...(projects ?? []).map(({ id, name }) => ({ value: id, label: name })),
      ];
  }
};

export const dropdownPlurals = {
  status: "statuses",
  priority: "priorities",
  assignee: "assignees",
  projectId: "projects",
} satisfies Record<DropdownTarget["field"], string>;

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

const creationProjects = (draft: Draft): readonly PropertyOption[] => {
  const workspaces = draft.workspaces ?? [];
  return [
    { value: "", label: "No project" },
    ...workspaces.flatMap((workspace) =>
      workspace.projects.map(({ id, name }) => ({
        value: `${workspace.id}/${id}`,
        label:
          workspaces.length > 1
            ? `${name} · ${workspaceSourceLabel(workspace, workspaces)}`
            : name,
      })),
    ),
  ];
};

export const taskProperty = (
  model: Model,
  task: Pick<Task, "id" | PickerTarget["field"]>,
  field: PickerTarget["field"],
  surface: PickerTarget["surface"],
  tags: readonly Tag[],
  inputs: ViewInputs,
  h: HtmlBuilder<Message>,
  creationDraft?: Draft | null,
) => {
  const key = pickerId({ id: task.id, field, surface });
  const id =
    surface === "row" && model.source?.initial === false
      ? `${key}-${model.source.workspaceId}`
      : key;
  if (field !== "tagIds" && field !== "dueOn") {
    const scopedProject = field === "projectId" && creationDraft;
    const value = scopedProject
      ? scopedProject.projectId
        ? `${scopedProject.projectWorkspace}/${scopedProject.projectId}`
        : ""
      : (task[field] ?? "");
    const choices = scopedProject
      ? creationProjects(scopedProject)
      : dropdownOptions(
          field,
          model.projects.projects,
          model.source?.initial === false
            ? { ...inputs, sharedDestination: true }
            : inputs,
        );
    const selected =
      choices.find((choice) => choice.value === value) ??
      (scopedProject && value
        ? { value, label: "Unavailable project" }
        : choices[0]!);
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
          (scopedProject
            ? !canPickTaskProperties(scopedProject) ||
              projectRequired(scopedProject)
            : field === "projectId" && model.projects.projects === null),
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
        items: choices
          .filter(
            ({ value }) =>
              field !== "assignee" ||
              (model.source?.initial !== false && !inputs.sharedDestination) ||
              value !== "oru",
          )
          .map(({ value: action, ...option }) => ({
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
    model.picker && pickerId(model.picker) === key ? model.picker : null;
  if (field === "tagIds")
    return tagCombobox(
      {
        id,
        open: picker?.open ?? false,
        query: picker?.query ?? "",
        tags,
        tagIds: creationDraft?.tagIds ?? task.tagIds,
        compact: surface === "row",
        disabled:
          surface === "creation" &&
          (creationFieldsLocked(model) ||
            (creationDraft
              ? !canPickTaskProperties(creationDraft) ||
                !selectedWorkspace(creationDraft)
              : !model.index)),
        allowCreate: !creationDraft,
        creatingDisabled: model.request !== null,
        error: model.tagPickerError,
        triggerClassName: "task-property-trigger task-property-tagIds",
        onOpenChange: (open) => Message.ChangedPropertyPicker({ target, open }),
        onQuery: (query) => Message.QueriedTagPicker({ target, query }),
        onPick: (value) => Message.PickedTagOption({ target, value }),
      },
      h,
    );
  const label = propertyLabels.dueOn;
  const displayed = task.dueOn ? taskDueDateLabel(task.dueOn) : "Set due date";
  const today = picker?.open
    ? picker.today
    : Temporal.Now.plainDateISO().toString();
  const triggerLabel = `${label}: ${displayed}`;
  const anchorId = DropdownMenu.buttonId(id);
  const dates = dueChoices(today);
  const selected = dates.find(({ date }) => date === task.dueOn)?.id;
  return h.div(
    [],
    [
      DropdownMenu.actionMenu(
        {
          id,
          label,
          open: picker?.open === true && !picker.calendarOpen,
          options: { modal: false },
          disabled: surface === "creation" && creationFieldsLocked(model),
          triggers: [
            {
              label: triggerLabel,
              title: triggerLabel,
              text: displayed,
              textClassName: "task-property-label",
              iconPaths: calendarIconPaths,
              chevron: surface !== "row",
              variant: surface === "row" ? "quiet" : "ghost",
              className: "task-property-trigger task-property-dueOn",
            },
          ],
          groups: [{ id: "dates", radio: true }],
          items: [
            ...dates.map(({ id, name, date }) => ({
              action: id,
              label: `${name} · ${taskDueDateLabel(date)}`,
              group: "dates",
              selection: "radio" as const,
              checked: id === selected,
              closeOnClick: true,
            })),
            { action: calendarChoice, label: "Pick from calendar…" },
            ...(task.dueOn
              ? [{ action: clearChoice, label: "Clear date" }]
              : []),
          ],
          onOpenChange: (event) =>
            Message.ChangedPropertyPicker({
              target,
              open: event._tag === "Opened",
            }),
          onPick: (action) =>
            Message.PickedDatePreset({
              target,
              value: dates.find(({ id }) => id === action)?.date ?? action,
            }),
        },
        h,
      ),
      picker?.calendarOpen
        ? Popover.anchored(
            {
              id: `${id}-calendar-panel`,
              anchorId,
              labelledBy: anchorId,
              open: picker.open,
              focusSelector:
                '[data-slot="calendar"] [role="grid"] button[tabindex="0"]',
              panelClassName: "task-property-panel",
              onClose: () =>
                Message.ChangedPropertyPicker({ target, open: false }),
              content: calendarPicker(
                {
                  id: `${id}-calendar`,
                  selectedDate: task.dueOn,
                  today: picker.today,
                  visibleWeekStart: null,
                  onPick: (date) =>
                    Message.PickedPropertyDate({ target, date }),
                },
                h,
              ),
            },
            h,
          )
        : h.empty,
    ],
  );
};
