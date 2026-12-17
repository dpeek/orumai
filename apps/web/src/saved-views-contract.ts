import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { FileCategory } from "./files-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  publicSearchTypes,
  SearchFilters,
  WorkspaceFilters,
} from "./search-contract.ts";
import {
  TaskSort,
  type TaskView,
  type TaskViewOptions,
} from "./task-views-contract.ts";
import { TaskTitle, taskTitleLimit } from "./tasks-contract.ts";
import { Filters } from "./tasks-filters.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const savedViewsApi = "/api/views";
export const personalViewsApi = "/api/personal-views";
export const workspaceViewsApi = "/api/workspace-views";
export const viewsChanged = "views.changed";
export const savedViewsPath = `${workspacePath}/views`;
export const personalViewsPath = `${workspacePath}/personal-views`;
export const savedViewPath = (id: string, fileId?: string) =>
  `${savedViewsPath}/${id}${fileId ? `/${fileId}` : ""}`;

export const workspaceViewsPath = `${workspacePath}/workspace-views`;
export const workspaceViewPath = (
  workspaceId: string,
  id: string,
  fileId?: string,
) => `${workspaceViewsPath}/${workspaceId}/${id}${fileId ? `/${fileId}` : ""}`;

export const ViewName = TaskTitle;
export const viewNameLimit = taskTitleLimit;

const presentation = {
  layout: Schema.Literals(["list", "table"]),
  grouped: Schema.Boolean,
};

// The leading column opens the item. The remaining columns can be hidden
// independently, and are always rendered in the order defined by the source.
const columns = <const Keys extends readonly [string, ...string[]]>(
  keys: Keys,
) =>
  Schema.Array(Schema.Literals(keys)).check(
    Schema.makeFilter(
      (values) =>
        values[0] === keys[0] &&
        values.every(
          (value, index) =>
            index === 0 ||
            keys.indexOf(value) > keys.indexOf(values[index - 1]!),
        ),
    ),
  );
export const searchColumns = ["title", "kind", "date", "workspace"] as const;
export const fileColumns = ["name", "type", "updated"] as const;
const taskColumns = [
  "activity",
  "title",
  "status",
  "priority",
  "assignee",
  "tagIds",
  "updated",
] as const;

// Persist a declarative query. Results and permission checks always come
// from the current account's live source when a view is opened.
export const SavedViewDefinition = Schema.Union([
  Schema.Struct({
    source: Schema.Literal("files"),
    query: Schema.Struct({
      category: FileCategory,
      tagFilter: Schema.NullOr(ItemId),
      relatedTo: Schema.optionalKey(ItemId),
    }),
    ...presentation,
    sort: Schema.Literals(["default", "title", "updated"]),
    columns: columns(fileColumns),
  }),
  Schema.Struct({
    source: Schema.Literal("search"),
    query: Schema.Struct({
      query: SearchFilters.fields.query,
      type: Schema.Literals(publicSearchTypes),
      types: SearchFilters.fields.types,
      tagIds: SearchFilters.fields.tagIds,
      relatedTo: SearchFilters.fields.relatedTo,
      ...WorkspaceFilters,
    }).check(
      Schema.makeFilter(
        ({
          type,
          types,
          tagIds,
          relatedTo,
          workspaceIds,
          workspaceTags,
          workspaceProjects,
          workspaceRelated,
          ready,
        }) => {
          const scopedFilters = Boolean(
            workspaceTags?.length ||
            workspaceProjects?.length ||
            workspaceRelated ||
            ready,
          );
          if (workspaceIds === undefined && scopedFilters) return false;
          if (types && type !== "all") return false;
          if (type === "mail")
            return (
              tagIds.length === 0 &&
              relatedTo === undefined &&
              !scopedFilters &&
              !workspaceIds?.length
            );
          return (
            new Set(tagIds).size === tagIds.length &&
            !(relatedTo && workspaceRelated)
          );
        },
      ),
    ),
    ...presentation,
    groupByWorkspace: Schema.optionalKey(Schema.Boolean),
    sort: Schema.Literals(["default", "title", "workspace"]),
    columns: columns(searchColumns),
  }).check(
    Schema.makeFilter(
      ({ query, sort, groupByWorkspace }) =>
        query.workspaceIds !== undefined ||
        (sort !== "workspace" && !groupByWorkspace),
    ),
  ),
  Schema.Struct({
    source: Schema.Literal("tasks"),
    query: Schema.Struct({ filters: Filters }),
    layout: Schema.Literal("table"),
    grouped: Schema.Literal(false),
    sort: TaskSort,
    columns: columns(taskColumns).check(Schema.isMinLength(taskColumns.length)),
  }),
]);
export type SavedViewDefinition = typeof SavedViewDefinition.Type;
export const sameDefinition = Schema.toEquivalence(SavedViewDefinition);
export const isPersonalView = (definition: SavedViewDefinition) =>
  definition.source === "search" && definition.query.workspaceIds !== undefined;

