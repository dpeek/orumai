import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { ContactKind, Person } from "./people-contract.ts";
import {
  ItemReference,
  MailMessageSelection,
  WorkspaceItemRef,
} from "./item-reference-contract.ts";
import {
  itemCatalog,
  itemKinds,
  type ItemKind,
  ItemId,
  ItemSummary,
  Tag,
} from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";
import { projectDescriptionLimit } from "./task-projects-contract.ts";
import { TaskStatus } from "./tasks-contract.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const searchPath = workspacePath;
export const searchApi = "/api/search";
export const searchExcludeFilesParam = "excludeFiles";
export const searchExcludeTasksParam = "excludeTasks";
export const searchLinkKindParam = "linkKind";
export const searchLimit = 50;
export const searchQueryLimit = 200;
export const workspaceItemPath = (workspaceId: string, id: string) =>
  `${workspacePath}/workspace-items/${workspaceId}/${id}`;
export const workspaceItemApi = <W extends string, I extends string>(
  workspaceId: W,
  id: I,
) => `/api/workspace-items/${workspaceId}/${id}` as const;
export const workspaceRelationApi = (
  workspaceId: string,
  id: string,
  kind: "dependency" | "related" | "tag",
  targetId: string,
) => `${workspaceItemApi(workspaceId, id)}/${kind}/${workspaceId}/${targetId}`;
export const workspaceDependencyChoicesApi = <
  W extends string,
  I extends string,
>(
  workspaceId: W,
  id: I,
) => `${workspaceItemApi(workspaceId, id)}/prerequisite-choices` as const;
export const workspaceFileContentApi = <W extends string, I extends string>(
  workspaceId: W,
  id: I,
) => `${workspaceItemApi(workspaceId, id)}/content` as const;

export { WorkspaceItemRef } from "./item-reference-contract.ts";
export const SearchWorkspace = Schema.Struct({
  id: WorkspaceId,
  name: Schema.String,
  initial: Schema.Boolean,
});
export type SearchWorkspace = typeof SearchWorkspace.Type;
export const WorkspaceFilters = {
  workspaceIds: Schema.optionalKey(Schema.Array(WorkspaceId)),
  workspaceTags: Schema.optionalKey(Schema.Array(WorkspaceItemRef)),
  workspaceProjects: Schema.optionalKey(Schema.Array(WorkspaceItemRef)),
  workspaceRelated: Schema.optionalKey(WorkspaceItemRef),
  ready: Schema.optionalKey(Schema.Boolean),
};
const filterTypes = [
  ...itemKinds.map((kind) => itemCatalog[kind].search),
  "mail",
] as const;
export const publicSearchTypes = ["all", ...filterTypes] as const;
export const SearchType = Schema.Literals([...publicSearchTypes, "items"]);
export const SearchFilterType = Schema.Literals(filterTypes);
export type SearchFilterType = typeof SearchFilterType.Type;
export const SearchFilters = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(searchQueryLimit)),
  type: SearchType,
  types: Schema.optionalKey(
    Schema.Array(SearchFilterType).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(filterTypes.length),
      Schema.makeFilter((types) => new Set(types).size === types.length),
    ),
  ),
  tagIds: Schema.Array(ItemId),
  relatedTo: Schema.optionalKey(ItemId),
  ...WorkspaceFilters,
  sort: Schema.optionalKey(Schema.Literals(["recent", "title", "workspace"])),
});
export type SearchFilters = typeof SearchFilters.Type;

export const SearchRequest = Schema.Struct({
  ...SearchFilters.fields,
  type: Schema.Literals([
    ...SearchType.literals,
    "tag-choices",
    "relation-choices",
  ]),
});
export type SearchRequest = typeof SearchRequest.Type;

// This request is sent in a private POST body. SearchFilters is also used
// for saved views and shareable URLs and carries only workspace relations.
export const PrivateRelationSearch = Schema.Struct({
  reference: ItemReference,
  filters: SearchFilters,
  offset: Schema.Natural,
  includePrevious: Schema.optionalKey(Schema.Boolean),
});

// The local replica and the server fallback accept the same sources.
export const selectedSearchTypes = ({
  type,
  types,
}: Pick<SearchFilters, "type" | "types">): readonly SearchFilterType[] =>
  types ?? (type === "all" || type === "items" ? [] : [type]);

