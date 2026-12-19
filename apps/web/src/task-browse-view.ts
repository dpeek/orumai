import {
  DropdownMenu as ShellMenu,
  editIconPaths,
  ellipsisIconPaths,
  ItemActionMenu,
  listFilterIconPaths,
  plusIconPaths,
  squareChartGanttIconPaths,
  taskIconPaths,
  trashIconPaths,
  userCheckIconPaths,
} from "@orumai/ui";
import {
  alert,
  button,
  collectionLink,
  collectionTable,
  Combobox,
  DropdownMenu,
  empty,
  IconTooltip,
  outlineIcon,
  sidebarClassNames,
  sidebarGroup,
  sidebarRow,
  skeleton,
  timestamp,
  visuallyHiddenStatus,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { taskSelectionHash } from "./collection-location.ts";
import { filterMenuContent } from "./filter-menu.ts";
import {
  sameWorkspaceItem,
  workspaceItemKey,
} from "./item-reference-contract.ts";
import { ItemId, Tag } from "./items-contract.ts";
import { ItemSource } from "./item-sync-contract.ts";
import { SelfProfile } from "./people-contract.ts";
import type { WorkspaceItemRef } from "./search-contract.ts";
import { tagComboboxConfig } from "./tag-picker-view.ts";
import {
  taskTagGroups,
  type TaskList as WorkspaceTaskList,
  type TaskRow,
} from "./task-list-workspaces.ts";
import * as Projects from "./task-projects.ts";
import { pickerId, Picker, propertyLabels } from "./task-properties.ts";
import {
  assigneeOptions,
  dropdownOptions,
  dropdownPlurals,
  priorityOptions,
  statusOptions,
  type ViewInputs,
} from "./task-properties-view.ts";
import {
  readOnlyValue,
  rowPropertyFields,
  type SharedRowField,
} from "./task-row-properties.ts";
import { runDisplay } from "./task-run-display.ts";
import * as Views from "./task-views.ts";
import { TaskSort } from "./task-views-contract.ts";
import { taskFilterCount } from "./tasks-filters.ts";
import {
  activeTaskStatuses,
  Task,
  TaskList,
  taskListPath,
  taskPath,
  taskProjectPath,
  taskViewPath,
} from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";
import { workspaceSourceLabel } from "./workspace.ts";

export const taskListLabels = {
  mine: "My tasks",
  all: "All tasks",
} satisfies Record<TaskList, string>;

const Row = Schema.Struct({
  key: Schema.String,
  task: Schema.Struct({
    id: Task.fields.id,
    title: Task.fields.title,
    status: Task.fields.status,
    priority: Task.fields.priority,
    assignee: Task.fields.assignee,
    tagIds: Task.fields.tagIds,
    updatedAt: Task.fields.updatedAt,
  }),
  href: Schema.String,
  current: Schema.Boolean,
  workspaceLabel: Schema.NullOr(Schema.String),
  source: Schema.NullOr(ItemSource),
  tags: Schema.Array(Tag),
  picker: Schema.NullOr(Picker),
  tagPickerError: Schema.NullOr(Schema.String),
  writing: Schema.Boolean,
  activity: Schema.NullOr(IconTooltip.props),
});
type Row = typeof Row.Type;

const MenuScreen = { menu: DropdownMenu.props };
const NavGroup = Schema.Struct({
  menu: ItemActionMenu.Model,
  rows: Schema.Array(
    Schema.Struct({
      id: ItemId,
      name: Schema.String,
      current: Schema.Boolean,
      disabled: Schema.Boolean,
    }),
  ),
  addDisabled: Schema.Boolean,
  failed: Schema.Boolean,
});

const Screen = UiSchema.TaggedEnum({
  Filters: {
    ...MenuScreen,
    actions: Schema.Record(Schema.String, Tasks.Message),
  },
  Sort: MenuScreen,
  SaveView: { saving: Schema.Boolean, disabled: Schema.Boolean },
  Navigation: {
    list: Schema.NullOr(TaskList),
    surface: Schema.Literals(["sidebar", "sheet"]),
    views: NavGroup,
    projects: Schema.NullOr(
      Schema.Struct({ ...NavGroup.fields, dialogId: Schema.String }),
    ),
  },
  List: {
    label: Schema.String,
    rows: Schema.Array(Row),
    loading: Schema.Boolean,
    embedded: Schema.Boolean,
    emptyTitle: Schema.NullOr(Schema.String),
    canClear: Schema.Boolean,
    unavailable: Schema.Array(Schema.String),
    staleRelationships: Schema.Boolean,
    owner: Schema.NullOr(SelfProfile),
    ownerEmail: Schema.String,
    now: Schema.Number,
  },
});

const Event = UiSchema.TaggedEnum({
  Interacted: { message: Tasks.Message, source: Schema.NullOr(ItemSource) },
});
type Event = typeof Event.Type;
type H = Html.H<Event>;
const interact = (message: Tasks.Message, source: ItemSource | null = null) =>
  Event.Interacted({ message, source });

const menuProps = (
  menuId: string,
  label: string,
  content: typeof DropdownMenu.props.Type.content,
  options: Partial<
    Omit<typeof DropdownMenu.props.Type, "menuId" | "label" | "content">
  > = {},
): typeof DropdownMenu.props.Type => ({
  menuId,
  label,
  content,
  triggers: [],
  triggerSize: "icon-sm",
  open: null,
  contextLabel: null,
  rowLinkId: null,
  hideRowTrigger: false,
  ...options,
});

const swapMenu = (
  event: { _tag: "Opened" } | { _tag: "Closed"; focusLeft: boolean },
) =>
  event._tag === "Opened"
    ? ShellMenu.Message.Opened()
    : ShellMenu.Message.Closed({ focusLeft: event.focusLeft });

const filters = (screen: typeof Screen.cases.Filters.Type, h: H) =>
  DropdownMenu(h, {
    props: screen.menu,
    onEmit: (event) => {
      switch (event._tag) {
        case "Picked": {
          const action = screen.actions[event.action];
          return action && interact(action);
        }
        case "Opened":
        case "Closed":
          return interact(
            Tasks.Message.ChangedFilterMenu({ open: event._tag === "Opened" }),
          );
        case "Submenu":
          return undefined;
      }
    },
  });

const sort = (screen: typeof Screen.cases.Sort.Type, h: H) =>
  DropdownMenu(h, {
    props: screen.menu,
    onEmit: (event) => {
      switch (event._tag) {
        case "Opened":
        case "Closed":
          return interact(Tasks.toSortMenuMessage(swapMenu(event)));
        case "Picked":
          return interact(
            Tasks.toSortMenuMessage(
              ShellMenu.Message.SelectedItem({ item: event.action }),
            ),
          );
        case "Submenu":
          return undefined;
      }
    },
  });

const viewActions = (
  { disabled, saving }: typeof Screen.cases.SaveView.Type,
  h: H,
) =>
  h.div.class("task-view-actions").children(
    button(h, {
      variant: "ghost",
      size: "sm",
      props: { disabled, focusableWhenDisabled: true },
      onPress: interact(Tasks.Message.SavedViewFilters()),
    }).children(saving ? "Saving…" : "Save"),
    button(h, {
      variant: "ghost",
      size: "sm",
      props: { disabled },
      onPress: interact(Tasks.Message.CanceledViewFilters()),
    }).children("Cancel"),
  );

const navigation = (
  { list, surface, projects, views }: typeof Screen.cases.Navigation.Type,
  h: H,
) => {
  const group = (group: typeof NavGroup.Type, dialogId?: string) => {
    const project = dialogId !== undefined;
    const label = project ? "Projects" : "Views";
    const addLabel = project ? "Add project" : "Add saved view";
    const toMenu = (id: string, message: typeof ShellMenu.Message.Type) => {
      const mapped = ItemActionMenu.Message.GotMenu({ key: id, message });
      return interact(
        project
          ? Tasks.toProjectMessage(
              Projects.Message.GotMenu({ surface, message: mapped }),
            )
          : Tasks.toViewMessage(
              Views.Message.GotMenu({ surface, message: mapped }),
            ),
      );
    };
    const retry = button(h, {
      variant: "ghost",
      size: "sm",
      onPress: interact(
        project
          ? Tasks.toProjectMessage(Projects.Message.Load({ refresh: false }))
          : Tasks.toViewMessage(Views.Message.Load()),
      ),
    }).children("Retry");
    return sidebarGroup(
      {
        label,
        action: button(h, {
          variant: "ghost",
          size: "icon-xs",
          props: { disabled: group.addDisabled },
          onPress: interact(
            project
              ? Tasks.toProjectMessage(Projects.Message.OpenedCreate())
              : Tasks.toViewMessage(Views.Message.Create()),
          ),
        })
          .attrs({
            id: project ? undefined : Views.createTaskViewId(surface),
            title: addLabel,
            "aria-label": addLabel,
            "aria-haspopup": project ? "dialog" : undefined,
            "aria-controls": dialogId,
          })
          .children(outlineIcon(h, plusIconPaths, 14)),
        content: group.failed
          ? alert(
              {
                message: project
                  ? "Could not load projects."
                  : "Could not load saved views.",
                severity: "error",
                announcement: "status",
                action: retry,
              },
              h,
            )
          : h.ul
              .class(sidebarClassNames.list)
              .attr("aria-label", label)
              .children(
                group.rows.map(({ id, name, disabled, current }) => {
                  const rowLinkId = ItemActionMenu.rowLinkId(group.menu.id, id);
                  const menu =
                    group.menu.row?.key === id ? group.menu.row.menu : null;
                  const actionLabel = `More options for ${name}`;
                  return h.li
                    .key(id)
                    .attr("data-item-action-row", "")
                    .children(
                      sidebarRow(
                        {
                          id: rowLinkId,
                          href: project
                            ? taskProjectPath(id)
                            : taskViewPath(id),
                          label: name,
                          current,
                          iconPaths: project
                            ? squareChartGanttIconPaths
                            : listFilterIconPaths,
                          keepActionVisible: surface === "sheet",
                          action: DropdownMenu(h, {
                            key: rowLinkId,
                            props: menuProps(
                              ItemActionMenu.rowMenuId(group.menu.id, id),
                              actionLabel,
                              {
                                options: { side: "bottom", align: "end" },
                                items: [
                                  {
                                    action: "edit",
                                    label: "Edit",
                                    iconPaths: editIconPaths,
                                    disabled,
                                  },
                                  ...(!project
                                    ? [
                                        {
                                          action: "delete",
                                          label: "Delete",
                                          iconPaths: trashIconPaths,
                                          destructive: true,
                                          disabled,
                                        },
                                      ]
                                    : []),
                                ],
                              },
                              {
                                rowLinkId,
                                open: menu?.isOpen ?? false,
                                triggerSize: "icon-xs",
                                triggers: [
                                  {
                                    label: actionLabel,
                                    iconPaths: ellipsisIconPaths,
                                  },
                                ],
                              },
                            ),
                            onEmit: (event) => {
                              switch (event._tag) {
                                case "Opened":
                                case "Closed":
                                  return toMenu(id, swapMenu(event));
                                case "Picked":
                                  return toMenu(
                                    id,
                                    ShellMenu.Message.SelectedItem({
                                      item: event.action,
                                    }),
                                  );
                                case "Submenu":
                                  return undefined;
                              }
                            },
                          }),
                        },
                        h,
                      ),
                    );
                }),
              ),
      },
      h,
    );
  };
  return h.nav.attr("aria-label", "Task navigation").children(
    h.ul
      .class(sidebarClassNames.list)
      .attr("role", "list")
      .children(
        TaskList.literals.map((value) =>
          h.li.key(value).children(
            sidebarRow(
              {
                href: taskListPath(value),
                label: taskListLabels[value],
                iconPaths:
                  value === "mine" ? userCheckIconPaths : taskIconPaths,
                current: value === list,
              },
              h,
            ),
          ),
        ),
      ),
    h.div
      .class("workspace-sidebar-groups")
      .children(group(views), projects && group(projects, projects.dialogId)),
  );
};

const rowProperty = (
  row: Row,
  field: SharedRowField,
  screen: typeof Screen.cases.List.Type,
  h: H,
) => {
  const shared = row.source?.initial === false;
  const { task, tags } = row;
  if (shared && row.source?.writable !== true) {
    const value = readOnlyValue(task, field, tags);
    return h.div
      .class(`task-row-value task-property-${field}`)
      .attr("title", value.title ?? value.label)
      .children(
        h.span
          .class(value.iconClassName ?? "task-property-icon")
          .children(outlineIcon(h, value.iconPaths)),
        h.span.class("task-property-label").children(value.label),
      );
  }
  const target = { id: task.id, field, surface: "row" as const };
  const key = pickerId(target);
  const id = shared ? `${key}-${row.source?.workspaceId}` : key;
  const childKey = row.source ? `${id}/${row.source.accessRevision}` : id;
  const dispatch = (message: Tasks.Message) => interact(message, row.source);
  if (field === "tagIds") {
    const picker = row.picker;
    return Combobox(h, {
      key: childKey,
      props: {
        config: {
          ...tagComboboxConfig({
            id,
            tags,
            tagIds: task.tagIds,
            open: picker?.open ?? false,
            query: picker?.query ?? "",
            compact: true,
            creatingDisabled: row.writing,
            error: row.tagPickerError,
            triggerClassName: "task-property-trigger task-property-tagIds",
          }),
          filter: "none",
        },
      },
      onEmit: (event) => {
        const tagTarget = { ...target, field };
        switch (event._tag) {
          case "Opened":
          case "Closed":
            return dispatch(
              Tasks.Message.ChangedPropertyPicker({
                target: tagTarget,
                open: event._tag === "Opened",
              }),
            );
          case "Queried":
            return dispatch(
              Tasks.Message.QueriedTagPicker({
                target: tagTarget,
                query: event.query,
              }),
            );
          case "Picked":
            return dispatch(
              Tasks.Message.PickedTagOption({
                target: tagTarget,
                value: event.value,
              }),
            );
        }
      },
    });
  }
  const options = dropdownOptions(field, null, {
    owner: screen.owner,
    ownerEmail: screen.ownerEmail,
    sharedDestination: shared,
  });
  const value = task[field] ?? "";
  const selected =
    options.find((option) => option.value === value) ?? options[0]!;
  const label = propertyLabels[field];
  const triggerLabel = `${label}: ${selected.label}`;
  const plural = dropdownPlurals[field];
  return DropdownMenu(h, {
    key: childKey,
    props: menuProps(
      id,
      label,
      {
        searchLabel: `Search ${plural}`,
        emptyMessage: `No matching ${plural}.`,
        options: { modal: false, autoHighlight: true },
        groups: [{ id: field, radio: true }],
        items: options
          .filter(
            ({ value }) => field !== "assignee" || !shared || value !== "oru",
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
      {
        triggers: [
          {
            label: triggerLabel,
            title: triggerLabel,
            text: selected.label,
            textClassName: "task-property-label",
            variant: "quiet",
            className: `task-property-trigger task-property-${field}`,
            ...(selected.avatar && { avatar: selected.avatar }),
            ...(selected.iconPaths && { iconPaths: selected.iconPaths }),
            ...(selected.iconClassName && {
              iconClassName: selected.iconClassName,
            }),
          },
        ],
      },
    ),
    onEmit: (event) =>
      event._tag === "Picked"
        ? dispatch(
            Tasks.Message.PickedPropertyOption({
              target: { ...target, field },
              value: event.action,
            }),
          )
        : undefined,
  });
};

const list = (screen: typeof Screen.cases.List.Type, h: H) => {
  const {
    rows,
    label,
    loading,
    embedded,
    emptyTitle,
    canClear,
    now,
    unavailable,
    staleRelationships,
  } = screen;
  const clear = canClear
    ? button(h, {
        variant: "outline",
        size: "sm",
        onPress: interact(Tasks.Message.ClearedFilters()),
      }).children("Clear filters")
    : undefined;
  return h.div.class("task-browse-list").children(
    unavailable.length > 0 &&
      alert(
        {
          message: `Task sync unavailable for ${unavailable.join(", ")}.`,
          severity: "error",
          announcement: "status",
        },
        h,
      ),
    visuallyHiddenStatus(emptyTitle ?? "", h),
    staleRelationships &&
      alert(
        {
          message:
            "Showing saved relationships. Changes will appear when sync resumes.",
          severity: "error",
          announcement: "status",
        },
        h,
      ),
    h.div
      .class(
        embedded ? "task-table-scroll" : "workspace-results task-table-scroll",
      )
      .attrs(
        !embedded && rows.length
          ? {
              role: "group",
              "aria-label": "Scrollable task table",
              tabindex: "0",
            }
          : {},
      )
      .children(
        rows.length || loading
          ? collectionTable<Row, Event>(
              {
                label,
                rows,
                className: "task-table",
                rowClassName: "task-row",
                key: (row) => row.key,
                columns: [
                  {
                    key: "activity",
                    label: "Activity",
                    hideLabel: true,
                    className: "task-activity-cell",
                    cell: (row) =>
                      row.activity
                        ? IconTooltip(h, { key: row.key, props: row.activity })
                        : undefined,
                    placeholder: () => undefined,
                  },
                  {
                    key: "title",
                    label: "Task",
                    className: "task-title-cell",
                    cell: (row) => {
                      const link = collectionLink(
                        {
                          href: row.href,
                          title: row.task.title,
                          className: "task-row-link",
                        },
                        h,
                      ).attrs({
                        "data-task-id": row.key,
                        "aria-current": row.current ? "page" : undefined,
                      });
                      return row.workspaceLabel
                        ? h.div
                            .class("task-row-title")
                            .children(
                              link,
                              h.span
                                .class("task-row-workspace")
                                .attr("title", row.workspaceLabel)
                                .children(row.workspaceLabel),
                            )
                        : link;
                    },
                    placeholder: (index) =>
                      skeleton(index % 2 ? "md" : "lg", h),
                  },
                  ...rowPropertyFields.map((field) => ({
                    key: field,
                    label: propertyLabels[field],
                    className: `task-property-cell task-cell-${field}`,
                    cell: (row: Row) => rowProperty(row, field, screen, h),
                    placeholder: () => skeleton("sm", h),
                  })),
                  {
                    key: "updated",
                    label: "Updated",
                    className: "task-updated-cell",
                    cell: (row) => timestamp(row.task.updatedAt, now, h),
                  },
                ],
              },
              h,
            )
          : emptyTitle &&
              (embedded
                ? h.div.class("project-task-empty").children(emptyTitle, clear)
                : empty(
                    {
                      title: emptyTitle,
                      icon: outlineIcon(h, taskIconPaths),
                      ...(clear && { action: clear }),
                    },
                    h,
                  )),
      ),
  );
};

const element = CustomElement.define({
  tag: "orumai-task-browse",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Event.cases.Interacted },
});
export const TaskBrowse = Html.component({
  name: "TaskBrowse",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Filters: (screen) => filters(screen, h),
          Sort: (screen) => sort(screen, h),
          SaveView: (screen) => viewActions(screen, h),
          Navigation: (screen) => navigation(screen, h),
          List: (screen) => list(screen, h),
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, TaskBrowse, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export type Dispatch<Parent> = (
  message: Tasks.Message,
  source: ItemSource | null,
) => Parent;
const hosted = <Parent>(
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) => {
  const host = element.withMessage(h);
  return host([
    h.Key(screen._tag),
    host.Screen(screen),
    host.OnInteracted(({ message, source }) => emit(message, source)),
  ]);
};

export const filterControl = <Parent>(
  { filters, filterMenu: menu, projectId }: Tasks.Model,
  scope: WorkspaceTaskList,
  privateMembers: boolean,
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) => {
  const groups = taskTagGroups(scope.workspaces);
  const count = taskFilterCount(filters) + Number(privateMembers);
  const { items, triggers, messages } = filterMenuContent<Tasks.Message>({
    count,
    categories: [
      {
        id: "status",
        label: "Status",
        items: statusOptions
          .filter(
            ({ value }) =>
              !projectId ||
              activeTaskStatuses.some((status) => status === value),
          )
          .map(({ value, label }) => ({
            id: value,
            label,
            checked: filters.statuses.includes(value),
            message: Tasks.Message.ToggledStatusFilter({ value }),
          })),
      },
      {
        id: "priority",
        label: "Priority",
        items: priorityOptions.map(({ value, label }) => ({
          id: value || "none",
          label,
          checked: filters.priorities.includes(value || null),
          message: Tasks.Message.ToggledPriorityFilter({
            value: value || null,
          }),
        })),
      },
      {
        id: "assignee",
        label: "Assignee",
        items: assigneeOptions.map(({ value, label }) => ({
          id: value || "none",
          label,
          checked: filters.assignees.includes(value || null),
          message: Tasks.Message.ToggledAssigneeFilter({
            value: value || null,
          }),
        })),
      },
      {
        id: "dependencies",
        label: "Dependencies",
        radio: true,
        items: (
          [
            [null, "Any"],
            ["ready", "Ready to start"],
            ["blocked", "Blocked"],
            ["blocking", "Blocking active work"],
          ] as const
        ).map(([value, label]) => ({
          id: value ?? "any",
          label,
          checked: (filters.dependencyState ?? null) === value,
          message: Tasks.Message.SelectedDependencyState({ value }),
        })),
      },
      {
        id: "tags",
        label: "Tags",
        searchLabel: "Search tags",
        emptyMessage: groups.length ? "No matching tags." : "No tags yet.",
        groups: groups.flatMap(({ id, label }) =>
          label ? [{ id, label }] : [],
        ),
        items: groups.flatMap(({ tags, initial, id: workspaceId, label }) =>
          tags.map(({ id, name }) => ({
            id: initial ? id : `${workspaceId}/${id}`,
            ...(label ? { group: workspaceId } : {}),
            label: name,
            checked: initial
              ? filters.tagIds.includes(id)
              : (filters.workspaceTags?.some(
                  (tag) => tag.workspaceId === workspaceId && tag.id === id,
                ) ?? false),
            message: Tasks.Message.ToggledTagFilter({
              value: id,
              ...(initial ? {} : { workspaceId }),
            }),
          })),
        ),
      },
    ],
    clear: Tasks.Message.ClearedFilters(),
  });
  return hosted(
    Screen.Filters({
      menu: menuProps(
        menu.id,
        "Filters",
        { items },
        { open: menu.isOpen, triggers },
      ),
      actions: Object.fromEntries(messages),
    }),
    h,
    emit,
  );
};

const sortLabels = {
  updated: "Updated",
  priority: "Priority",
  due: "Due date",
};
export const sortControl = <Parent>(
  model: Tasks.Model,
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) =>
  hosted(
    Screen.Sort({
      menu: menuProps(
        model.sortMenu.id,
        "Sort by",
        {
          options: { side: "bottom", align: "end" },
          groups: [{ id: "choices", radio: true }],
          items: TaskSort.literals.map((action) => ({
            action,
            label: sortLabels[action],
            group: "choices",
            selection: "radio",
            checked: action === model.sort,
            closeOnClick: true,
          })),
        },
        {
          open: model.sortMenu.isOpen,
          triggers: [
            {
              label: "Sort by",
              iconPaths: ["M11 5h9m-9 7h7m-7 7h5M5 5v14m-3-3 3 3 3-3"],
            },
          ],
        },
      ),
    }),
    h,
    emit,
  );

export const saveViewControl = <Parent>(
  model: Tasks.Model,
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) => {
  const view = Tasks.selectedView(model);
  if (!view || !Tasks.viewChanged(model)) return h.empty;
  const write = model.savedViews.writes[view.id];
  return hosted(
    Screen.SaveView({
      disabled: write !== undefined,
      saving: write?.input._tag === "Save",
    }),
    h,
    emit,
  );
};

export const navigationView = <Parent>(
  model: Tasks.Model,
  surface: Views.Surface,
  showProjects: boolean,
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) => {
  const { projects, savedViews } = model;
  return hosted(
    Screen.Navigation({
      list: model.viewId || model.projectId ? null : model.list,
      surface,
      views: {
        menu: savedViews.menus[surface],
        addDisabled:
          savedViews.catalog === null || Views.isCreating(savedViews),
        failed: savedViews.loadError,
        rows: Views.views(savedViews).map(({ id, name }) => ({
          id,
          name,
          current: model.viewId === id,
          disabled: savedViews.writes[id] !== undefined,
        })),
      },
      projects: showProjects
        ? {
            dialogId: projects.dialog.id,
            menu: projects.menus[surface],
            addDisabled: projects.projects === null || projects.loadError,
            failed: projects.loadError,
            rows: (projects.projects ?? []).map(({ id, name }) => ({
              id,
              name,
              current: model.projectId === id,
              disabled: false,
            })),
          }
        : null,
    }),
    h,
    emit,
  );
};

const listRow = (
  model: Tasks.Model,
  workspaces: WorkspaceTaskList["workspaces"],
  selection: WorkspaceItemRef | null,
  { task, workspace }: TaskRow,
): Row => {
  const ref = { workspaceId: workspace.id, id: task.id };
  const { initial, source, tasks, tags } = workspace;
  const { picker } = tasks;
  const run = Tasks.taskRunActivity(tasks, task);
  const display = run && runDisplay(run, model.runActivityTime);
  return {
    key: initial ? task.id : workspaceItemKey(ref),
    task: {
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      assignee: task.assignee,
      tagIds: task.tagIds,
      updatedAt: task.updatedAt,
    },
    href: initial
      ? model.projectId
        ? taskProjectPath(model.projectId, task.id)
        : model.viewId
          ? taskViewPath(model.viewId, task.id)
          : taskPath(task.id)
      : Tasks.currentListPath(model) + taskSelectionHash(ref),
    current: initial
      ? !selection && model.selectedId === task.id
      : selection !== null && sameWorkspaceItem(selection, ref),
    workspaceLabel:
      workspaces.length > 1
        ? workspaceSourceLabel(workspace, workspaces)
        : null,
    source: source ?? null,
    tags,
    picker:
      picker?.surface === "row" &&
      picker.field === "tagIds" &&
      picker.id === task.id
        ? picker
        : null,
    tagPickerError: tasks.tagPickerError,
    writing: tasks.request !== null,
    activity: display
      ? {
          tooltip: {
            label: display.label,
            iconPaths: display.iconPaths,
            spinning: display.spinning,
            ...(display.description && { description: display.description }),
            side: "bottom",
            align: "start",
            trigger: {
              _tag: "Button",
              className: "task-row-value task-activity-indicator",
              dataAttributes: display.dataAttributes,
            },
          },
        }
      : null,
  };
};

export type ListInputs = {
  rows: readonly TaskRow[];
  selection: WorkspaceItemRef | null;
} & Pick<
  typeof Screen.cases.List.Type,
  | "label"
  | "loading"
  | "embedded"
  | "emptyTitle"
  | "canClear"
  | "staleRelationships"
>;

export const listScreen = (
  model: Tasks.Model,
  {
    rows,
    scope,
    selection,
    owner,
    ownerEmail,
    ...props
  }: ViewInputs &
    ListInputs & {
      scope: WorkspaceTaskList;
      selection: WorkspaceItemRef | null;
    },
) =>
  Screen.List({
    ...props,
    owner,
    ownerEmail,
    now: Date.now(),
    unavailable: scope.unavailable,
    rows: rows.map((row) => listRow(model, scope.workspaces, selection, row)),
  });

export const listView = <Parent>(
  model: Tasks.Model,
  props: Parameters<typeof listScreen>[1],
  h: HtmlBuilder<Parent>,
  emit: Dispatch<NoInfer<Parent>>,
) => hosted(listScreen(model, props), h, emit);
