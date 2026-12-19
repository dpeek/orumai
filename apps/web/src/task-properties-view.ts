import { Temporal } from "@js-temporal/polyfill";
import {
  calendarIconPaths,
  circleCheckIconPaths,
  circleDashedIconPaths,
  circleDotDashedIconPaths,
  circleXIconPaths,
  clockIconPaths,
  DropdownMenu,
  filesIconPaths,
  flameIconPaths,
  signalHighIconPaths,
  signalLowIconPaths,
  signalMediumIconPaths,
  userCheckIconPaths,
} from "@orumai/ui";
import {
  CalendarPicker,
  Combobox,
  DropdownMenu as PropertyMenu,
  PopoverPanel,
} from "@orumai/ui/effect";
import type { Html } from "effect/ui/html";
import {
  canPickTaskProperties,
  type Draft,
  projectRequired,
  selected as selectedWorkspace,
} from "./creation-draft.ts";
import type { Tag } from "./items-contract.ts";
import { tagComboboxConfig } from "./tag-picker-view.ts";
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
import { Message, type Model } from "./tasks.ts";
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

export type PropertyInputs = ViewInputs & {
  task: Pick<Task, "id" | PickerTarget["field"]>;
  tags: readonly Tag[];
  projects: Model["projects"]["projects"];
  picker: Model["picker"];
  tagPickerError: string | null;
  writing: boolean;
  locked: boolean;
  hasIndex: boolean;
  draft: Draft | null;
  surface: "creation" | "detail";
};

