import { Schema } from "effect";
import type { ItemIndex } from "./item-sync-contract.ts";
import {
  SavedView,
  savedViewHref,
  sameDefinition,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";

const catalogs = new WeakMap<ItemIndex, readonly SavedView[]>();

// The item snapshot is immutable. Don't scan every item on every keystroke.
export const savedViewCatalog = (
  index: ItemIndex | null,
): readonly SavedView[] => {
  if (!index) return [];
  const previous = catalogs.get(index);
  if (previous) return previous;
  const views = index.items
    .flatMap(({ view }) =>
      !view
        ? []
        : [
            index.source?.initial === false
              ? { ...view, workspaceId: index.source.workspaceId }
              : view,
          ],
    )
    .sort(compareViews);
  catalogs.set(index, views);
  return views;
};

export const compareViews = (a: SavedView, b: SavedView) =>
  a.createdAt - b.createdAt || a.id.localeCompare(b.id);

export const taskViewCatalog = (index: ItemIndex) =>
  savedViewCatalog(index).filter(
    ({ definition }) => definition.source === "tasks",
  );

export const ViewChanges = Schema.Array(
  Schema.Struct({ view: SavedView, deleted: Schema.Boolean }),
);
type ViewChanges = typeof ViewChanges.Type;

export const recordViewChange = (
  changes: ViewChanges,
  view: SavedView,
  deleted = false,
): ViewChanges => {
  const key = savedViewHref(view);
  const previous = changes.find((change) => savedViewHref(change.view) === key);
  if (
    previous &&
    (previous.view.updatedAt > view.updatedAt ||
      (previous.view.updatedAt === view.updatedAt && previous.deleted))
  )
    return changes;
  return [
    ...changes.filter((change) => savedViewHref(change.view) !== key),
    { view, deleted },
  ];
};

export const viewsWithChanges = (
  catalog: readonly SavedView[],
  changes: ViewChanges,
): readonly SavedView[] => {
  if (!changes.length) return catalog;
  const views = new Map(catalog.map((view) => [savedViewHref(view), view]));
  for (const { view, deleted } of changes) {
    const key = savedViewHref(view);
    const latest = views.get(key);
    if (latest && latest.updatedAt > view.updatedAt) continue;
    if (deleted) views.delete(key);
    else views.set(key, view);
  }
  return [...views.values()].sort(compareViews);
};

// Confirmations bridge the gap between the write response and its catalog
// event. An absent row only acknowledges a write after the catalog saw it.
export const reconcileViewChanges = (
  changes: ViewChanges,
  previous: readonly SavedView[],
  latest: readonly SavedView[],
  covered: (view: SavedView) => boolean = () => true,
  pending: (view: SavedView) => boolean = () => false,
): ViewChanges => {
  if (!changes.length && !previous.length) return changes;
  const incoming = new Map(latest.map((view) => [savedViewHref(view), view]));
  const prior = new Map(previous.map((view) => [savedViewHref(view), view]));
  let retained: ViewChanges = changes.filter(({ view, deleted }) => {
    if (!covered(view)) return true;
    const key = savedViewHref(view);
    const current = incoming.get(key);
    if (current)
      return (
        current.updatedAt < view.updatedAt ||
        (deleted && current.updatedAt === view.updatedAt)
      );
    return deleted
      ? pending(view)
      : (prior.get(key)?.updatedAt ?? -Infinity) < view.updatedAt;
  });
  for (const [key, view] of prior) {
    if (covered(view) && pending(view) && !incoming.has(key))
      retained = recordViewChange(retained, view, true);
  }
  return retained;
};

// A write response may precede its sync event. Preserve that response and
// any unsaved query changes until the user explicitly reopens the view.
export const reconcileSavedView = (
  active: SavedView | null,
  current: SavedViewDefinition,
  previous: SavedView | undefined,
  latest: SavedView | undefined,
): SavedView | null => {
  if (!active) return latest ?? null;
  if (
    latest?.revision === active.revision ||
    !sameDefinition(active.definition, current)
  )
    return active;
  if (!latest)
    return previous && previous.updatedAt >= active.updatedAt ? null : active;
  if (latest.updatedAt < active.updatedAt) return active;
  return latest;
};
