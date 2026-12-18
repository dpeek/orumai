import { Option, Schema } from "effect";
import { fileListPath, filesPath } from "./files-contract.ts";
import {
  MailMessageSelection,
  workspaceItemKey,
  WorkspaceItemRef,
} from "./item-reference-contract.ts";
import { linksPage } from "./items-contract.ts";
import {
  personalViewsPath,
  savedViewsPath,
  workspaceViewsPath,
} from "./saved-views-contract.ts";
import { searchPath, SearchFilters } from "./search-contract.ts";
import { tasksPath } from "./tasks-contract.ts";

export const CollectionPresentation = Schema.Struct({
  layout: Schema.Literals(["list", "table"]),
  grouped: Schema.Boolean,
  groupByWorkspace: Schema.optionalKey(Schema.Boolean),
  sort: Schema.Literals(["default", "title", "updated", "workspace"]),
  hiddenColumns: Schema.Array(Schema.String),
});

export const CollectionLocation = Schema.Struct({
  filters: SearchFilters,
  view: CollectionPresentation,
  offset: Schema.Natural,
});
export type CollectionLocation = typeof CollectionLocation.Type;
export const sameCollectionLocation = Schema.toEquivalence(CollectionLocation);

export const SearchSelection = Schema.Union([
  WorkspaceItemRef,
  MailMessageSelection,
]);
export type SearchSelection = typeof SearchSelection.Type;

export const searchSelectionFor = (
  fragment?: string,
): SearchSelection | null => {
  const [kind, scope, id, extra] = (fragment ?? "").split("/");
  if (extra !== undefined) return null;
  const selection =
    kind === "item"
      ? { workspaceId: scope, id }
      : kind === "mail"
        ? { mailboxId: scope, id }
        : null;
  return Schema.is(SearchSelection)(selection) ? selection : null;
};

export const searchSelectionHash = (selection: SearchSelection) =>
  "workspaceId" in selection
    ? `#item/${workspaceItemKey(selection)}`
    : `#mail/${selection.mailboxId}/${selection.id}`;

export const searchSelectionHref =
  (listHref: string) => (selection: SearchSelection) =>
    listHref + searchSelectionHash(selection);

const nativeSelectionFor = (
  kind: "task" | "file",
  fragment: string,
): WorkspaceItemRef | null => {
  const [prefix, workspaceId, id, extra] = fragment.split("/");
  const selection = { workspaceId, id };
  return prefix === kind &&
    extra === undefined &&
    Schema.is(WorkspaceItemRef)(selection)
    ? selection
    : null;
};

export const taskSelectionFor = (fragment: string) =>
  nativeSelectionFor("task", fragment);
export const fileSelectionFor = (fragment: string) =>
  nativeSelectionFor("file", fragment);

export const taskSelectionHash = (ref: WorkspaceItemRef) =>
  `#task/${workspaceItemKey(ref)}`;
export const fileSelectionHash = (ref: WorkspaceItemRef) =>
  `#file/${workspaceItemKey(ref)}`;

const key = "collection";
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(CollectionLocation),
);

export const collectionLocationFor = (search: string) => {
  const value = new URLSearchParams(search).get(key);
  return value ? Option.getOrNull(decode(value)) : null;
};

export const collectionHref = (href: string, state: CollectionLocation) => {
  const url = new URL(href, "https://local.invalid");
  const { layout, grouped, groupByWorkspace, sort, hiddenColumns } = state.view;
  const view = { layout, grouped, groupByWorkspace, sort, hiddenColumns };
  url.searchParams.set(key, JSON.stringify({ ...state, view }));
  return url.pathname + url.search + url.hash;
};

const listPath = (path: string) =>
  (path.startsWith(`${workspaceViewsPath}/`) && path.split("/").length === 5) ||
  [
    searchPath,
    linksPage,
    filesPath,
    fileListPath("image"),
    fileListPath("document"),
    tasksPath,
    `${tasksPath}/all`,
  ].includes(path) ||
  [
    personalViewsPath,
    savedViewsPath,
    `${tasksPath}/views`,
    `${tasksPath}/projects`,
  ].some(
    (base) =>
      path.startsWith(`${base}/`) && !path.slice(base.length + 1).includes("/"),
  );

// Return destinations are local collection routes. A copied item URL can be
// opened on its own, including when the sender's saved view is unavailable.
export const collectionReturnFor = (href: unknown) => {
  if (
    typeof href !== "string" ||
    !href.startsWith("/") ||
    href.startsWith("//") ||
    href.includes("\\")
  )
    return null;
  const url = new URL(href, "https://local.invalid");
  return url.origin === "https://local.invalid" &&
    listPath(url.pathname) &&
    !url.hash
    ? url.pathname + url.search
    : null;
};
