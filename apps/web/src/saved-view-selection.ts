import type { ItemIndex } from "./item-sync-contract.ts";
import {
  asTaskView,
  sameDefinition,
  type SavedViewDefinition,
  type SavedView,
} from "./saved-views-contract.ts";
import type { TaskView } from "./task-views-contract.ts";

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
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  catalogs.set(index, views);
  return views;
};

export const taskViewCatalog = (index: ItemIndex): TaskView[] =>
  savedViewCatalog(index).flatMap((view) => asTaskView(view) ?? []);

// The legacy task API omits revisions. Keep them with the projection so
// returning to the same filters in a newer revision still counts as a change.
export const taskViewSnapshot = (index: ItemIndex) => ({
  views: taskViewCatalog(index),
  revisions: Object.fromEntries(
    savedViewCatalog(index)
      .filter((view) => view.definition.source === "tasks")
      .map(({ id, revision }) => [id, revision]),
  ),
});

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
  if (!latest) return previous ? null : active;
  if (latest.updatedAt < active.updatedAt) return active;
  return latest;
};
