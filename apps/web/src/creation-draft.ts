import { Schema } from "effect";
import { includesWorkspace } from "./active-workspaces.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import { itemTagLimit } from "./items-contract.ts";
import type { SearchFilters } from "./search-contract.ts";
import { clearTagChoice } from "./tag-picker.ts";
import { WorkspaceId } from "./workspaces-contract.ts";
import {
  creationDestinationsApi,
  creationProblems,
  CreationWorkspaces,
  resolveDestination,
} from "./creation-destination.ts";

const Kind = Schema.Literals(["task", "document", "link", "upload"]);
export const Draft = Schema.Struct({
  id: Schema.String,
  kind: Kind,
  activeWorkspaceIds: Schema.NullOr(Schema.Array(WorkspaceId)),
  parent: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      workspaceId: Schema.NullOr(Schema.String),
    }),
  ),
  projectId: Schema.NullOr(Schema.String),
  projectWorkspace: Schema.NullOr(Schema.String),
  workspaceId: Schema.NullOr(Schema.String),
  workspaces: Schema.NullOr(CreationWorkspaces),
  tagIds: Schema.Array(Schema.String),
  locked: Schema.Boolean,
  loading: Schema.Boolean,
  uploadId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
export type Draft = typeof Draft.Type;

export const loadWorkspaces = async (
  accountId: string,
  signal: AbortSignal,
) => {
  const response = await fetch(creationDestinationsApi, {
    signal,
    cache: "no-store",
    headers: { [itemsAccountHeader]: accountId },
  });
  if (!response.ok) throw new Error("Could not load writable workspaces.");
  return Schema.decodeUnknownSync(CreationWorkspaces)(await response.json());
};

const intersect = (
  active: Draft["activeWorkspaceIds"],
  ids: readonly string[],
) => [...new Set(ids)].filter((id) => includesWorkspace(active, id));

// Match Search's OR within each filter and AND between filters. Null is
// unrestricted, while an empty intersection must never become a private default.
export const destinations = (
  filters: SearchFilters | null,
  activeWorkspaceIds: Draft["activeWorkspaceIds"],
  initialId?: string,
): Draft["activeWorkspaceIds"] => {
  if (!filters || filters.type === "mail") return activeWorkspaceIds;
  const initial = initialId ? [initialId] : [];
  const {
    workspaceIds,
    workspaceTags = [],
    tagIds,
    workspaceProjects,
    workspaceRelated,
    relatedTo,
  } = filters;
  if (workspaceIds === undefined) return intersect(activeWorkspaceIds, initial);
  let ids = workspaceIds.length
    ? intersect(activeWorkspaceIds, workspaceIds)
    : activeWorkspaceIds;
  if (tagIds.length || workspaceTags.length)
    ids = intersect(ids, [
      ...(tagIds.length ? initial : []),
      ...workspaceTags.map((tag) => tag.workspaceId),
    ]);
  if (workspaceProjects?.length)
    ids = intersect(
      ids,
      workspaceProjects.map((project) => project.workspaceId),
    );
  if (workspaceRelated) return intersect(ids, [workspaceRelated.workspaceId]);
  return relatedTo ? intersect(ids, initial) : ids;
};

export const opened = (
  kind: Draft["kind"],
  activeWorkspaceIds: Draft["activeWorkspaceIds"],
  projectId: string | null,
  parent: Draft["parent"],
): Draft => ({
  id: crypto.randomUUID(),
  kind,
  activeWorkspaceIds,
  parent,
  projectId,
  projectWorkspace: null,
  workspaceId: null,
  workspaces: null,
  tagIds: [],
  locked: false,
  loading: true,
  uploadId: null,
  error: null,
  notice: null,
});

export const selected = (draft: Draft) =>
  draft.workspaces?.find(({ id }) => id === draft.workspaceId);

export const binding = (draft: Draft | null) => {
  const workspace = draft && selected(draft);
  return draft && !draft.error && !draft.loading && workspace
    ? {
        workspaceId: workspace.id,
        audience: workspace.audience,
        initial: workspace.initial,
        ...(workspace.accessRevision
          ? { accessRevision: workspace.accessRevision }
          : {}),
        ...(draft.kind !== "task" && draft.projectId
          ? { projectId: draft.projectId }
          : {}),
      }
    : undefined;
};

export const withoutWorkspace = (draft: Draft, workspaceId: string): Draft => {
  const affected =
    draft.workspaceId === workspaceId ||
    draft.parent?.workspaceId === workspaceId ||
    draft.projectWorkspace === workspaceId ||
    (!draft.parent &&
      !draft.projectId &&
      draft.activeWorkspaceIds?.length === 1 &&
      draft.activeWorkspaceIds[0] === workspaceId);
  const workspaces =
    draft.workspaces?.filter(({ id }) => id !== workspaceId) ?? null;
  if (affected)
    return {
      ...draft,
      id: crypto.randomUUID(),
      workspaces,
      workspaceId,
      loading: false,
      tagIds: draft.kind === "task" ? draft.tagIds : [],
      uploadId: null,
      error: creationProblems.unavailable,
    };
  if (workspaces && !draft.loading && draft.error === creationProblems.choose)
    return loaded(draft, workspaces);
  return { ...draft, workspaces };
};