export const mailResultsOnly = ({ type, types }: SearchFilters) =>
  type === "mail" || (types?.length === 1 && types[0] === "mail");

export const searchKinds = (
  type: SearchRequest["type"],
  selection?: SearchFilters["types"],
  includeHidden = false,
): ItemKind[] => {
  if (type === "tag-choices") return ["tag"];
  // Tags and saved views are valid filter targets even when omitted from results.
  if (type === "relation-choices") return [...itemKinds];
  return itemKinds.filter((kind) => {
    const { search, searchChoice } = itemCatalog[kind];
    return (
      (searchChoice || includeHidden) &&
      (selection
        ? selection.includes(search)
        : type === "all" || type === "items" || search === type)
    );
  });
};

export const searchIncludesMail = ({
  type,
  types,
  workspaceIds,
  workspaceTags,
  workspaceProjects,
  workspaceRelated,
  relatedTo,
  tagIds,
  ready,
}: SearchRequest) =>
  type !== "items" &&
  (types ? types.includes("mail") : type === "all" || type === "mail") &&
  (!workspaceIds?.length || type === "mail") &&
  !workspaceTags?.length &&
  !workspaceProjects?.length &&
  !workspaceRelated &&
  !relatedTo &&
  !tagIds.length &&
  !ready;

export const requested = ({
  query,
  type,
  types,
  tagIds,
  relatedTo,
  workspaceIds,
  workspaceTags,
  workspaceProjects,
  workspaceRelated,
  ready,
}: SearchRequest) =>
  Boolean(
    query.trim() ||
    tagIds.length ||
    relatedTo ||
    workspaceIds !== undefined ||
    workspaceTags?.length ||
    workspaceProjects?.length ||
    workspaceRelated ||
    ready ||
    type === "items" ||
    type === "tag-choices" ||
    types?.some((type) => type !== "mail") ||
    itemKinds.some(
      (kind) => itemCatalog[kind].browse && itemCatalog[kind].search === type,
    ),
  );

export const itemSearchRules = (
  filters: SearchRequest,
  {
    allowed = itemKinds,
    excludeFiles = false,
    excludeTasks = false,
    linkFrom = null,
    linkKind = null,
    privateRelation = false,
  }: {
    allowed?: readonly ItemKind[];
    excludeFiles?: boolean;
    excludeTasks?: boolean;
    linkFrom?: string | null;
    linkKind?: ItemKind | null;
    privateRelation?: boolean;
  } = {},
) => {
  const { type, types, relatedTo, workspaceRelated, ready } = filters;
  const workspaceIds = filters.workspaceIds ?? [];
  const tags = filters.workspaceTags ?? [];
  const projects = filters.workspaceProjects ?? [];
  const legacyTags = filters.tagIds;
  const relation =
    workspaceRelated ??
    (relatedTo
      ? { id: relatedTo, workspaceId: null }
      : linkFrom
        ? { id: linkFrom, workspaceId: workspaceIds[0] ?? null }
        : null);
  const mixed = type === "all" || type === "items";
  const kinds =
    requested(filters) || privateRelation
      ? (linkFrom
          ? itemKinds
          : searchKinds(type, types, privateRelation)
        ).filter(
          (kind) =>
            allowed.includes(kind) &&
            (!linkKind || kind === linkKind) &&
            (!mixed ||
              ((!excludeFiles || kind !== "file") &&
                (!excludeTasks || kind !== "task"))) &&
            (!(ready || projects.length) || kind === "task"),
        )
      : [];
  const requiredWorkspaces = [
    ...workspaceIds,
    ...tags.map(({ workspaceId }) => workspaceId),
    ...projects.map(({ workspaceId }) => workspaceId),
    ...(workspaceRelated ? [workspaceRelated.workspaceId] : []),
  ];
  const coverageKinds = new Set(kinds);
  if (kinds.length && (legacyTags.length || tags.length))
    coverageKinds.add("tag");
  if (kinds.length && projects.length) coverageKinds.add("project");
  return {
    kinds,
    coverageKinds: [...coverageKinds],
    words: searchWords(filters.query),
    workspaceIds,
    requiredWorkspaces,
    tags,
    legacyTags,
    projects,
    relation,
    relationship: linkFrom ? "unlinked" : workspaceRelated ? "tasks" : "links",
    ready: !!ready,
  } as const;
};

export const scopedItemIds = (
  refs: readonly (typeof WorkspaceItemRef.Type)[],
  workspaceId: string,
) => refs.filter((ref) => ref.workspaceId === workspaceId).map(({ id }) => id);

