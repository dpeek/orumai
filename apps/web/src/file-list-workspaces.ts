import { includesWorkspace } from "./active-workspaces.ts";
import { matchesFileSource, type FileListSource, type Model } from "./files.ts";
import { fileRowsFromItems, filesFromItems } from "./item-files.ts";
import { relationMembers } from "./item-membership.ts";
import type { ItemIndex, ItemSource } from "./item-sync-contract.ts";
import { itemTagCatalogComplete } from "./item-tag-catalog.ts";
import * as Soup from "./soup.ts";
import { workspaceTagGroups } from "./workspace.ts";

export const fileListScope = (
  files: Model,
  soup: Soup.Model,
  ids: readonly string[] | null,
  initialOnly: boolean,
) => {
  const workspaces: (FileListSource & {
    items: ItemIndex | null;
    tagsComplete: boolean;
  })[] = [];
  const unavailable: string[] = [];
  let loading = !soup.sources && !soup.discoveryFailed && ids !== null;
  const initial = Soup.initialSource(soup);
  const selected: (ItemSource | undefined)[] = Soup.selectedSources(
    soup,
    ids,
  ).filter((source) => !initialOnly || source.initial);
  // A legacy index can arrive before the workspace inventory.
  if (
    !soup.sources &&
    (initial ? includesWorkspace(ids, initial.workspaceId) : ids === null)
  )
    selected.push(initial);

  for (const source of selected) {
    const sync = source && Soup.syncFor(soup, source);
    if (source && !Soup.readable(soup, source)) {
      loading ||= sync?.status === "checking-access";
      continue;
    }
    const initial = source?.initial ?? true;
    const id = source?.workspaceId ?? "initial";
    const name = source?.name ?? (initial ? "Personal" : id);
    const items = Soup.snapshot(soup, source);
    const confirmed = initial ? files.index : filesFromItems(items);
    const index = confirmed ?? fileRowsFromItems(items);
    const waiting =
      !confirmed &&
      (initial ? !files.error : !items && (!sync || sync.status === "syncing"));
    loading ||= waiting || sync?.status === "syncing";
    const workspace = { id, name, initial, ...(source && { source }), index };
    const needsRelations =
      files.relatedTo && matchesFileSource(workspace, files.relationSource);
    if (
      sync?.status === "unavailable" ||
      (!confirmed && !waiting) ||
      (needsRelations && !items && !waiting && sync?.status !== "syncing")
    )
      unavailable.push(name);
    workspaces.push({
      ...workspace,
      items,
      tagsComplete: !!confirmed || (!!items && itemTagCatalogComplete(items)),
    });
  }
  if (!soup.sources && soup.discoveryFailed && ids !== null)
    unavailable.push("selected workspaces");
  return { workspaces, loading, unavailable };
};

export type FileListScope = ReturnType<typeof fileListScope>;

export const fileTagGroups = ({ workspaces }: FileListScope) =>
  workspaceTagGroups(
    workspaces.map((workspace) => ({
      ...workspace,
      tags: [...(workspace.index?.tags ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    })),
  );

export const reconcileFileFilters = (
  files: Model,
  { workspaces }: FileListScope,
  retainLegacy: boolean,
): Model => {
  const tag = workspaces.find((workspace) =>
    matchesFileSource(workspace, files.tagSource),
  );
  const relation = workspaces.find((workspace) =>
    matchesFileSource(workspace, files.relationSource),
  );
  const clearTag =
    !!files.tagFilter &&
    (tag
      ? tag.tagsComplete &&
        !tag.index?.tags.some(({ id }) => id === files.tagFilter)
      : !(retainLegacy && !files.tagSource));
  const clearRelation =
    !!files.relatedTo &&
    !(retainLegacy && !files.relationSource) &&
    (relation
      ? !!relation.items &&
        relation.items.filesVersion !== null &&
        relation.items.tasksVersion !== null &&
        relation.items.tagsComplete !== false &&
        relation.items.linksComplete !== false &&
        relation.items.projectsComplete !== false &&
        !relation.items.items.some(({ id }) => id === files.relatedTo)
      : true);
  const members = clearRelation
    ? null
    : relationMembers(
        relation?.items ?? null,
        files.relatedTo,
        files.relationMembers,
      );
  return !clearTag && !clearRelation && members === files.relationMembers
    ? files
    : {
        ...files,
        ...(clearTag && { tagFilter: null, tagSource: null }),
        ...(clearRelation && { relatedTo: null, relationSource: null }),
        relationMembers: members,
      };
};
