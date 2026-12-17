import { Schema } from "effect";
import { includesWorkspace } from "./active-workspaces.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import type { SearchFilters } from "./search-contract.ts";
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
      tagIds: [],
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
  const ids = parents.length ? parents : draft.activeWorkspaceIds;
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
  const current = workspaces.find(({ id }) => id === workspaceId);
  const incompatible =
    (draft.projectId &&
      !current?.projects.some(({ id }) => id === draft.projectId)) ||
    draft.tagIds.some((id) => !current?.tags.some((tag) => tag.id === id));
  return {
    ...draft,
    workspaces,
    workspaceId,
    loading: false,
    projectWorkspace: projectWorkspace ?? null,
    error:
      "error" in result
        ? result.error
        : incompatible
          ? "A selected project or tag is unavailable. Review your selections."
          : null,
  };
};

export const pickWorkspace = (draft: Draft, workspaceId: string): Draft =>
  draft.locked ||
  draft.parent ||
  draft.projectId ||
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
  if (draft.locked || projectRequired(draft)) return draft;
  const [workspaceId, projectId] = value.split("/");
  if (!value)
    return { ...draft, projectId: null, projectWorkspace: null, error: null };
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
  return {
    ...draft,
    workspaceId: workspace.id,
    projectId,
    projectWorkspace: workspace.id,
    tagIds: changed ? [] : draft.tagIds,
    error: null,
    notice:
      changed && draft.tagIds.length
        ? "Select tags from the new workspace."
        : null,
  };
};