export const taskProperty = <Event>(
  field: PickerTarget["field"],
  {
    task,
    surface,
    tags,
    projects,
    picker: activePicker,
    tagPickerError,
    writing,
    locked,
    hasIndex,
    draft,
    ...inputs
  }: PropertyInputs,
  h: Html.H<Event>,
  emit: (message: Message) => Event,
) => {
  const target = { id: task.id, field, surface };
  const id = pickerId(target);
  const picker =
    activePicker && pickerId(activePicker) === id ? activePicker : null;
  const label = propertyLabels[field];
  if (field === "tagIds") {
    const tagTarget = { ...target, field };
    return Combobox(h, {
      key: id,
      props: {
        config: {
          ...tagComboboxConfig({
            id,
            open: picker?.open ?? false,
            query: picker?.query ?? "",
            tags,
            tagIds: draft?.tagIds ?? task.tagIds,
            disabled:
              locked ||
              (surface === "creation" &&
                (draft
                  ? !canPickTaskProperties(draft) || !selectedWorkspace(draft)
                  : !hasIndex)),
            allowCreate: !draft,
            creatingDisabled: writing,
            error: tagPickerError,
            triggerClassName: "task-property-trigger task-property-tagIds",
          }),
          filter: "none",
        },
      },
      onEmit: {
        Opened: () =>
          emit(
            Message.ChangedPropertyPicker({ target: tagTarget, open: true }),
          ),
        Closed: () =>
          emit(
            Message.ChangedPropertyPicker({ target: tagTarget, open: false }),
          ),
        Queried: ({ query }) =>
          emit(Message.QueriedTagPicker({ target: tagTarget, query })),
        Picked: ({ value }) =>
          emit(Message.PickedTagOption({ target: tagTarget, value })),
      },
    });
  }
  const menu = (
    selected: Omit<PropertyOption, "value">,
    content: typeof PropertyMenu.props.Type.content,
    disabled: boolean,
    onEmit: Parameters<typeof PropertyMenu<Event>>[1]["onEmit"],
    open: boolean | null = null,
  ) => {
    const triggerLabel = `${label}: ${selected.label}`;
    return PropertyMenu(h, {
      key: id,
      props: {
        menuId: id,
        label,
        triggers: [
          {
            label: triggerLabel,
            title: triggerLabel,
            text: selected.label,
            textClassName: "task-property-label",
            avatar: selected.avatar,
            iconPaths: selected.iconPaths,
            iconClassName: selected.iconClassName,
            chevron: true,
            variant: "ghost",
            disabled,
            className: `task-property-trigger task-property-${field}`,
          },
        ],
        content,
        triggerSize: "icon-sm",
        contextLabel: null,
        rowLinkId: null,
        hideRowTrigger: false,
        open,
      },
      onEmit,
    });
  };
  if (field === "dueOn") {
    const dateTarget = { ...target, field };
    const today = picker?.open
      ? picker.today
      : Temporal.Now.plainDateISO().toString();
    const dates = dueChoices(today);
    const selected = dates.find(({ date }) => date === task.dueOn)?.id;
    const anchorId = DropdownMenu.buttonId(id);
    const changeOpen = (open: boolean) =>
      emit(Message.ChangedPropertyPicker({ target: dateTarget, open }));
    return h.div.children(
      menu(
        {
          label: task.dueOn ? taskDueDateLabel(task.dueOn) : "Set due date",
          iconPaths: calendarIconPaths,
        },
        {
          options: { modal: false },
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
            {
              action: calendarChoice,
              label: "Pick from calendar…",
              closeOnClick: true,
            },
            ...(task.dueOn
              ? [
                  {
                    action: clearChoice,
                    label: "Clear date",
                    closeOnClick: true,
                  },
                ]
              : []),
          ],
        },
        locked,
        {
          Submenu: () => undefined,
          Opened: () => changeOpen(true),
          Closed: () => changeOpen(false),
          Picked: ({ action }) =>
            emit(
              Message.PickedDatePreset({
                target: dateTarget,
                value: dates.find(({ id }) => id === action)?.date ?? action,
              }),
            ),
        },
        picker?.open === true && !picker.calendarOpen,
      ),
      picker?.calendarOpen &&
        PopoverPanel(h, {
          props: {
            panelId: `${id}-calendar-panel`,
            anchorId,
            labelledBy: anchorId,
            open: picker.open,
            topLayer: true,
            placement: "bottom-start",
            sideOffset: 4,
            backdrop: false,
            compact: false,
            panelClassName: "task-property-panel",
            contentId: "",
            label: "",
            focusSelector: "",
            focusPanel: false,
          },
          onEmit: { CloseRequested: () => changeOpen(false) },
          slots: {
            content: CalendarPicker(h, {
              props: {
                pickerId: `${id}-calendar`,
                selectedDate: task.dueOn,
                today: picker.today,
                selectionRevision: 0,
                visibleWeekStart: null,
                disabled: locked,
                sharedView: null,
                focusOnMount: true,
              },
              onEmit: {
                Picked: ({ date }) =>
                  emit(
                    Message.PickedPropertyDate({ target: dateTarget, date }),
                  ),
                Browsed: () => undefined,
                Focused: () => undefined,
              },
            }),
          },
        }),
    );
  }
  const scopedProject = field === "projectId" && draft;
  const value = scopedProject
    ? scopedProject.projectId
      ? `${scopedProject.projectWorkspace}/${scopedProject.projectId}`
      : ""
    : (task[field] ?? "");
  const choices = scopedProject
    ? creationProjects(scopedProject)
    : dropdownOptions(field, projects, inputs);
  const selected =
    choices.find((choice) => choice.value === value) ??
    (scopedProject && value
      ? { value, label: "Unavailable project" }
      : choices[0]!);
  const plural = dropdownPlurals[field];
  return menu(
    field === "projectId"
      ? { ...selected, iconPaths: filesIconPaths }
      : selected,
    {
      searchLabel: `Search ${plural}`,
      emptyMessage: `No matching ${plural}.`,
      options: { modal: false, autoHighlight: true },
      groups: [{ id: field, radio: true }],
      items: choices
        .filter(
          ({ value }) =>
            field !== "assignee" ||
            !inputs.sharedDestination ||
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
    },
    locked ||
      (scopedProject
        ? !canPickTaskProperties(scopedProject) ||
          projectRequired(scopedProject)
        : field === "projectId" && projects === null),
    (event) =>
      event._tag === "Picked"
        ? emit(
            Message.PickedPropertyOption({
              target: { ...target, field },
              value: event.action,
            }),
          )
        : undefined,
  );
};
