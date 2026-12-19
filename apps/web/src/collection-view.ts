import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import { DropdownMenu } from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema as MessageSchema } from "effect/ui";
import {
  CollectionPresentation,
  collectionHref,
} from "./collection-location.ts";
import type { WorkspaceItemRef } from "./search-contract.ts";
import { tasksPath } from "./tasks-contract.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const { layout: Layout, sort: Sort } = CollectionPresentation.fields;

export const Model = Schema.Struct({
  ...CollectionPresentation.fields,
  open: Schema.Boolean,
});
export type Model = typeof Model.Type;
export const initial: Model = {
  layout: "list",
  grouped: false,
  sort: "default",
  open: false,
  hiddenColumns: [],
};

export const workspaceProjectTasks = (project: WorkspaceItemRef) =>
  collectionHref(tasksPath, {
    filters: {
      type: "tasks",
      tagIds: [],
      query: "",
      workspaceIds: [project.workspaceId],
      workspaceProjects: [project],
    },
    view: initial,
    offset: 0,
  });

export const visibleColumns = <Key extends string>(
  model: Model,
  keys: readonly Key[],
) =>
  keys.filter(
    (key, index) => index === 0 || !model.hiddenColumns.includes(key),
  );

export const fromDefinition = (
  {
    layout,
    grouped,
    groupByWorkspace,
    sort,
    columns,
  }: Pick<Model, "layout" | "grouped" | "sort" | "groupByWorkspace"> & {
    columns: readonly string[];
  },
  keys: readonly string[],
): Model => ({
  layout,
  grouped,
  ...(groupByWorkspace === undefined ? {} : { groupByWorkspace }),
  sort,
  open: false,
  hiddenColumns: keys.filter((key) => !columns.includes(key)),
});

export const Message = MessageSchema.TaggedEnum({
  ChangedOpen: { open: Schema.Boolean },
  SelectedLayout: { layout: Layout },
  SelectedSort: { sort: Sort },
  ChangedGrouping: { grouped: Schema.Boolean },
  ChangedWorkspaceGrouping: { grouped: Schema.Boolean },
  ChangedColumn: { key: Schema.String, visible: Schema.Boolean },
});
export type Message = typeof Message.Type;

export const update = (model: Model, message: Message): Model =>
  matchMessage<Model>()(message, {
    ChangedOpen: ({ open }) => ({ ...model, open }),
    SelectedLayout: ({ layout }) => ({ ...model, layout }),
    SelectedSort: ({ sort }) => ({ ...model, sort }),
    ChangedGrouping: ({ grouped }) => ({ ...model, grouped }),
    ChangedWorkspaceGrouping: ({ grouped }) => ({
      ...model,
      groupByWorkspace: grouped,
    }),
    ChangedColumn: ({ key, visible }) => ({
      ...model,
      hiddenColumns: visible
        ? model.hiddenColumns.filter((column) => column !== key)
        : model.hiddenColumns.includes(key)
          ? model.hiddenColumns
          : [...model.hiddenColumns, key],
    }),
  });

const icons = {
  list: ["M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5"],
  table: [
    "M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
    "M3 9h18M3 14h18M10 9v11",
  ],
};

export const controlOptions = <ParentMessage>({
  id,
  model,
  groupLabel,
  workspaceGrouping,
  sorts = [],
  columns = [],
  toParent,
}: {
  id: string;
  model: Model;
  groupLabel: string;
  workspaceGrouping?: boolean;
  sorts?: readonly { value: Model["sort"]; label: string }[];
  columns?: readonly { key: string; label: string }[];
  toParent: (message: Message) => ParentMessage;
}) =>
  ({
    id,
    label: "View options",
    open: model.open,
    align: "end",
    triggers: [
      {
        label: "View options",
        title: "View options",
        iconPaths: icons[model.layout],
      },
    ],
    groups: [
      { id: "layout", label: "Layout", radio: true },
      { id: "sort", label: "Sort by", radio: true },
      { id: "columns", label: "Columns" },
    ],
    items: [
      ...Layout.literals.map((layout) => ({
        action: layout,
        group: "layout",
        label: layout === "list" ? "List" : "Table",
        iconPaths: icons[layout],
        selection: "radio" as const,
        checked: model.layout === layout,
      })),
      ...sorts.map(({ value, label }) => ({
        action: value,
        group: "sort",
        label,
        selection: "radio" as const,
        checked: model.sort === value,
      })),
      ...(model.layout === "table"
        ? columns.map(({ key, label }) => ({
            action: `column/${key}`,
            group: "columns",
            label,
            selection: "checkbox" as const,
            closeOnClick: false,
            checked: !model.hiddenColumns.includes(key),
          }))
        : []),
      {
        action: "group",
        label: groupLabel,
        selection: "checkbox",
        separatorBefore: true,
        checked: model.grouped,
      },
      ...(workspaceGrouping
        ? [
            {
              action: "group-workspace",
              label: "Group by workspace",
              selection: "checkbox" as const,
              checked: model.groupByWorkspace ?? false,
            },
          ]
        : []),
    ],
    onOpenChange: (event) =>
      toParent(Message.ChangedOpen({ open: event._tag === "Opened" })),
    onPick: (action, checked) => {
      if (action.startsWith("column/")) {
        const key = action.slice("column/".length);
        return toParent(
          Message.ChangedColumn({
            key,
            visible: checked ?? model.hiddenColumns.includes(key),
          }),
        );
      }
      if (action === "group-workspace")
        return toParent(
          Message.ChangedWorkspaceGrouping({
            grouped: checked ?? !model.groupByWorkspace,
          }),
        );
      return toParent(
        action === "group"
          ? Message.ChangedGrouping({ grouped: checked ?? !model.grouped })
          : Schema.is(Layout)(action)
            ? Message.SelectedLayout({ layout: action })
            : Message.SelectedSort({
                sort: Schema.decodeUnknownSync(Sort)(action),
              }),
      );
    },
  }) satisfies Parameters<typeof DropdownMenu.actionMenu<ParentMessage>>[0];

export const control = <ParentMessage>(
  options: Parameters<typeof controlOptions<ParentMessage>>[0],
  h: HtmlBuilder<ParentMessage>,
) => DropdownMenu.actionMenu(controlOptions(options), h);