export const ItemSearchMetadata = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    status: TaskStatus,
    projectName: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("project"),
    description: Schema.String.check(
      Schema.isMaxLength(projectDescriptionLimit),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    mediaType: Schema.String,
    size: Schema.Natural,
    authored: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("contact"),
    contactKind: ContactKind,
    address: Schema.NullOr(Schema.String),
  }),
]);
export type ItemSearchMetadata = typeof ItemSearchMetadata.Type;

export const ItemSearchResult = Schema.Struct({
  ...ItemSummary.fields,
  timestamp: Schema.Number,
  metadata: Schema.optionalKey(ItemSearchMetadata),
  workspaceId: Schema.optionalKey(WorkspaceId),
  workspaceName: Schema.optionalKey(Schema.String),
});
export type ItemSearchResult = typeof ItemSearchResult.Type;
export const WorkspaceItemSearchResult = Schema.Struct({
  ...ItemSearchResult.fields,
  workspaceId: WorkspaceId,
  workspaceName: Schema.String,
});
export type WorkspaceItemSearchResult = typeof WorkspaceItemSearchResult.Type;
export const WorkspaceItemDetail = Schema.Struct({
  item: WorkspaceItemSearchResult,
  contact: Schema.optionalKey(Person),
  initial: Schema.Boolean,
  canEdit: Schema.optionalKey(Schema.Boolean),
  downloadable: Schema.optionalKey(Schema.Boolean),
  tags: Schema.optionalKey(Schema.Array(Tag)),
  description: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  related: Schema.Array(WorkspaceItemSearchResult),
  dependsOn: Schema.Array(
    Schema.Struct({
      ...WorkspaceItemSearchResult.fields,
      status: Schema.optionalKey(TaskStatus),
      blocked: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  blocks: Schema.Array(WorkspaceItemSearchResult),
});
export type WorkspaceItemDetail = typeof WorkspaceItemDetail.Type;
export const SearchResult = Schema.Union([
  ItemSearchResult,
  Schema.Struct({
    title: Schema.String,
    timestamp: Schema.Number,
    kind: Schema.Literal("mail"),
    ...MailMessageSelection.fields,
    threadId: Schema.optionalKey(Schema.String),
    correspondent: Schema.optionalKey(Schema.String),
  }),
]);
export type SearchResult = typeof SearchResult.Type;

export const SearchResponse = Schema.Struct({
  results: Schema.Array(SearchResult),
  mailIncomplete: Schema.Boolean,
  mailUnavailable: Schema.optionalKey(Schema.Boolean),
  workspaces: Schema.optionalKey(Schema.Array(SearchWorkspace)),
  total: Schema.optionalKey(Schema.Natural),
  nextOffset: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  unavailable: Schema.optionalKey(Schema.Boolean),
  indexIncomplete: Schema.optionalKey(Schema.Boolean),
  groups: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        workspaceId: Schema.NullOr(WorkspaceId),
        count: Schema.Natural,
      }),
    ),
  ),
});

export const decodeWorkspaceSearchPage = (payload: unknown) => {
  const page = Schema.decodeUnknownSync(SearchResponse)(payload);
  if (
    !page.workspaces ||
    (!page.unavailable && page.total === undefined) ||
    page.results.some(
      (row) =>
        row.kind !== "mail" && !Schema.is(WorkspaceItemSearchResult)(row),
    )
  )
    throw new Error("Workspace results are unavailable");
  return page;
};

// SQLite lower() and COLLATE NOCASE only fold ASCII letters.
export const sqliteLower = (value: string) =>
  value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());

export const compareItemTitles = (a: string, b: string) =>
  compareBinary(sqliteLower(a), sqliteLower(b));

export const compareTitles = (
  a: Pick<SearchResult, "title" | "id">,
  b: Pick<SearchResult, "title" | "id">,
) => compareItemTitles(a.title, b.title) || compareBinary(a.id, b.id);

export const searchResultWorkspace = (row: SearchResult) =>
  row.kind === "mail" ? null : (row.workspaceId ?? null);

export const searchResultKey = (row: SearchResult) =>
  JSON.stringify(
    row.kind === "mail"
      ? ["mail", row.mailboxId, row.threadId ?? row.id]
      : [row.kind, row.workspaceId ?? null, row.id],
  );