type SearchView = Extract<SavedViewDefinition, { source: "search" }>;

export const workspaceViewReferences = (
  definition: SavedViewDefinition,
  workspaceId: string,
) => {
  if (definition.source !== "search") return null;
  const {
    workspaceIds,
    type,
    types,
    tagIds,
    relatedTo,
    workspaceTags = [],
    workspaceProjects = [],
    workspaceRelated,
  } = definition.query;
  if (
    workspaceIds?.length !== 1 ||
    workspaceIds[0] !== workspaceId ||
    type === "mail" ||
    types?.includes("mail") ||
    tagIds.length ||
    relatedTo
  )
    return null;
  const refs = [
    ...workspaceTags.map((ref) => ({ ...ref, kind: "tag" })),
    ...workspaceProjects.map((ref) => ({ ...ref, kind: "project" })),
    ...(workspaceRelated ? [{ ...workspaceRelated, kind: null }] : []),
  ];
  return refs.every((ref) => ref.workspaceId === workspaceId) ? refs : null;
};

export const scopeSearchView = (
  definition: SearchView,
  workspaceId: string,
): SearchView => {
  const { query } = definition;
  const types = query.types?.filter((type) => type !== "mail");
  const tags = query.workspaceTags?.filter(
    (ref) => ref.workspaceId === workspaceId,
  );
  const projects = query.workspaceProjects?.filter(
    (ref) => ref.workspaceId === workspaceId,
  );
  const { workspaceRelated } = query;
  return {
    ...definition,
    query: {
      query: query.query,
      type: query.type === "mail" ? "all" : query.type,
      ...(types?.length ? { types } : {}),
      tagIds: [],
      workspaceIds: [workspaceId],
      ...(tags?.length ? { workspaceTags: tags } : {}),
      ...(projects?.length ? { workspaceProjects: projects } : {}),
      ...(workspaceRelated?.workspaceId === workspaceId
        ? { workspaceRelated }
        : {}),
      ...(query.ready ? { ready: true } : {}),
    },
  };
};

export const taskViewDefinition = ({
  filters,
  sort,
}: typeof TaskViewOptions.Type): SavedViewDefinition => ({
  source: "tasks",
  query: { filters },
  sort,
  layout: "table",
  grouped: false,
  columns: taskColumns,
});

const editable = {
  id: ItemId,
  name: ViewName,
  definition: SavedViewDefinition,
};
export const SavedView = Schema.Struct({
  ...editable,
  workspaceId: Schema.optionalKey(WorkspaceId),
  revision: ItemId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type SavedView = typeof SavedView.Type;
export const savedViewHref = (view: SavedView, workspaceId?: string) =>
  view.workspaceId
    ? workspaceViewPath(view.workspaceId, view.id)
    : isPersonalSavedView(view)
      ? `${personalViewsPath}/${view.id}`
      : workspaceId
        ? workspaceViewPath(workspaceId, view.id)
        : savedViewPath(view.id);
export const isPersonalSavedView = (view: SavedView) =>
  view.workspaceId === undefined && isPersonalView(view.definition);

// Adapt the existing Tasks API and sidebar to the shared collection model.
export const asTaskView = ({
  id,
  name,
  createdAt,
  definition,
}: SavedView): TaskView | null =>
  definition.source === "tasks"
    ? {
        id,
        name,
        createdAt,
        filters: definition.query.filters,
        sort: definition.sort,
      }
    : null;

export const SavedViewWrite = Schema.Union([
  Schema.TaggedStruct("Create", editable),
  Schema.TaggedStruct("Update", { ...editable, revision: ItemId }),
  Schema.TaggedStruct("Delete", { id: ItemId, revision: ItemId }),
]);
export type SavedViewWrite = typeof SavedViewWrite.Type;
