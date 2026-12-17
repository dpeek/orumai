import { Schema } from "effect";
import type { SearchSelection } from "./collection-location.ts";
import { mailRouteFor } from "./inbox-contract.ts";
import type { PrivateRelatedItem } from "./item-relations-contract.ts";
import {
  type ItemIndex,
  ItemSource,
  sameItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import {
  itemCatalog,
  ItemId,
  type ItemKind,
  itemKinds,
} from "./items-contract.ts";
import type {
  WorkspaceItemDetail,
  WorkspaceItemRef,
} from "./search-contract.ts";
import { filesFromItems } from "./item-files.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { readableSource, sourceSnapshot } from "./workspace-search-sources.ts";
import { workspaceDetailSelection } from "./workspace-route.ts";

export const privateRelatedSelection = ({
  reference,
  href,
}: typeof PrivateRelatedItem.Type): SearchSelection | null => {
  if (reference.source === "workspace")
    return { workspaceId: reference.workspaceId, id: reference.id };
  const route = mailRouteFor(new URL(href, "https://local.invalid").pathname);
  return route?.id ? { mailboxId: reference.mailboxId, id: route.id } : null;
};

type EditorKind = {
  [K in ItemKind]: (typeof itemCatalog)[K]["editor"] extends "none" ? never : K;
}[ItemKind];
const hasEditor = (kind: ItemKind): kind is EditorKind =>
  itemCatalog[kind].editor !== "none";

// Keep the exact authority that selected an editor until it closes, including
// while an item's deletion is being acknowledged.
export const EmbeddedDetail = Schema.Struct({
  id: ItemId,
  kind: Schema.Literals(itemKinds.filter(hasEditor)),
  source: Schema.optionalKey(ItemSource),
});
export type EmbeddedDetail = typeof EmbeddedDetail.Type;

type Selection = {
  scopedItem: WorkspaceItemRef | null;
  taskSelection?: WorkspaceItemRef | null;
  searchSelection: SearchSelection | null;
  embeddedDetail: EmbeddedDetail | null;
  search: {
    sources: readonly ItemSource[] | null;
    workspaceSync: Readonly<Record<string, WorkspaceItemSync>>;
    initialIndex: ItemIndex | null;
  };
  workspaceItem: {
    source?: ItemSource;
    detail: WorkspaceItemDetail | null;
  } | null;
};

export const editorIndex = (
  search: Selection["search"],
  source?: ItemSource,
) =>
  source && !source.initial
    ? sourceSnapshot(source, search.workspaceSync[source.workspaceId])
    : search.initialIndex;

export const embeddedDetailFor = ({
  scopedItem,
  taskSelection,
  searchSelection,
  search,
  workspaceItem,
  embeddedDetail,
}: Selection): EmbeddedDetail | null => {
  const item = workspaceDetailSelection({
    scopedItem,
    taskSelection: taskSelection ?? null,
    searchSelection,
  });
  if (!item || !("workspaceId" in item)) return null;
  const { workspaceId, id } = item;
  const source = search.sources?.find(
    (candidate) => candidate.workspaceId === workspaceId,
  );
  if (
    !source ||
    (taskSelection && source.initial) ||
    (source.initial ? source.writable === false : source.writable !== true) ||
    !readableSource(source, search.workspaceSync[workspaceId])
  )
    return null;

  // Never resolve an id against another workspace's replica or access grant.
  const index = editorIndex(search, source);
  if (index?.source && !sameItemSource(index.source, source)) return null;
  if (!source.initial && !index) return null;
  const current =
    embeddedDetail?.id === id &&
    (!taskSelection || embeddedDetail.kind === "task") &&
    sameItemSource(embeddedDetail.source, source)
      ? embeddedDetail
      : null;
  if (current && current.kind !== "contact") return current;
  const record = index?.items.find((row) => row.id === id);
  if (taskSelection && record?.kind !== "task") return null;
  // A partial shared snapshot cannot use the account-only list fallbacks.
  if (
    !source.initial &&
    (!record ||
      (record.kind === "task" && !tasksFromItems(index)) ||
      (record.kind === "file" && !filesFromItems(index)))
  )
    return null;
  if (record && record.kind !== "contact" && !current)
    return hasEditor(record.kind) ? { kind: record.kind, id, source } : null;

  // Fetchable editors can resolve cold links from a verified scoped response.
  // Contacts also need that response when their summary is already indexed.
  const detail = workspaceItem?.detail;
  if (
    !detail?.initial ||
    !detail.canEdit ||
    detail.item.workspaceId !== workspaceId ||
    detail.item.id !== id ||
    !sameItemSource(workspaceItem?.source, source)
  )
    return null;
  const { kind } = detail.item;
  if (kind === "contact")
    return detail.contact?.id === id && !detail.contact.self
      ? (current ?? { kind, id, source })
      : null;
  if (current?.kind === "contact") return null;
  return hasEditor(kind) && itemCatalog[kind].editor === "fetch"
    ? { kind, id, source }
    : null;
};