// Read the same ordering in memory and in SQL, including ties across sources.
export const searchOrder = (sort: SearchFilters["sort"]) =>
  [
    ...(sort === "workspace"
      ? (["workspaceName", "workspaceId"] as const)
      : []),
    ...(sort === "title"
      ? (["title", "id", "kind"] as const)
      : (["timestamp DESC", "kind", "id DESC"] as const)),
    "workspaceId",
    "mailboxId",
  ] as const;

export const compareSearchResults = (sort: SearchFilters["sort"]) => {
  const order = searchOrder(sort);
  const value = (row: SearchResult, field: (typeof order)[number]) => {
    switch (field) {
      case "workspaceName":
        return row.kind === "mail" ? "Mail" : (row.workspaceName ?? "");
      case "workspaceId":
        return searchResultWorkspace(row) ?? "";
      case "mailboxId":
        return row.kind === "mail" ? row.mailboxId : "";
      case "timestamp DESC":
        return row.timestamp;
      case "id DESC":
        return row.id;
      default:
        return row[field];
    }
  };
  return (a: SearchResult, b: SearchResult) => {
    for (const field of order) {
      const left = value(a, field);
      const right = value(b, field);
      const difference =
        typeof left === "number" && typeof right === "number"
          ? right - left
          : field === "title" || field === "workspaceName"
            ? compareItemTitles(String(left), String(right))
            : field === "id DESC"
              ? compareBinary(String(right), String(left))
              : compareBinary(String(left), String(right));
      if (difference) return difference;
    }
    return 0;
  };
};

type SearchGroups = NonNullable<typeof SearchResponse.Type.groups>;
export const searchPageWindow = (offset: number, includePrevious = false) => ({
  start: includePrevious ? 0 : offset,
  end: offset + searchLimit,
  size: includePrevious ? offset + searchLimit : searchLimit,
});

export const searchPageTotals = (groups: SearchGroups, offset: number) => {
  const total = groups.reduce((sum, { count }) => sum + count, 0);
  const { end } = searchPageWindow(offset);
  return {
    groups: groups
      .filter(({ count }) => count > 0)
      .toSorted((a, b) =>
        compareBinary(a.workspaceId ?? "", b.workspaceId ?? ""),
      ),
    total,
    nextOffset: end < total ? end : null,
  };
};

export const pageSearchResults = <Result extends SearchResult>(
  rows: readonly Result[],
  groups: SearchGroups,
  sort: SearchFilters["sort"],
  offset: number,
  includePrevious = false,
) => {
  const { start, end } = searchPageWindow(offset, includePrevious);
  return {
    ...searchPageTotals(groups, offset),
    results: rows.toSorted(compareSearchResults(sort)).slice(start, end),
  };
};

export const workspaceSearchParams = (filters: SearchRequest, offset = 0) => {
  const params = new URLSearchParams({ q: filters.query, type: filters.type });
  for (const type of filters.types ?? []) params.append("itemType", type);
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.workspaceIds !== undefined)
    for (const id of filters.workspaceIds.length
      ? filters.workspaceIds
      : ["all"])
      params.append("workspace", id);
  if (offset) params.set("offset", String(offset));
  for (const id of filters.tagIds) params.append("tag", id);
  if (filters.relatedTo) params.set("relatedTo", filters.relatedTo);
  for (const [name, refs] of [
    ["workspaceTag", filters.workspaceTags],
    ["workspaceProject", filters.workspaceProjects],
    [
      "workspaceRelated",
      filters.workspaceRelated ? [filters.workspaceRelated] : [],
    ],
  ] as const)
    for (const ref of refs ?? [])
      params.append(name, `${ref.workspaceId}/${ref.id}`);
  if (filters.ready) params.set("ready", "1");
  return params;
};

// Stable sorting preserves the source order for date ties.
export const rankSearchResults = <Result extends SearchResult>(
  results: readonly Result[],
  sort: SearchFilters["sort"] = "recent",
) =>
  results
    .toSorted(
      sort === "title" ? compareTitles : (a, b) => b.timestamp - a.timestamp,
    )
    .slice(0, searchLimit);

export const searchWords = (query: string) =>
  sqliteLower(query).trim().split(/\s+/u).filter(Boolean);

export const matchesTitleWords = (title: string, words: readonly string[]) => {
  const folded = sqliteLower(title);
  return words.every((word) => folded.includes(word));
};
