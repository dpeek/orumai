import { Schema } from "effect";
import { availableSources, includesWorkspace } from "./active-workspaces.ts";
import type { WorkspaceItemReplicaUpdate } from "./workspace-item-replica.ts";
import {
  ItemIndex,
  ItemSources,
  WorkspaceItemSync,
  mergeItemCoverage,
  sameItemSource,
  type ItemSource,
} from "./item-sync-contract.ts";

export const Model = Schema.Struct({
  sources: Schema.NullOr(ItemSources),
  workspaceSync: Schema.Record(Schema.String, WorkspaceItemSync),
  legacyIndex: Schema.NullOr(ItemIndex),
  discoveryFailed: Schema.Boolean,
  refreshing: Schema.Boolean,
  refreshFailed: Schema.Boolean,
});
export type Model = typeof Model.Type;

export const initial: Model = {
  sources: null,
  workspaceSync: {},
  legacyIndex: null,
  discoveryFailed: false,
  refreshing: false,
  refreshFailed: false,
};

export const syncFor = (model: Model, source: ItemSource) => {
  const sync = model.workspaceSync[source.workspaceId];
  return sameItemSource(sync?.source, source) ? sync : undefined;
};

export const readable = (model: Model, source: ItemSource) => {
  if (
    model.sources
      ? !model.sources.some((current) => sameItemSource(current, source))
      : !source.initial || !sameItemSource(initialSource(model), source)
  )
    return false;
  const status = syncFor(model, source)?.status;
  return status !== "access-lost" && status !== "checking-access";
};

export const initialSource = (model: Model) =>
  model.sources
    ? model.sources.find(({ initial }) => initial)
    : Object.values(model.workspaceSync).find(({ source }) => source.initial)
        ?.source;

export const snapshot = (model: Model, source = initialSource(model)) => {
  if (!source) return model.legacyIndex;
  const index = syncFor(model, source)?.snapshot;
  return index &&
    sameItemSource(index.source, source) &&
    readable(model, source)
    ? index
    : null;
};

export const initialSelected = (
  model: Model,
  ids: readonly string[] | null,
) => {
  const source = initialSource(model);
  return source
    ? readable(model, source) && includesWorkspace(ids, source.workspaceId)
    : !model.sources && ids === null;
};

export const initialUnavailable = (model: Model) => {
  const source = initialSource(model);
  const status = source && syncFor(model, source)?.status;
  return (
    model.discoveryFailed ||
    status === "unavailable" ||
    status === "access-lost" ||
    (model.sources !== null && !source)
  );
};

export const selectableSources = (model: Model) =>
  availableSources(model.sources ?? [], model.workspaceSync);

export const selectedSources = (model: Model, ids: readonly string[] | null) =>
  (model.sources ?? []).filter(({ workspaceId }) =>
    includesWorkspace(ids, workspaceId),
  );

export const receive = (
  model: Model,
  change: Exclude<WorkspaceItemReplicaUpdate, "session-expired">,
): Model => {
  if (change === "unavailable")
    return model.discoveryFailed ? model : { ...model, discoveryFailed: true };
  if ("_tag" in change)
    return {
      ...model,
      refreshing: change.active,
      refreshFailed: change.active ? model.refreshFailed : change.failed,
    };
  if ("sources" in change) {
    const { sources } = change;
    // Drop the retired grant and its snapshot in the same update as inventory.
    const workspaceSync = Object.fromEntries(
      sources.flatMap((source) => {
        const sync = syncFor(model, source);
        return sync ? [[source.workspaceId, sync]] : [];
      }),
    );
    return {
      ...model,
      sources,
      workspaceSync,
      legacyIndex: null,
      discoveryFailed: false,
    };
  }
  if ("status" in change) {
    const { source, status } = change;
    if (
      model.sources
        ? !model.sources.some((current) => sameItemSource(current, source))
        : !source.initial
    )
      return model;
    return {
      ...model,
      workspaceSync: { ...model.workspaceSync, [source.workspaceId]: change },
      legacyIndex: source.initial ? null : model.legacyIndex,
      discoveryFailed:
        source.initial && status === "ready" ? false : model.discoveryFailed,
    };
  }
  if (model.sources || change.source) return model;
  const previous = model.legacyIndex;
  let index = change;
  if (previous && previous.format === index.format) {
    if (previous.version > index.version) return model;
    if (previous.version === index.version)
      index = mergeItemCoverage(previous, index);
  }
  if (index === previous && !model.discoveryFailed) return model;
  return {
    ...model,
    workspaceSync: {},
    legacyIndex: index,
    discoveryFailed: false,
  };
};
