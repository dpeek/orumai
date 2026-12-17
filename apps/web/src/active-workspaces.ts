import { Schema } from "effect";
import {
  sameItemSource,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

// The account's preference is independent of saved queries, history entries
// and the full set of replicas needed by direct links and pending writes.
type Selection = readonly string[] | null;
const preferenceKey = (accountId: string) =>
  `orumai.activeWorkspaces.${accountId}`;
const isSelection = Schema.is(Schema.Array(WorkspaceId));

export const readSelection = (accountId: string): Selection => {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(preferenceKey(accountId)) ?? "null",
    );
    if (isSelection(value) && value.length) return [...new Set(value)];
  } catch {
    // A malformed preference or unavailable storage uses the initial selection.
  }
  return null;
};

export const saveSelection = (accountId: string, ids: Selection) => {
  try {
    localStorage.setItem(preferenceKey(accountId), JSON.stringify(ids));
  } catch {
    // The selection still applies in this tab.
  }
};

export const includesWorkspace = (ids: Selection, id: string) =>
  ids === null || ids.includes(id);

export const availableSources = (
  sources: readonly ItemSource[],
  sync: Readonly<Record<string, WorkspaceItemSync>>,
) =>
  sources.filter((source) => {
    const status = sync[source.workspaceId];
    // Rechecking a grant must not change the user's selection. A revoked
    // grant for the same workspace must not hide its replacement either.
    return (
      status?.status !== "access-lost" || !sameItemSource(status.source, source)
    );
  });

// A null preference follows the entire inventory. An explicit selection
// survives membership changes without silently expanding to new workspaces.
export const reconcileSelection = (
  ids: Selection,
  sources: readonly ItemSource[],
): Selection => {
  if (ids === null || !sources.length) return ids;
  const kept = ids.filter((id) =>
    sources.some((source) => source.workspaceId === id),
  );
  if (!kept.length)
    return [
      (sources.find(({ initial }) => initial) ?? sources[0]!).workspaceId,
    ];
  return kept.length === ids.length ? ids : kept;
};

export const toggleWorkspace = (
  ids: Selection,
  sources: readonly ItemSource[],
  id: string,
) => {
  if (!sources.some((source) => source.workspaceId === id)) return ids;
  const next = sources
    .map(({ workspaceId }) => workspaceId)
    .filter(
      (workspaceId) =>
        includesWorkspace(ids, workspaceId) !== (workspaceId === id),
    );
  if (!next.length) return ids;
  // Checking the last workspace clears the filter, so new grants appear too.
  return next.length === sources.length ? null : next;
};