export const loaded = (draft: Draft, available: Draft["workspaces"]): Draft => {
  if (!available)
    return {
      ...draft,
      loading: false,
      error: "Could not load writable workspaces. Try again.",
    };
  const initial = available.find(({ initial }) => initial)?.id;
  const parentId = draft.parent && (draft.parent.workspaceId ?? initial);
  const projectWorkspace = draft.projectId
    ? (draft.projectWorkspace ?? initial)
    : null;
  // Prerequisites and project children always belong with their parent,
  // including when a direct link was opened outside the active workspaces.
  const parents = [parentId, projectWorkspace].filter(
    (id): id is string => !!id,
  );
  const fixed =
    parentId ||
    (projectWorkspace &&
      (draft.kind !== "task" ||
        !includesWorkspace(draft.activeWorkspaceIds, projectWorkspace)));
  const ids = fixed ? parents : draft.activeWorkspaceIds;
  const workspaces = available.filter(({ id }) => includesWorkspace(ids, id));
  if (
    !workspaces.length ||
    (draft.parent && !parentId) ||
    (draft.projectId && !projectWorkspace)
  )
    return {
      ...draft,
      workspaces: [],
      loading: false,
      error: creationProblems.unavailable,
    };
  const result = resolveDestination(workspaces, {
    explicit: draft.workspaceId ?? undefined,
    parents,
    filter: workspaces.map(({ id }) => id),
  });
  const workspaceId = "error" in result ? draft.workspaceId : result.id;
  const next = {
    ...draft,
    workspaces,
    workspaceId,
    loading: false,
    projectWorkspace: projectWorkspace ?? null,
    error: "error" in result ? result.error : null,
  };
  return next.error ? next : { ...next, error: selectionError(next) };
};

const unavailableSelections =
  "A selected project or tag is unavailable. Review your selections.";

const selectionError = (draft: Draft) => {
  const workspace = selected(draft);
  return (draft.projectId &&
    !workspace?.projects.some(({ id }) => id === draft.projectId)) ||
    draft.tagIds.some((id) => !workspace?.tags.some((tag) => tag.id === id))
    ? unavailableSelections
    : null;
};

export const canPickTaskProperties = (draft: Draft) =>
  !draft.locked &&
  !draft.loading &&
  (draft.error === null ||
    draft.error === creationProblems.choose ||
    draft.error === unavailableSelections);

export const pickTaskTag = (draft: Draft, value: string): Draft => {
  const workspace = selected(draft);
  if (!workspace || !canPickTaskProperties(draft)) return draft;
  const removing = draft.tagIds.includes(value);
  if (
    value !== clearTagChoice &&
    !removing &&
    (draft.tagIds.length >= itemTagLimit ||
      !workspace.tags.some(({ id }) => id === value))
  )
    return draft;
  const tagIds =
    value === clearTagChoice
      ? []
      : removing
        ? draft.tagIds.filter((id) => id !== value)
        : [...draft.tagIds, value];
  const next = { ...draft, tagIds };
  return { ...next, error: selectionError(next) };
};

export const pickWorkspace = (draft: Draft, workspaceId: string): Draft =>
  draft.locked ||
  (draft.kind === "task" && draft.loading) ||
  draft.parent ||
  draft.projectId ||
  (draft.kind === "task" && draft.workspaceId === workspaceId) ||
  !draft.workspaces?.some(({ id }) => id === workspaceId)
    ? draft
    : {
        ...draft,
        workspaceId,
        error: null,
        tagIds: [],
        notice: draft.tagIds.length
          ? "Select tags from the new workspace."
          : null,
      };

// A direct project link can place this draft outside the active selection.
// Only its children can use that destination.
export const projectRequired = (draft: Draft) =>
  !draft.parent &&
  !!draft.projectId &&
  !!draft.projectWorkspace &&
  !includesWorkspace(draft.activeWorkspaceIds, draft.projectWorkspace);

export const pickProject = (draft: Draft, value: string): Draft => {
  if (!canPickTaskProperties(draft) || projectRequired(draft)) return draft;
  const [workspaceId, projectId] = value.split("/");
  if (!value) {
    const next = { ...draft, projectId: null, projectWorkspace: null };
    return loaded(next, draft.workspaces);
  }
  const workspace = draft.workspaces?.find(({ id }) => id === workspaceId);
  if (
    !workspace ||
    !projectId ||
    !workspace.projects.some(({ id }) => id === projectId)
  )
    return draft;
  const parentId =
    draft.parent?.workspaceId ??
    (draft.parent && draft.workspaces?.find(({ initial }) => initial)?.id);
  if (parentId && parentId !== workspaceId)
    return { ...draft, notice: creationProblems.conflict };
  const changed = draft.workspaceId !== workspace.id;
  const next = {
    ...draft,
    workspaceId: workspace.id,
    projectId,
    projectWorkspace: workspace.id,
    tagIds: changed ? [] : draft.tagIds,
    notice:
      changed && draft.tagIds.length
        ? "Select tags from the new workspace."
        : null,
  };
  return { ...next, error: selectionError(next) };
};
